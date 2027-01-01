import { createHash } from "node:crypto";
import {
  ACTION_HOLD_DEFAULT_SECONDS,
  ACTION_HOLD_MAXIMUM_SECONDS,
  ACTION_HOLD_SETTING_KEY,
  ACTION_HOLD_UNASKED_MINIMUM_SECONDS,
  ACTION_KIND_RISK_BASELINE,
  ACTION_LEDGER_LOCALES,
  ACTION_REASON_CHARACTERS,
  ACTION_RULE_IDS,
  ACTION_WITHDRAWN_ERROR_CODE,
  type ActionLedgerBasis,
  type ActionLedgerEntry,
  type ActionLedgerStorePort,
  ActionPolicyService,
  APPROVAL_HAND_OVER_TARGET,
  APPROVAL_HAND_OVER_UNTIL,
  ApplicationPortError,
  type ApprovalAnswerGoesTo,
  type ApprovalAskedBecause,
  type ApprovalDisplayInput,
  type ApprovalHandOver,
  type ApprovalRequest,
  type AuditLedgerPort,
  type AuthorityFence,
  type AuthorizationStorePort,
  actionGateFacts,
  BUILT_IN_ACTION_RULES,
  type CardInWords,
  type CardReworded,
  type ClockPort,
  cardLocaleOf,
  computeActionRisk,
  decideActionRules,
  type GovernedActionIntent,
  type GovernedApprovalRequest,
  type IdempotentAgentCommand,
  type IdGeneratorPort,
  mayActDirectly,
  type OwnerPreferenceLocale,
  type PermissionDecision,
  POLICY_FACT_CODES,
  PORT_ERROR_CODES,
  type PolicyFactCode,
  type ProductConfiguration,
  RUN_SOURCE_FACT,
  type RuleHit,
  RuleJudge,
  type RuleRecord,
  type RunExecutionSource,
  type RunExecutionSourcePort,
  type RuntimeToolInvocation,
  runArtifactKey,
  runtimePolicyFacts,
  type ToolActionRegistry,
  type ToolActionRow,
} from "@himawari-agent/application";
import {
  actionIntentFingerprint,
  intentCoveringMore,
} from "@himawari-agent/application/action-intent-snapshot";
import type { ToolFailureCode } from "@himawari-agent/application/tool-failures";
import { APPROVAL_ALLOWANCE_INTENT_PREFIX } from "@himawari-agent/gateway-contracts";
import type { SqliteProductStateRepository } from "@himawari-agent/persistence-sqlite";
import {
  type ContextExternalContent,
  type ExternalContentSource,
  externalEventOrigin,
} from "./context-external-content.js";
import { coveredCallTargets, type OwnerAllowances } from "./owner-allowances.js";
import type { OwnerIntentGate } from "./owner-intent-gate.js";
import { appendAuditRecord, applyOwnerPolicyAuthorization } from "./owner-policy-authorization.js";
import { parameterFingerprint } from "./parameter-fingerprint.js";
import { plainActionTitle } from "./production-approval-display.js";
import type { ProductionMessageOptions } from "./production-message-options.js";
import { BUILT_IN_CAPABILITY_VERSION, builtInCapabilityFacts } from "./production-tool-actions.js";

export { parameterFingerprint };

const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

export interface OwnerScopeDecisionContext {
  readonly tool: string;
  readonly parameterFingerprint: string;
  readonly externalSources: readonly string[];
  readonly display?: () => Promise<ApprovalDisplayInput>;
  readonly handOver?: boolean;
  readonly alwaysAsk?: boolean;
  readonly answerGoesTo?: ApprovalAnswerGoesTo;
  readonly tellFirst?: () => boolean;
  readonly ownerChoice?: OwnerScopeAbilityChoice;
  readonly inWords?: () => Promise<CardInWords>;
}

export interface OwnerScopeAbilityChoice {
  readonly choice: "do" | "ask";
  readonly key: string;
  readonly revision: number;
  readonly title: string;
}

type IntentTarget = GovernedActionIntent["targets"][number];

export interface OwnerScopeCoveredStep {
  readonly step: string;
  readonly targets: readonly IntentTarget[];
  readonly title: string | null;
  readonly preview: string | null;
  readonly ownThingsOnly?: boolean;
}

export interface OwnerScopeAsk {
  readonly until: string;
  readonly answerGoesTo: ApprovalAnswerGoesTo;
}

export interface OwnerScopeIntentExtras {
  readonly targets?: readonly { readonly type: string; readonly ref: string }[];
  readonly disclosure?: "same_owner";
  readonly display?: () => Promise<ApprovalDisplayInput>;
  readonly step?: string;
  readonly covers?: readonly OwnerScopeCoveredStep[];
  readonly coveredBy?: string;
  readonly handOver?: ApprovalHandOver;
  readonly intentParameters?: Readonly<Record<string, unknown>>;
  readonly ask?: OwnerScopeAsk;
  readonly onceOnly?: boolean;
  readonly ownerChoice?: OwnerScopeAbilityChoice;
  readonly tellFirst?: () => boolean;
  readonly alwaysAsk?: true;
  readonly ownThingsOnly?: boolean;
}

function handOverDisplay(
  build: (() => Promise<ApprovalDisplayInput>) | undefined,
  handOver: ApprovalHandOver,
): () => Promise<ApprovalDisplayInput> {
  return async () => ({
    ...((await build?.()) ?? { displayTitle: null, bodyPreview: null, origin: null }),
    handOver,
  });
}

export const ALWAYS_ASK_INTENT_PREFIX = "always-ask:";

function intentIdFor(
  invocation: RuntimeToolInvocation,
  step: string | undefined,
  prefix: string = APPROVAL_ALLOWANCE_INTENT_PREFIX,
): string {
  return `${prefix}${digest([
    invocation.runId,
    invocation.toolCallId,
    invocation.capabilityRef,
    digest(invocation.arguments),
    ...(step === undefined ? [] : [step]),
  ])}`;
}

const ASKED_BECAUSE_SOURCES = 5;

export const OWNER_SCOPE_POLICY_VERSION = "owner-scope.v1";

export function actionRefusalKey(intentId: string): string {
  return `action-refusal:${intentId}`;
}

export function actionRuleAuthorizationKey(ruleId: string): string {
  return `action-rule:${ruleId}`;
}

export interface OwnerScopeAuthorizationOptions {
  readonly configuration: Pick<ProductConfiguration, "ownerId" | "agentId">;
  readonly store: AuthorizationStorePort;
  readonly audit: AuditLedgerPort;
  readonly state: Pick<SqliteProductStateRepository, "readScopedState" | "commitStateAndEvents">;
  readonly authority: () => AuthorityFence;
  readonly source: RunExecutionSourcePort;
  readonly registry: ToolActionRegistry;
  readonly clock: ClockPort;
  readonly ids: IdGeneratorPort;
  readonly intentLifetimeMs: number;
  readonly rules?: readonly RuleRecord[];
  readonly externalContent?: Pick<ContextExternalContent, "read" | "mark">;
  readonly ownerIntent?: Pick<OwnerIntentGate, "confirm">;
  readonly allowances?: Pick<OwnerAllowances, "match">;
  readonly optionGrants?: Pick<ProductionMessageOptions, "claimGrant">;
  readonly ledger?: Pick<ActionLedgerStorePort, "record" | "start" | "get">;
  readonly readLocale?: () => Promise<OwnerPreferenceLocale | null>;
  readonly onCardReworded?: (card: CardReworded) => void;
  readonly hold?: {
    readonly seconds: () => Promise<number>;
    readonly sleep?: (milliseconds: number, signal?: AbortSignal) => Promise<void>;
  };
}

const HOLD_POLL_MS = 250;

export function ownerActionHoldSeconds(
  state: Pick<SqliteProductStateRepository, "readScopedState">,
  configuration: Pick<ProductConfiguration, "ownerId" | "agentId">,
): () => Promise<number> {
  return async () => {
    const record = await state.readScopedState(
      configuration.ownerId,
      configuration.agentId,
      ACTION_HOLD_SETTING_KEY,
    );
    const seconds = record?.value["seconds"];
    return typeof seconds === "number" ? seconds : ACTION_HOLD_DEFAULT_SECONDS;
  };
}

function sleepFor(milliseconds: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", stop);
      resolve();
    }, milliseconds);
    const stop = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    signal?.addEventListener("abort", stop, { once: true });
  });
}

export const OWNER_WITHDREW_REASON = "owner_withdrew";

function withdrawnDecision(): PermissionDecision {
  return Object.freeze({
    decision: "DENY",
    reasonCode: OWNER_WITHDREW_REASON,
    alternativesAllowed: false,
  });
}

function allowedAs(intent: GovernedActionIntent, entry: ActionLedgerEntry): PermissionDecision {
  return Object.freeze({
    decision: "ALLOW",
    basis: Object.freeze({ type: "grant", ref: entry.basisRef ?? entry.id }),
    executionScope: Object.freeze({
      capabilityRef: intent.capabilityRef,
      operations: Object.freeze([intent.operation]),
      exactResourceRef: intent.resourceRef,
      resourcePrefixes: Object.freeze([]),
      maxDataClassification: intent.dataClassification,
      sideEffects: Object.freeze([intent.sideEffect]),
      maxCostMicrosPerUse: intent.estimatedCostMicros,
      maxFrequency: Object.freeze({ ...intent.frequency }),
    }),
  });
}

const withdrawn = (entry: ActionLedgerEntry | undefined) =>
  entry?.state === "not_done" && entry.errorCode === ACTION_WITHDRAWN_ERROR_CODE;

interface DecisionBasis {
  readonly basis: ActionLedgerBasis;
  readonly ref: string | null;
}

function ownerJustSaidYes(basis: DecisionBasis | null): boolean {
  return basis?.basis === "approved" || basis?.basis === "option";
}

const LEDGER_DETAIL_CHARACTERS = 600;
const LEDGER_TITLE_CHARACTERS = 300;
const LEDGER_PREVIEW_CHARACTERS = 2000;

function bounded(value: string | null | undefined, limit: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = Array.from(value.trim()).slice(0, limit).join("");
  return trimmed.length === 0 ? null : trimmed;
}

export type OwnerScopeFreeze = (key: string, value: unknown) => Promise<unknown>;

function askedBecause(hit: RuleHit, externalSources: readonly string[]): ApprovalAskedBecause {
  const shown = externalSources.slice(0, ASKED_BECAUSE_SOURCES);
  const more = externalSources.length > shown.length ? `等 ${externalSources.length} 个来源` : "";
  const sources =
    shown.length > 0 ? `（${shown.map((source) => source.slice(0, 80)).join("、")}${more}）` : "";
  return Object.freeze({
    kind: "rule" as const,
    ruleId: hit.id,
    ruleText:
      hit.id === ACTION_RULE_IDS.askAfterExternalContent
        ? `这次对话里读过外来内容${sources}，读过之后要做有后果的事，先问你`
        : hit.id,
  });
}

function askedByOwnerChoice(choice: OwnerScopeAbilityChoice): ApprovalAskedBecause {
  return Object.freeze({
    kind: "rule" as const,
    ruleId: choice.key,
    ruleText: `你把“${choice.title}”设成了先问我`,
  });
}

function mayBeDirect(intent: GovernedActionIntent): boolean {
  return (
    mayActDirectly(intent.actionKind) &&
    intent.disclosure === "none" &&
    intent.recipients.length === 0 &&
    intent.estimatedCostMicros === 0 &&
    !intent.deterministicFacts.some(
      ({ code }) =>
        code === POLICY_FACT_CODES.contextExternalContent ||
        code === POLICY_FACT_CODES.ownerPresenceRequired,
    )
  );
}

function denied(reasonCode: ToolFailureCode): PermissionDecision {
  return Object.freeze({ decision: "DENY", reasonCode, alternativesAllowed: false });
}

function deterministicFactCodes(
  row: ToolActionRow,
  source: RunExecutionSource,
  externalSources: readonly string[],
): readonly PolicyFactCode[] {
  return [
    RUN_SOURCE_FACT[source.sourceType],
    ...(externalSources.length > 0 ? [POLICY_FACT_CODES.contextExternalContent] : []),
    ...(row.ownerPresenceRequired ? [POLICY_FACT_CODES.ownerPresenceRequired] : []),
    ...(row.standingRuleChange ? [POLICY_FACT_CODES.standingRuleChange] : []),
    ...(row.himawariSideOnly ? [POLICY_FACT_CODES.himawariSideOnly] : []),
    ...(row.usesSignIn ? [POLICY_FACT_CODES.signedInSite] : []),
  ];
}

export const CARD_WANTED_REASON = "card_wanted";

const CARD_WANTED_DECISION: PermissionDecision = Object.freeze({
  decision: "DENY",
  reasonCode: CARD_WANTED_REASON,
  alternativesAllowed: true,
});

export class OwnerScopeAuthorization {
  readonly #options: OwnerScopeAuthorizationOptions;
  readonly #policy: ActionPolicyService;
  readonly #judge = new RuleJudge();

  constructor(options: OwnerScopeAuthorizationOptions) {
    if (!Number.isSafeInteger(options.intentLifetimeMs) || options.intentLifetimeMs < 1)
      throw new Error("OWNER_SCOPE_INTENT_LIFETIME_INVALID");
    this.#options = options;
    this.#policy = new ActionPolicyService({
      store: options.store,
      capabilities: {
        inspect: async (ref) => builtInCapabilityFacts(options.registry, ref),
      },
      policy: { version: OWNER_SCOPE_POLICY_VERSION, rules: [] },
      clock: options.clock,
      ids: options.ids,
      ...(options.onCardReworded ? { onCardReworded: options.onCardReworded } : {}),
    });
  }

  async authorize(
    invocation: RuntimeToolInvocation,
    row: ToolActionRow,
    freeze: OwnerScopeFreeze,
    signal?: AbortSignal,
    extras: OwnerScopeIntentExtras = {},
  ): Promise<PermissionDecision> {
    signal?.throwIfAborted();
    const { clock } = this.#options;
    if (row.authorization !== "owner_scope" || row.capabilityRef !== invocation.capabilityRef)
      return denied("tool_action_not_registered");
    const source = await this.#ownedSource(invocation.runId);
    if (!source) return denied("run_source_unavailable");
    const now = clock.now();
    const handOver = extras.handOver;
    const ask: OwnerScopeAsk | undefined = handOver
      ? { until: APPROVAL_HAND_OVER_UNTIL, answerGoesTo: "program" }
      : extras.ask;
    const askUntil = ask?.until;
    if (
      askUntil !== undefined &&
      (Number.isNaN(Date.parse(askUntil)) || Date.parse(askUntil) <= Date.parse(now))
    )
      return denied("ask_until_invalid");
    const expiresAt =
      askUntil === undefined
        ? new Date(Date.parse(now) + this.#options.intentLifetimeMs).toISOString()
        : new Date(Date.parse(askUntil)).toISOString();
    const idWith = (prefix: string) => intentIdFor(invocation, extras.step, prefix);
    const alwaysAsk = extras.alwaysAsk === true || askUntil !== undefined;
    let id = idWith(
      alwaysAsk || extras.onceOnly ? ALWAYS_ASK_INTENT_PREFIX : APPROVAL_ALLOWANCE_INTENT_PREFIX,
    );
    const externalSources = await this.#externalSources(invocation, source);
    const factCodes = [
      ...deterministicFactCodes(row, source, externalSources),
      ...(extras.ownThingsOnly ? [POLICY_FACT_CODES.ownAppThings] : []),
    ];
    const build = (codes: readonly PolicyFactCode[]) =>
      this.#proposed({ invocation, row, source, extras, id, now, expiresAt }, codes);
    let proposed = build(factCodes);
    if (!handOver && !alwaysAsk) {
      const confirmation = await this.#options.ownerIntent?.confirm({
        intent: proposed,
        source,
        row,
        invocation,
        externalSources,
        ...(extras.intentParameters ? { parameters: extras.intentParameters } : {}),
      });
      if (confirmation?.confirmed) factCodes.push(POLICY_FACT_CODES.ownerIntentConfirmed);
      const outsideEffect = confirmation?.outsideEffect ?? "not_judged";
      if (row.asksWithCard && outsideEffect === "possible") return CARD_WANTED_DECISION;
      if (row.outsideEffect && outsideEffect === "none")
        factCodes.push(POLICY_FACT_CODES.outsideEffectNone);
      else if (row.outsideEffect) {
        factCodes.push(POLICY_FACT_CODES.outsideEffectUnknown);
        id = idWith(ALWAYS_ASK_INTENT_PREFIX);
      }
      proposed = build(factCodes);
    }
    if (expiresAt <= now) return denied("intent_expired");
    const intent = (await freeze(
      runArtifactKey("owner-scope-intent", id),
      proposed,
    )) as GovernedActionIntent;
    if (
      intent.id !== id ||
      intent.runId !== invocation.runId ||
      intent.capabilityRef !== row.capabilityRef
    )
      return denied("intent_identity_changed");
    const resumed =
      (await this.#covered(intent, invocation, extras, signal)) ??
      (await this.#resumeHeld(intent, signal));
    if (resumed) return resumed;
    const { permission, basis } = await this.#evaluate(intent, source.sourceType, signal, {
      tool: row.tool,
      parameterFingerprint: parameterFingerprint(invocation.arguments),
      externalSources,
      inWords: async () => {
        const locale = cardLocaleOf(await this.#options.readLocale?.().catch(() => null));
        return { title: plainActionTitle(row, invocation.arguments, locale), locale };
      },
      ...(handOver ? { display: handOverDisplay(extras.display, handOver), handOver: true } : {}),
      ...(!handOver && extras.display ? { display: extras.display } : {}),
      ...(alwaysAsk ? { alwaysAsk } : {}),
      ...(ask ? { answerGoesTo: ask.answerGoesTo } : {}),
      ...(extras.tellFirst ? { tellFirst: extras.tellFirst } : {}),
      ...(extras.ownerChoice ? { ownerChoice: extras.ownerChoice } : {}),
    });
    if (extras.covers !== undefined) {
      if (permission.decision === "ALLOW")
        await this.#recordCovered(intent, row, invocation, extras.covers, basis);
      return permission;
    }
    const entry = await this.#record(intent, row, invocation, extras, permission, basis);
    if (permission.decision === "ALLOW" && entry && !(await this.#held(entry, signal)))
      return withdrawnDecision();
    return permission;
  }

  async coveredByAllowance(
    invocation: RuntimeToolInvocation,
    row: ToolActionRow,
    extras: Pick<OwnerScopeIntentExtras, "targets" | "step">,
  ): Promise<boolean> {
    const { allowances, clock } = this.#options;
    if (!allowances || row.authorization !== "owner_scope" || row.outsideEffect) return false;
    const source = await this.#ownedSource(invocation.runId);
    if (!source) return false;
    const now = clock.now();
    const intent = this.#proposed(
      {
        invocation,
        row,
        source,
        extras,
        id: intentIdFor(invocation, extras.step),
        now,
        expiresAt: new Date(Date.parse(now) + this.#options.intentLifetimeMs).toISOString(),
      },
      deterministicFactCodes(row, source, await this.#externalSources(invocation, source)),
    );
    return (await allowances.match(intent)) !== undefined;
  }

  async #ownedSource(
    runId: RuntimeToolInvocation["runId"],
  ): Promise<RunExecutionSource | undefined> {
    const { ownerId, agentId } = this.#options.configuration;
    const source = await this.#options.source.read(runId);
    return source?.runId === runId && source.ownerId === ownerId && source.agentId === agentId
      ? source
      : undefined;
  }

  #proposed(
    input: {
      readonly invocation: RuntimeToolInvocation;
      readonly row: ToolActionRow;
      readonly source: RunExecutionSource;
      readonly extras: Pick<
        OwnerScopeIntentExtras,
        "targets" | "covers" | "handOver" | "disclosure"
      >;
      readonly id: string;
      readonly now: string;
      readonly expiresAt: string;
    },
    codes: readonly PolicyFactCode[],
  ): GovernedActionIntent {
    const { configuration } = this.#options;
    const { invocation, row, source, extras, id, now, expiresAt } = input;
    const toolTargets: readonly IntentTarget[] = [
      { type: row.targetType, ref: configuration.ownerId },
      { type: "tool", ref: row.tool },
      { type: "input-digest", ref: digest(invocation.arguments) },
    ];
    const unrated: Omit<GovernedActionIntent, "finalRisk"> = {
      contractVersion: "authorization.v2",
      id,
      ownerId: configuration.ownerId,
      agentId: configuration.agentId,
      runId: invocation.runId,
      threadId: invocation.context?.threadId ?? source.threadId ?? `run:${invocation.runId}`,
      capabilityRef: invocation.capabilityRef,
      capabilityVersion: BUILT_IN_CAPABILITY_VERSION,
      operation: row.operation,
      resourceRef: id,
      resourceRefs: [id],
      targets: [
        ...toolTargets,
        ...(extras.targets ?? []),
        ...(extras.handOver
          ? [{ type: APPROVAL_HAND_OVER_TARGET, ref: extras.handOver.browser }]
          : []),
      ],
      dataClassification: invocation.dataClassification,
      sideEffect: row.sideEffect,
      estimatedCostMicros: 0,
      frequency: { count: 1, intervalMs: null },
      idempotencyKey: id as GovernedActionIntent["idempotencyKey"],
      reversible: row.reversible,
      requestedAt: now,
      expiresAt,
      actionKind: row.actionKind,
      disclosure: extras.disclosure ?? row.disclosure,
      recipients: [],
      credentialOrAccessChange: false,
      modelClassification: {
        actionKind: row.actionKind,
        suggestedRisk: ACTION_KIND_RISK_BASELINE[row.actionKind],
        reasonCode: "product_owner_scope",
      },
      deterministicFacts: runtimePolicyFacts(codes),
    };
    const intent: GovernedActionIntent = {
      ...unrated,
      finalRisk: computeActionRisk({ ...unrated, finalRisk: "LOW" }),
    };
    if (!extras.covers) return intent;
    const covered = coveredCallTargets(
      extras.covers.map(({ targets, title }) => ({
        intent: { ...intent, targets: [...toolTargets, ...targets] },
        title,
      })),
    );
    return { ...intent, targets: [...intent.targets, ...covered] };
  }

  async #covered(
    intent: GovernedActionIntent,
    invocation: RuntimeToolInvocation,
    extras: OwnerScopeIntentExtras,
    signal?: AbortSignal,
  ): Promise<PermissionDecision | undefined> {
    if (extras.coveredBy === undefined) return undefined;
    const entry = await this.#options.ledger?.get({
      ownerId: intent.ownerId,
      agentId: intent.agentId,
      id: intent.id,
    });
    if (!entry || entry.basisRef !== intentIdFor(invocation, extras.coveredBy)) return undefined;
    if (withdrawn(entry)) return withdrawnDecision();
    if (entry.state !== "started") return undefined;
    if (!(await this.#held(entry, signal))) return withdrawnDecision();
    return allowedAs(intent, entry);
  }

  async #recordCovered(
    batch: GovernedActionIntent,
    row: ToolActionRow,
    invocation: RuntimeToolInvocation,
    covers: readonly OwnerScopeCoveredStep[],
    basis: DecisionBasis | null,
  ): Promise<void> {
    const ledger = this.#options.ledger;
    if (!ledger || row.undo === undefined || row.undo === "not_listed") return;
    const hold = await this.#holdUntil(row.sideEffect, basis);
    const createdAt = this.#options.clock.now();
    const detail = Object.fromEntries(
      ACTION_LEDGER_LOCALES.map((locale) => [
        locale,
        bounded(row.detail(invocation.arguments, locale), LEDGER_DETAIL_CHARACTERS) ?? row.tool,
      ]),
    ) as Record<(typeof ACTION_LEDGER_LOCALES)[number], string>;
    for (const covered of covers)
      await ledger.record({
        id: intentIdFor(invocation, covered.step),
        ownerId: batch.ownerId,
        agentId: batch.agentId,
        runId: batch.runId,
        toolCallId: invocation.toolCallId,
        step: covered.step,
        threadId: batch.threadId,
        tool: row.tool,
        capabilityRef: batch.capabilityRef,
        detail,
        title: bounded(covered.title, LEDGER_TITLE_CHARACTERS),
        preview: bounded(covered.preview, LEDGER_PREVIEW_CHARACTERS),
        reason: bounded(invocation.actionReason, ACTION_REASON_CHARACTERS),
        undo: row.undo,
        createdAt,
        state: "started",
        basis: basis?.basis ?? "policy",
        basisRef: batch.id,
        holdUntil: covered.ownThingsOnly ? null : hold,
      });
  }

  async #resumeHeld(
    intent: GovernedActionIntent,
    signal?: AbortSignal,
  ): Promise<PermissionDecision | undefined> {
    const entry = await this.#options.ledger?.get({
      ownerId: intent.ownerId,
      agentId: intent.agentId,
      id: intent.id,
    });
    if (
      entry?.state !== "started" ||
      entry.holdUntil === null ||
      this.#options.clock.now() >= entry.holdUntil
    )
      return undefined;
    if (!(await this.#held(entry, signal))) return withdrawnDecision();
    return allowedAs(intent, entry);
  }

  async #holdFor(
    intent: GovernedActionIntent,
    basis: DecisionBasis | null,
  ): Promise<string | null> {
    const ownOnly = intent.deterministicFacts.some(
      ({ code }) => code === POLICY_FACT_CODES.ownAppThings,
    );
    return ownOnly ? null : this.#holdUntil(intent.sideEffect, basis);
  }

  async #holdUntil(
    sideEffect: GovernedActionIntent["sideEffect"],
    basis: DecisionBasis | null,
  ): Promise<string | null> {
    const hold = this.#options.hold;
    if (!hold || sideEffect !== "irreversible") return null;
    const asked = await hold.seconds();
    const minimum = ownerJustSaidYes(basis) ? 0 : ACTION_HOLD_UNASKED_MINIMUM_SECONDS;
    const seconds = Math.min(
      Math.max(Number.isFinite(asked) ? Math.trunc(asked) : 0, minimum),
      ACTION_HOLD_MAXIMUM_SECONDS,
    );
    if (seconds === 0) return null;
    return new Date(Date.parse(this.#options.clock.now()) + seconds * 1000).toISOString();
  }

  async #held(entry: ActionLedgerEntry, signal?: AbortSignal): Promise<boolean> {
    const ledger = this.#options.ledger;
    const { clock } = this.#options;
    const sleep = this.#options.hold?.sleep ?? sleepFor;
    let current: ActionLedgerEntry | undefined = entry;
    while (current?.state === "started" && current.holdUntil !== null) {
      const remaining = Date.parse(current.holdUntil) - Date.parse(clock.now());
      if (remaining > 0) await sleep(Math.min(remaining, HOLD_POLL_MS), signal);
      current = await ledger?.get({
        ownerId: entry.ownerId,
        agentId: entry.agentId,
        id: entry.id,
      });
      if (remaining <= 0) break;
    }
    return !withdrawn(current);
  }

  async #record(
    intent: GovernedActionIntent,
    row: ToolActionRow,
    invocation: RuntimeToolInvocation,
    extras: OwnerScopeIntentExtras,
    permission: PermissionDecision,
    basis: DecisionBasis | null,
  ): Promise<ActionLedgerEntry | undefined> {
    const ledger = this.#options.ledger;
    if (!ledger || row.undo === undefined || row.undo === "not_listed") return undefined;
    if (permission.decision === "DENY") return undefined;
    const display = extras.display ? await extras.display() : undefined;
    const detail = Object.fromEntries(
      ACTION_LEDGER_LOCALES.map((locale) => [
        locale,
        bounded(row.detail(invocation.arguments, locale), LEDGER_DETAIL_CHARACTERS) ?? row.tool,
      ]),
    ) as Record<(typeof ACTION_LEDGER_LOCALES)[number], string>;
    const common = {
      id: intent.id,
      ownerId: intent.ownerId,
      agentId: intent.agentId,
      runId: intent.runId,
      toolCallId: invocation.toolCallId,
      step: extras.step ?? null,
      threadId: intent.threadId,
      tool: row.tool,
      capabilityRef: intent.capabilityRef,
      detail,
      title: bounded(display?.displayTitle, LEDGER_TITLE_CHARACTERS),
      preview: bounded(display?.bodyPreview, LEDGER_PREVIEW_CHARACTERS),
      reason: bounded(invocation.actionReason, ACTION_REASON_CHARACTERS),
      undo: row.undo,
      createdAt: this.#options.clock.now(),
    };
    return ledger.record(
      permission.decision === "ALLOW"
        ? {
            ...common,
            state: "started",
            basis: basis?.basis ?? "policy",
            basisRef: bounded(basis?.ref, 300),
            holdUntil: await this.#holdFor(intent, basis),
          }
        : { ...common, state: "asked" },
    );
  }

  async #externalSources(
    invocation: RuntimeToolInvocation,
    source: RunExecutionSource,
  ): Promise<readonly string[]> {
    const marks = this.#options.externalContent;
    const eventOrigin = externalEventOrigin(source);
    if (!marks) return eventOrigin === null ? [] : [eventOrigin];
    if (eventOrigin !== null) await marks.mark(invocation.runId, eventOrigin);
    const found: ExternalContentSource[] = [...(await marks.read(invocation.runId))];
    return [...new Set(found.map(({ origin }) => origin))].sort();
  }

  async amendCard(
    approvalId: string,
    card: {
      readonly targets: readonly IntentTarget[];
      readonly dataClassification?: RuntimeToolInvocation["dataClassification"];
      readonly display: Pick<ApprovalDisplayInput, "displayTitle" | "bodyPreview">;
    },
  ): Promise<ApprovalRequest | null> {
    const current = await this.#openCard(approvalId);
    if (!current) return null;
    const { intentSnapshot: intent, display } = current;
    const amended = intentCoveringMore(intent, card.targets, card.dataClassification);
    return this.#unlessAnswered(
      this.#options.store.amendApproval({
        approvalRequestId: approvalId,
        expectedRevision: current.revision,
        intentSnapshot: amended,
        semanticSnapshotHash: actionIntentFingerprint(amended),
        display: {
          ...display,
          askedBecause: display?.askedBecause ?? { kind: "no_rule_allows" },
          origin: display?.origin ?? null,
          displayTitle: card.display.displayTitle,
          bodyPreview: card.display.bodyPreview,
        },
        now: this.#options.clock.now(),
      }),
    );
  }

  async withdrawCard(approvalId: string): Promise<void> {
    const current = await this.#openCard(approvalId);
    if (!current) return;
    await this.#unlessAnswered(
      this.#options.store.resolveApproval({
        approvalRequestId: approvalId,
        expectedRevision: current.revision,
        semanticSnapshotHash: current.semanticSnapshotHash,
        resolution: "expired",
        decidedAt: this.#options.clock.now(),
        grant: null,
      }),
    );
  }

  async #openCard(approvalId: string): Promise<GovernedApprovalRequest | null> {
    const { configuration, clock, store } = this.#options;
    const current = await store.getApproval(approvalId);
    return current?.status === "pending" &&
      current.ownerId === configuration.ownerId &&
      current.agentId === configuration.agentId &&
      "contractVersion" in current.intentSnapshot &&
      clock.now() < current.expiresAt
      ? (current as GovernedApprovalRequest)
      : null;
  }

  async #unlessAnswered(written: Promise<ApprovalRequest>): Promise<ApprovalRequest | null> {
    try {
      return await written;
    } catch (error) {
      if (error instanceof ApplicationPortError && error.code === PORT_ERROR_CODES.CONFLICT)
        return null;
      throw error;
    }
  }

  async approvalOutcome(
    approvalId: string,
    signal?: AbortSignal,
  ): Promise<
    | { readonly kind: "unknown" | "pending" }
    | { readonly kind: "denied" | "expired" }
    | { readonly kind: "allowed"; readonly recentlyAuthenticated: boolean }
    | { readonly kind: "refused"; readonly reasonCode: string }
  > {
    const { configuration, clock, store } = this.#options;
    const approval = await store.getApproval(approvalId);
    if (
      !approval ||
      approval.ownerId !== configuration.ownerId ||
      approval.agentId !== configuration.agentId ||
      !("contractVersion" in approval.intentSnapshot)
    )
      return { kind: "unknown" };
    if (approval.status === "pending")
      return clock.now() >= approval.expiresAt ? { kind: "expired" } : { kind: "pending" };
    if (approval.status === "denied" || approval.status === "expired")
      return { kind: approval.status };
    const source = await this.#options.source.read(approval.runId);
    if (!source) return { kind: "refused", reasonCode: "run_source_unavailable" };
    const decision = await this.decide(
      approval.intentSnapshot as GovernedActionIntent,
      source.sourceType,
      signal,
    );
    if (decision.decision !== "ALLOW")
      return {
        kind: "refused",
        reasonCode: decision.decision === "DENY" ? decision.reasonCode : "approval_pending",
      };
    const ledger = this.#options.ledger;
    if (ledger) {
      const basis: DecisionBasis = { basis: "approved", ref: bounded(approvalId, 300) };
      const scope = { ownerId: approval.ownerId, agentId: approval.agentId, id: approval.intentId };
      let entry = await ledger.get(scope);
      if (entry?.state === "asked")
        entry = await ledger.start({
          ...scope,
          basis: basis.basis,
          basisRef: basis.ref,
          holdUntil: await this.#holdFor(approval.intentSnapshot as GovernedActionIntent, basis),
          at: clock.now(),
        });
      if (withdrawn(entry)) return { kind: "denied" };
      if (entry?.state === "started" && entry.holdUntil !== null) {
        if (clock.now() < entry.holdUntil) return { kind: "pending" };
        if (withdrawn(await ledger.get(scope))) return { kind: "denied" };
      }
    }
    const governed = approval as ApprovalRequest & {
      readonly recentAuthenticationRef?: string | null;
    };
    return {
      kind: "allowed",
      recentlyAuthenticated:
        typeof governed.recentAuthenticationRef === "string" &&
        governed.recentAuthenticationRef !== "",
    };
  }

  async decide(
    intent: GovernedActionIntent,
    sourceType: RunExecutionSource["sourceType"],
    signal?: AbortSignal,
    context?: OwnerScopeDecisionContext,
  ): Promise<PermissionDecision> {
    return (await this.#evaluate(intent, sourceType, signal, context)).permission;
  }

  async #evaluate(
    intent: GovernedActionIntent,
    sourceType: RunExecutionSource["sourceType"],
    signal?: AbortSignal,
    context?: OwnerScopeDecisionContext,
  ): Promise<{ readonly permission: PermissionDecision; readonly basis: DecisionBasis | null }> {
    const { clock } = this.#options;
    const id = intent.id;
    signal?.throwIfAborted();
    if (context?.handOver || context?.alwaysAsk) return this.#askOwner(intent, context, signal);
    const rule = decideActionRules(
      this.#judge,
      actionGateFacts(intent, sourceType),
      this.#options.rules ?? BUILT_IN_ACTION_RULES,
    );
    if (rule.outcome === "refuse") {
      await this.#audit(intent, rule.hit, sourceType, context);
      return {
        permission: Object.freeze({
          decision: "DENY",
          reasonCode: "action_rule_refused",
          alternativesAllowed: true,
        }),
        basis: null,
      };
    }
    const { ownerChoice } = context ?? {};
    const chosenDirect =
      ownerChoice?.choice === "do" && rule.outcome !== "ask_owner" && mayBeDirect(intent)
        ? ownerChoice
        : undefined;
    if (chosenDirect)
      await applyOwnerPolicyAuthorization({
        store: this.#options.store,
        clock,
        ids: this.#options.ids,
        intent,
        key: chosenDirect.key,
        revision: chosenDirect.revision,
        auditId: `owner-scope-ability:${digest([id, chosenDirect.key, chosenDirect.revision])}`,
        auditAction: "authorization.owner_ability.used",
        appendAudit: (record) => appendAuditRecord(this.#options.audit, record),
      });
    const standing =
      chosenDirect === undefined &&
      ownerChoice?.choice !== "ask" &&
      rule.outcome === "allow_preauthorized" &&
      rule.hit
        ? await this.#standingAuthorization(rule.hit)
        : undefined;
    if (standing && rule.hit)
      await applyOwnerPolicyAuthorization({
        store: this.#options.store,
        clock,
        ids: this.#options.ids,
        intent,
        key: standing.key,
        revision: standing.revision,
        auditId: `owner-scope-preauthorized:${digest([id, rule.hit.id, rule.hit.revision])}`,
        auditAction: "authorization.action_rule.preauthorized",
        appendAudit: (record) => appendAuditRecord(this.#options.audit, record),
      });
    const allowance =
      standing === undefined && chosenDirect === undefined
        ? await this.#options.allowances?.match(intent)
        : undefined;
    if (allowance)
      await applyOwnerPolicyAuthorization({
        store: this.#options.store,
        clock,
        ids: this.#options.ids,
        intent,
        key: allowance.key,
        revision: allowance.revision,
        auditId: `owner-scope-allowance:${digest([id, allowance.key, allowance.revision])}`,
        auditAction: "authorization.owner_allowance.used",
        appendAudit: (record) => appendAuditRecord(this.#options.audit, record),
      });
    const chosen =
      standing === undefined && chosenDirect === undefined && allowance === undefined && context
        ? await this.#options.optionGrants?.claimGrant({
            runId: intent.runId,
            tool: context.tool,
            parameterFingerprint: context.parameterFingerprint,
            intentId: id,
          })
        : undefined;
    if (chosen) {
      await applyOwnerPolicyAuthorization({
        store: this.#options.store,
        clock,
        ids: this.#options.ids,
        intent,
        key: chosen.key,
        revision: chosen.revision,
        auditId: `owner-scope-option:${digest([id, chosen.key, chosen.revision])}`,
        auditAction: "authorization.owner_option.chosen",
        appendAudit: (record) => appendAuditRecord(this.#options.audit, record),
      });
    }
    const permission = await this.#policy.evaluate(intent, {
      uiAvailable: true,
      approvalExpiresAt: intent.expiresAt,
      ...(context?.display ? { display: context.display } : {}),
      ...(context?.inWords ? { inWords: context.inWords } : {}),
      ...(rule.outcome === "ask_owner" && rule.hit
        ? { askedBecause: askedBecause(rule.hit, context?.externalSources ?? []) }
        : ownerChoice?.choice === "ask"
          ? { askedBecause: askedByOwnerChoice(ownerChoice) }
          : {}),
      ...(context?.tellFirst ? { tellFirst: context.tellFirst } : {}),
      ...(signal ? { signal } : {}),
    });
    if (permission.decision !== "ALLOW") return { permission, basis: null };
    await this.#policy.commitDispatch(permission, intent.id);
    const basis: DecisionBasis =
      standing && rule.hit
        ? { basis: "rule", ref: rule.hit.id }
        : (chosenDirect ?? allowance)
          ? { basis: "allowance", ref: (chosenDirect ?? allowance)?.key ?? null }
          : chosen
            ? { basis: "option", ref: chosen.key }
            : permission.basis.type === "grant"
              ? { basis: "approved", ref: permission.basis.ref }
              : { basis: "policy", ref: permission.basis.ref };
    return { permission, basis };
  }

  async #askOwner(
    intent: GovernedActionIntent,
    context: OwnerScopeDecisionContext,
    signal?: AbortSignal,
  ): Promise<{ readonly permission: PermissionDecision; readonly basis: DecisionBasis | null }> {
    const permission = await this.#policy.evaluate(intent, {
      uiAvailable: true,
      approvalExpiresAt: intent.expiresAt,
      ...(context.answerGoesTo ? { answerGoesTo: context.answerGoesTo } : {}),
      ...(context.display ? { display: context.display } : {}),
      ...(context.inWords ? { inWords: context.inWords } : {}),
      ...(context.tellFirst ? { tellFirst: context.tellFirst } : {}),
      ...(signal ? { signal } : {}),
    });
    if (permission.decision !== "ALLOW") return { permission, basis: null };
    await this.#policy.commitDispatch(permission, intent.id);
    return {
      permission,
      basis:
        permission.basis.type === "grant"
          ? { basis: "approved", ref: permission.basis.ref }
          : { basis: "policy", ref: permission.basis.ref },
    };
  }

  async #standingAuthorization(
    hit: RuleHit,
  ): Promise<{ readonly key: string; readonly revision: number } | undefined> {
    const { configuration, state, clock } = this.#options;
    const key = actionRuleAuthorizationKey(hit.id);
    const read = () => state.readScopedState(configuration.ownerId, configuration.agentId, key);
    let record = await read();
    if (record?.value["enabled"] !== true || record.value["ruleRevision"] !== hit.revision) {
      const value = { enabled: true, ruleRevision: hit.revision, actorId: "default" };
      const idempotencyKey = `${key}:rule-revision:${hit.revision}:${record?.revision ?? 0}`;
      await state.commitStateAndEvents({
        command: {
          ownerId: configuration.ownerId,
          agentId: configuration.agentId,
          commandType: "authorization.action_rule.default",
          idempotencyKey: idempotencyKey as IdempotentAgentCommand["idempotencyKey"],
          commandFingerprint: digest(value),
          authority: this.#options.authority(),
        },
        state: { key, expectedRevision: record?.revision ?? null, value },
        events: [],
        resultRef: key,
        committedAt: clock.now(),
      });
      record = await read();
      if (!record || record.value["enabled"] !== true) return undefined;
    }
    return { key, revision: record.revision };
  }

  async #audit(
    intent: GovernedActionIntent,
    hit: RuleHit | null,
    sourceType: RunExecutionSource["sourceType"],
    context: OwnerScopeDecisionContext | undefined,
  ): Promise<void> {
    const { configuration, state, clock } = this.#options;
    const key = actionRefusalKey(intent.id);
    const refusedAt = clock.now();
    const value = {
      intentId: intent.id,
      runId: intent.runId,
      ruleId: hit?.id ?? null,
      ruleRevision: hit?.revision ?? null,
      runSource: sourceType,
      tool: context?.tool ?? intent.capabilityRef,
      capabilityRef: intent.capabilityRef,
      parameterFingerprint: context?.parameterFingerprint ?? null,
      externalSources: [...(context?.externalSources ?? [])],
      refusedAt,
    };
    const read = () => state.readScopedState(configuration.ownerId, configuration.agentId, key);
    let existing = await read();
    if (!existing) {
      await state
        .commitStateAndEvents({
          command: {
            ownerId: configuration.ownerId,
            agentId: configuration.agentId,
            commandType: "authorization.action_rule.refused",
            idempotencyKey: key as IdempotentAgentCommand["idempotencyKey"],
            commandFingerprint: digest(value),
            authority: this.#options.authority(),
          },
          state: { key, expectedRevision: null, value },
          events: [],
          resultRef: key,
          committedAt: refusedAt,
        })
        .catch(async (error: unknown) => {
          if (!(await read())) throw error;
        });
      existing = await read();
    }
    const recorded = existing?.value["refusedAt"];
    await appendAuditRecord(this.#options.audit, {
      id: `owner-scope-rule:${digest([intent.id, `refused:${hit?.id ?? ""}`])}`,
      ownerId: intent.ownerId,
      agentId: intent.agentId,
      action: "authorization.action_rule.refused",
      targetRef: key,
      outcome: "rejected",
      occurredAt: typeof recorded === "string" ? recorded : refusedAt,
    });
  }
}
