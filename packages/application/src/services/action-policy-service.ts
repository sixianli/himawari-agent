import type {
  ActionKind,
  ActionRiskLevel,
  ApprovalAnswerGoesTo,
  ApprovalAskedBecause,
  ApprovalDisplay,
  ApprovalDisplayInput,
  ApprovalRequest,
  AuthorizationReservation,
  AuthorizationStorePort,
  AutomaticActionReviewPort,
  GovernedActionIntent,
  GovernedApprovalRequest,
  GovernedGrantRecord,
  PermissionDecision,
  PermissionDenyDecision,
  PermissionDenyRule,
  PermissionPolicy,
} from "../ports/authorization.js";
import { ACTION_KINDS, ACTION_RISK_LEVELS } from "../ports/authorization.js";
import {
  ApplicationPortError,
  type DataClassification,
  PORT_ERROR_CODES,
} from "../ports/common.js";
import type { ClockPort, IdGeneratorPort } from "../ports/system.js";
import type { ToolFailureCode } from "../ports/tool-failures.js";
import {
  approvalMatchesIntent,
  canonicalAuthorizationSnapshot,
  governedGrantAuthorityCovers,
} from "./action-intent-snapshot.js";
import { isModelVisible } from "./model-visibility.js";
import { actionIntentFingerprint } from "./permission-service.js";
import {
  type CardInWords,
  type CardWordsProblem,
  checkedCard,
  UNNAMED_CARD,
} from "./plain-card-words.js";
import { assertPolicyFactCodes, POLICY_FACT_CODES } from "./policy-fact-registry.js";
import { RESULTS_NOT_TOLD } from "./run-account.js";

const TOOL_TARGETS: ReadonlySet<string> = new Set(["tool", "app-tool"]);

export interface CardReworded {
  readonly problem: CardWordsProblem | "untitled";
  readonly capabilityRef: string;
}

const RISK_RANK: Readonly<Record<ActionRiskLevel, number>> = Object.freeze({
  LOW: 0,
  MEDIUM: 1,
  HIGH: 2,
  CRITICAL: 3,
});

export const ACTION_KIND_RISK_BASELINE: Readonly<Record<ActionKind, ActionRiskLevel>> =
  Object.freeze({
    READ: "LOW",
    CREATE_OR_UPDATE: "MEDIUM",
    DELETE: "HIGH",
    COMMUNICATE: "HIGH",
    PURCHASE_OR_FUNDS: "CRITICAL",
    CREDENTIAL_OR_ACCESS: "CRITICAL",
    PRODUCTION_OR_RECOVERY: "CRITICAL",
    PUBLICATION: "CRITICAL",
    LEGAL_COMMITMENT: "CRITICAL",
    PHYSICAL_SAFETY: "CRITICAL",
    INSTALL_OR_EXECUTE_CODE: "HIGH",
  });

function highestRisk(risks: readonly ActionRiskLevel[]): ActionRiskLevel {
  return risks.reduce((highest, current) =>
    RISK_RANK[current] > RISK_RANK[highest] ? current : highest,
  );
}

export function computeActionRisk(intent: GovernedActionIntent): ActionRiskLevel {
  const facts = intent.deterministicFacts.map(({ minimumRisk }) => minimumRisk);
  if (intent.actionKind === "DELETE" && !intent.reversible) facts.push("CRITICAL");
  if (intent.credentialOrAccessChange) facts.push("CRITICAL");
  if (intent.disclosure === "public") facts.push("CRITICAL");
  return highestRisk([
    ACTION_KIND_RISK_BASELINE[intent.actionKind],
    intent.modelClassification.suggestedRisk,
    ...facts,
  ]);
}

function requiredText(value: string, name: string): void {
  if (value.trim().length === 0) {
    throw new ApplicationPortError(PORT_ERROR_CODES.INVALID_OPERATION, `${name} is required`);
  }
}

export function validateGovernedActionIntent(intent: GovernedActionIntent): void {
  const expectedKeys = new Set([
    "id",
    "ownerId",
    "agentId",
    "runId",
    "capabilityRef",
    "operation",
    "resourceRef",
    "dataClassification",
    "sideEffect",
    "estimatedCostMicros",
    "frequency",
    "idempotencyKey",
    "reversible",
    "requestedAt",
    "contractVersion",
    "threadId",
    "actionKind",
    "capabilityVersion",
    "targets",
    "resourceRefs",
    "disclosure",
    "recipients",
    "credentialOrAccessChange",
    "expiresAt",
    "modelClassification",
    "deterministicFacts",
    "finalRisk",
  ]);
  const kind = intent.actionKind as string;
  const modelKind = intent.modelClassification.actionKind as string;
  const suggestedRisk = intent.modelClassification.suggestedRisk as string;
  if (
    intent.contractVersion !== "authorization.v2" ||
    !ACTION_KINDS.includes(kind as ActionKind) ||
    !ACTION_KINDS.includes(modelKind as ActionKind) ||
    !ACTION_RISK_LEVELS.includes(suggestedRisk as ActionRiskLevel)
  ) {
    throw new ApplicationPortError(
      PORT_ERROR_CODES.INVALID_OPERATION,
      "ActionIntent contains an unknown contract, kind, or risk",
    );
  }
  if (Object.keys(intent).some((key) => !expectedKeys.has(key))) {
    throw new ApplicationPortError(
      PORT_ERROR_CODES.INVALID_OPERATION,
      "ActionIntent contains undeclared semantic parameters",
      { intentId: intent.id },
    );
  }
  for (const [name, value] of [
    ["intent id", intent.id],
    ["thread id", intent.threadId],
    ["capability ref", intent.capabilityRef],
    ["capability version", intent.capabilityVersion],
    ["operation", intent.operation],
    ["resource ref", intent.resourceRef],
    ["idempotency key", intent.idempotencyKey],
    ["classification reason", intent.modelClassification.reasonCode],
  ] as const)
    requiredText(value, name);
  if (
    intent.targets.length === 0 ||
    intent.resourceRefs.length === 0 ||
    !intent.resourceRefs.includes(intent.resourceRef) ||
    intent.targets.some(({ type, ref }) => !type || !ref) ||
    new Set(intent.resourceRefs).size !== intent.resourceRefs.length ||
    new Set(intent.recipients).size !== intent.recipients.length ||
    !Number.isSafeInteger(intent.frequency.count) ||
    !Number.isSafeInteger(intent.estimatedCostMicros) ||
    !Number.isFinite(Date.parse(intent.requestedAt)) ||
    !Number.isFinite(Date.parse(intent.expiresAt)) ||
    new Date(intent.requestedAt).toISOString() !== intent.requestedAt ||
    new Date(intent.expiresAt).toISOString() !== intent.expiresAt ||
    intent.frequency.count < 1 ||
    (intent.frequency.intervalMs !== null && intent.frequency.intervalMs < 1) ||
    intent.estimatedCostMicros < 0 ||
    intent.expiresAt <= intent.requestedAt
  ) {
    throw new ApplicationPortError(
      PORT_ERROR_CODES.INVALID_OPERATION,
      "ActionIntent is incomplete or internally inconsistent",
      { intentId: intent.id },
    );
  }
  assertPolicyFactCodes(intent.deterministicFacts);
  if (intent.modelClassification.actionKind !== intent.actionKind) {
    throw new ApplicationPortError(
      PORT_ERROR_CODES.INVALID_OPERATION,
      "Model classification does not match the fixed action kind",
      { intentId: intent.id },
    );
  }
  if (computeActionRisk(intent) !== intent.finalRisk) {
    throw new ApplicationPortError(
      PORT_ERROR_CODES.NOT_AUTHORITATIVE,
      "Model-provided risk cannot lower the deterministic risk floor",
      { intentId: intent.id },
    );
  }
}

export function freezeGovernedActionIntent(intent: GovernedActionIntent): GovernedActionIntent {
  validateGovernedActionIntent(intent);
  const copy = structuredClone(intent);
  const freeze = (value: unknown): void => {
    if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
      for (const nested of Object.values(value)) freeze(nested);
      Object.freeze(value);
    }
  };
  freeze(copy);
  return copy;
}

export interface CapabilityAuthorizationFacts {
  readonly version: string;
  readonly operations: readonly string[];
  readonly dataClassifications: readonly DataClassification[];
}

export interface CapabilityAuthorizationFactsPort {
  inspect(capabilityRef: string): Promise<CapabilityAuthorizationFacts | undefined>;
}

export interface AuthorizationDecisionTracePort {
  record(input: {
    readonly intentId: string;
    readonly policyVersion: string;
    readonly facts: readonly string[];
    readonly modelRisk: ActionRiskLevel;
    readonly finalRisk: ActionRiskLevel;
    readonly decision: "ALLOW" | "ASK" | "DENY";
    readonly reasonCode: string;
    readonly occurredAt: string;
  }): Promise<void>;
}

export interface ActionPolicyEvaluation {
  readonly uiAvailable: boolean;
  readonly mayAsk?: boolean;
  readonly approvalExpiresAt: string;
  readonly answerGoesTo?: ApprovalAnswerGoesTo;
  readonly display?: () => Promise<ApprovalDisplayInput>;
  readonly inWords?: () => Promise<CardInWords>;
  readonly askedBecause?: ApprovalAskedBecause;
  readonly tellFirst?: () => boolean;
  readonly signal?: AbortSignal;
}

export interface ActionPolicyServiceDependencies {
  readonly store: AuthorizationStorePort;
  readonly capabilities: CapabilityAuthorizationFactsPort;
  readonly clock: ClockPort;
  readonly ids: IdGeneratorPort;
  readonly policy: PermissionPolicy;
  readonly trace?: AuthorizationDecisionTracePort;
  readonly automaticReview?: AutomaticActionReviewPort;
  readonly onCardReworded?: (card: CardReworded) => void;
}

export function capabilityDenial(
  facts: CapabilityAuthorizationFacts | undefined,
  intent: GovernedActionIntent,
): ToolFailureCode | null {
  if (!facts) return "capability_not_registered";
  if (facts.version !== intent.capabilityVersion) return "capability_version_mismatch";
  if (!facts.operations.includes(intent.operation)) return "operation_not_declared";
  if (
    !isModelVisible(intent.dataClassification) &&
    !facts.dataClassifications.includes(intent.dataClassification)
  ) {
    return "data_scope_not_declared";
  }
  return null;
}

export class ActionPolicyService {
  private readonly dependencies: ActionPolicyServiceDependencies;

  constructor(dependencies: ActionPolicyServiceDependencies) {
    this.dependencies = dependencies;
  }

  async commitDispatch(permission: PermissionDecision, dispatchRef: string): Promise<void> {
    if (permission.decision !== "ALLOW" || !permission.authorizationReservation) return;
    const commit = this.dependencies.store.commitAuthorization;
    if (!commit) throw new Error("Authorization store cannot commit quota");
    await commit.call(this.dependencies.store, {
      reservationId: permission.authorizationReservation.id,
      dispatchRef,
      now: this.dependencies.clock.now(),
    });
  }

  async evaluate(
    source: GovernedActionIntent,
    options: ActionPolicyEvaluation,
  ): Promise<PermissionDecision> {
    const current = { ...options };
    const decision = await this.evaluateCurrent(source, current, true);
    return current.signal?.aborted
      ? Object.freeze({
          decision: "DENY",
          reasonCode: "action_cancelled",
          alternativesAllowed: false,
        })
      : decision;
  }

  private async evaluateCurrent(
    source: GovernedActionIntent,
    options: ActionPolicyEvaluation & { builtDisplay?: ApprovalDisplay },
    allowReview: boolean,
  ): Promise<PermissionDecision> {
    let intent: GovernedActionIntent;
    try {
      options.signal?.throwIfAborted();
      intent = freezeGovernedActionIntent(source);
      let now = this.dependencies.clock.now();
      if (now >= intent.expiresAt) return this.finish(intent, "DENY", "intent_expired", now, false);
      const capability = await this.dependencies.capabilities.inspect(intent.capabilityRef);
      options.signal?.throwIfAborted();
      now = this.dependencies.clock.now();
      if (now >= intent.expiresAt) return this.finish(intent, "DENY", "intent_expired", now, false);
      const denial = capabilityDenial(capability, intent);
      if (denial) return this.finish(intent, "DENY", denial, now, false);

      const deniedRule = this.dependencies.policy.rules.find(
        (rule): rule is PermissionDenyRule =>
          rule.effect === "DENY" &&
          rule.capabilityRefs.includes(intent.capabilityRef) &&
          rule.operations.includes(intent.operation) &&
          rule.resourcePrefixes.some((prefix) =>
            intent.resourceRefs.some((ref) => ref.startsWith(prefix)),
          ),
      );
      if (deniedRule) return this.finish(intent, "DENY", deniedRule.reasonCode, now, false);

      const existing = await this.dependencies.store.findApprovalByIntent(intent.id);
      options.signal?.throwIfAborted();
      now = this.dependencies.clock.now();
      if (now >= intent.expiresAt) return this.finish(intent, "DENY", "intent_expired", now, false);
      if (existing) {
        if (!approvalMatchesIntent(existing, intent))
          return this.finish(intent, "DENY", "approval_hash_mismatch", now, false);
        if (existing.status !== "approved") return this.existingApproval(intent, existing, now);
      }
      const priorReservation = await this.dependencies.store.getAuthorizationReservation?.(
        `authorization-reservation:${intent.id}`,
      );
      if (
        priorReservation &&
        canonicalAuthorizationSnapshot(priorReservation.intent) !==
          canonicalAuthorizationSnapshot(intent)
      )
        return this.finish(
          intent,
          "DENY",
          "reservation_identity_changed",
          this.dependencies.clock.now(),
          false,
        );
      const grants = await this.dependencies.store.listGrants(intent.ownerId, intent.agentId);
      options.signal?.throwIfAborted();
      now = this.dependencies.clock.now();
      if (now >= intent.expiresAt) return this.finish(intent, "DENY", "intent_expired", now, false);
      let quotaUnavailable = false;
      for (const candidate of grants) {
        const grant = candidate as GovernedGrantRecord;
        if (priorReservation && priorReservation.grantId !== grant.id) continue;
        if (!this.governedGrantCovers(grant, intent, now)) continue;
        const reserve = this.dependencies.store.reserveAuthorization;
        if (!reserve) throw new Error("Authorization store cannot reserve quota");
        let reservation: AuthorizationReservation;
        try {
          reservation = await reserve.call(this.dependencies.store, {
            grantId: grant.id,
            intent,
            now: this.dependencies.clock.now(),
          });
        } catch (error) {
          if (
            error instanceof ApplicationPortError &&
            error.details["reasonCode"] === "AUTHORIZATION_QUOTA_UNAVAILABLE"
          ) {
            quotaUnavailable = true;
            continue;
          }
          throw error;
        }
        await this.trace(intent, "ALLOW", "grant", now);
        return Object.freeze({
          decision: "ALLOW",
          basis: Object.freeze({ type: "grant", ref: grant.id }),
          executionScope: grant.scope,
          authorizationReservation: {
            id: reservation.id,
            createdAt: reservation.createdAt,
            expiresAt: reservation.expiresAt,
          },
        });
      }
      options.signal?.throwIfAborted();
      if (priorReservation)
        return this.finish(intent, "DENY", "reserved_authority_unavailable", now, false);
      if (quotaUnavailable)
        return this.finish(intent, "DENY", "authorization_quota_unavailable", now, false);
      if (existing) return this.existingApproval(intent, existing, now);

      const safeReadRule = this.dependencies.policy.rules.find(
        (rule) => rule.effect === "ALLOW" && this.safePolicyRead(rule, intent),
      );
      if (safeReadRule) {
        await this.trace(intent, "ALLOW", safeReadRule.reasonCode, now);
        return Object.freeze({
          decision: "ALLOW",
          basis: Object.freeze({ type: "policy", ref: safeReadRule.id }),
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

      if (options.mayAsk === false)
        return this.finish(intent, "DENY", "approval_not_asked", now, true);
      if (options.approvalExpiresAt <= now || options.approvalExpiresAt > intent.expiresAt) {
        return this.finish(intent, "DENY", "approval_expiry_invalid", now, true);
      }
      if (allowReview && this.dependencies.automaticReview) {
        const review = this.dependencies.automaticReview;
        if (
          !Number.isSafeInteger(review.maximumWaitMs) ||
          review.maximumWaitMs < 1 ||
          review.maximumWaitMs > 300_000
        )
          throw new Error("Invalid automatic review deadline");
        const controller = new AbortController();
        const signal = options.signal
          ? AbortSignal.any([options.signal, controller.signal])
          : controller.signal;
        let timer: ReturnType<typeof setTimeout> | undefined;
        let onAbort: (() => void) | undefined;
        let outcome: Awaited<ReturnType<AutomaticActionReviewPort["review"]>>;
        try {
          const duration = Math.min(
            review.maximumWaitMs,
            Date.parse(options.approvalExpiresAt) - Date.parse(this.dependencies.clock.now()),
          );
          if (duration > 0) {
            const stopped = new Promise<void>((resolve) => {
              onAbort = resolve;
              signal.addEventListener("abort", onAbort, { once: true });
            });
            timer = setTimeout(() => controller.abort(), duration);
            outcome = await Promise.race([
              review.review(
                {
                  intent,
                  policyVersion: this.dependencies.policy.version,
                  deadlineAt: new Date(
                    Date.parse(this.dependencies.clock.now()) + duration,
                  ).toISOString(),
                  approvalExpiresAt: options.approvalExpiresAt,
                },
                signal,
              ),
              stopped.then(() => undefined),
            ]);
          }
        } catch {
        } finally {
          if (timer !== undefined) clearTimeout(timer);
          if (onAbort) signal.removeEventListener("abort", onAbort);
          controller.abort();
        }
        if (outcome?.decision === "alternative")
          return this.finish(
            intent,
            "DENY",
            "automatic_review_suggested_alternative",
            this.dependencies.clock.now(),
            true,
            {
              automaticReview: {
                outcome: "alternative",
                reasonCode: outcome.reasonCode,
                suggestionRef: outcome.suggestionRef,
              },
            },
          );
        return this.evaluateCurrent(intent, options, false);
      }
      options.signal?.throwIfAborted();
      if (options.tellFirst?.()) return this.finish(intent, "DENY", RESULTS_NOT_TOLD, now, true);
      if (!options.builtDisplay) {
        options.builtDisplay = await this.approvalDisplay(intent, options);
        options.signal?.throwIfAborted();
        return this.evaluateCurrent(intent, options, allowReview);
      }
      const display = options.builtDisplay;
      const request: GovernedApprovalRequest = Object.freeze({
        id: this.dependencies.ids.next("approval"),
        display,
        revision: 1,
        ownerId: intent.ownerId,
        agentId: intent.agentId,
        runId: intent.runId,
        intentId: intent.id,
        intentSnapshot: intent,
        semanticSnapshotHash: actionIntentFingerprint(intent),
        finalRisk: intent.finalRisk,
        recentAuthenticationRequired:
          intent.finalRisk === "CRITICAL" ||
          intent.deterministicFacts.some(
            ({ code }) => code === POLICY_FACT_CODES.ownerPresenceRequired,
          ),
        recentAuthenticationRef: null,
        status: "pending",
        deliveryState: options.uiAvailable ? "deliverable" : "queued_no_ui",
        requestedAt: now,
        expiresAt: options.approvalExpiresAt,
        decidedAt: null,
        grantId: null,
        ...(options.answerGoesTo === "program" ? { answerGoesTo: "program" as const } : {}),
      });
      const stored = await this.dependencies.store.createApproval(request);
      if (stored.status !== "pending") return this.evaluateCurrent(intent, options, false);
      await this.trace(
        intent,
        "ASK",
        options.uiAvailable ? "approval_required" : "approval_queued_no_ui",
        now,
      );
      return Object.freeze({ decision: "ASK", approvalRequest: stored });
    } catch {
      return Object.freeze({
        decision: "DENY",
        reasonCode: options.signal?.aborted ? "action_cancelled" : "authorization_component_error",
        alternativesAllowed: false,
      });
    }
  }

  private async approvalDisplay(
    intent: GovernedActionIntent,
    {
      display: build,
      inWords,
      askedBecause,
    }: {
      readonly display?: () => Promise<ApprovalDisplayInput>;
      readonly inWords?: () => Promise<CardInWords>;
      readonly askedBecause?: ApprovalAskedBecause;
    },
  ): Promise<ApprovalDisplay> {
    let input: ApprovalDisplayInput = { displayTitle: null, bodyPreview: null, origin: null };
    if (build) {
      try {
        input = await build();
      } catch {}
    }
    const instead = await (async () => inWords?.())().catch(() => undefined);
    const programNames = [
      intent.capabilityRef,
      ...intent.targets.flatMap(({ type, ref }) => (TOOL_TARGETS.has(type) ? [ref] : [])),
    ];
    const { title, body, problem } = checkedCard(
      {
        title: input.displayTitle,
        body: input.bodyPreview,
        ...(input.bodyQuotes ? { bodyQuotes: true } : {}),
      },
      programNames,
      instead ?? { title: UNNAMED_CARD.zh, locale: "zh" },
    );
    if (problem)
      this.dependencies.onCardReworded?.({ problem, capabilityRef: intent.capabilityRef });
    return Object.freeze({
      displayTitle: title,
      bodyPreview: body,
      origin: input.origin,
      askedBecause: Object.freeze(askedBecause ?? { kind: "no_rule_allows" as const }),
      ...(input.purchase
        ? {
            purchase: Object.freeze({
              site: input.purchase.site,
              page: input.purchase.page,
              shop: input.purchase.shop,
              items: Object.freeze(
                input.purchase.items.map(({ what, quote }) => Object.freeze({ what, quote })),
              ),
              total: input.purchase.total,
              paidWith: input.purchase.paidWith,
            }),
          }
        : {}),
      ...(input.card
        ? {
            card: Object.freeze({
              rows: Object.freeze(
                input.card.rows.map(({ label, value }) => Object.freeze({ label, value })),
              ),
              warnings: Object.freeze([...input.card.warnings]),
              fields: Object.freeze(
                input.card.fields.map(({ label, value }) => Object.freeze({ label, value })),
              ),
              confirm: input.card.confirm,
              ...(input.card.always === undefined ? {} : { always: input.card.always }),
              decline: input.card.decline,
              ...(input.card.newLogin
                ? {
                    newLogin: Object.freeze({
                      name: input.card.newLogin.name,
                      username: input.card.newLogin.username,
                    }),
                  }
                : {}),
            }),
          }
        : {}),
      ...(input.passwordAsk ? { passwordAsk: Object.freeze({ ...input.passwordAsk }) } : {}),
      ...(input.accessAsk ? { accessAsk: Object.freeze({ ...input.accessAsk }) } : {}),
      ...(input.macChrome ? { macChrome: Object.freeze({ ...input.macChrome }) } : {}),
      ...(input.macApp ? { macApp: Object.freeze({ ...input.macApp }) } : {}),
      ...(input.phoneCallId ? { phoneCallId: input.phoneCallId } : {}),
      ...(input.handOver
        ? {
            handOver: Object.freeze({
              browser: input.handOver.browser,
              url: input.handOver.url,
              ...(input.handOver.own ? { own: input.handOver.own } : {}),
              ...(input.handOver.clears ? { clears: input.handOver.clears } : {}),
              ...(input.handOver.spot ? { spot: input.handOver.spot } : {}),
              ...(input.handOver.reason ? { reason: input.handOver.reason } : {}),
              ...(input.handOver.signIn
                ? {
                    signIn: Object.freeze({
                      host: input.handOver.signIn.host,
                      fields: Object.freeze(
                        input.handOver.signIn.fields.map((field) => Object.freeze({ ...field })),
                      ),
                    }),
                  }
                : {}),
            }),
          }
        : {}),
    });
  }

  private governedGrantCovers(
    grant: GovernedGrantRecord,
    intent: GovernedActionIntent,
    now: string,
  ): boolean {
    return governedGrantAuthorityCovers(grant, intent, now);
  }

  private safePolicyRead(
    rule: PermissionPolicy["rules"][number],
    intent: GovernedActionIntent,
  ): boolean {
    return (
      intent.actionKind === "READ" &&
      intent.finalRisk === "LOW" &&
      intent.sideEffect === "none" &&
      intent.disclosure === "none" &&
      intent.recipients.length === 0 &&
      intent.credentialOrAccessChange === false &&
      isModelVisible(intent.dataClassification) &&
      rule.capabilityRefs.includes(intent.capabilityRef) &&
      rule.operations.includes(intent.operation) &&
      intent.resourceRefs.every((ref) =>
        rule.resourcePrefixes.some((prefix) => prefix.length > 1 && ref.startsWith(prefix)),
      ) &&
      rule.dataClassifications.includes(intent.dataClassification) &&
      rule.sideEffects.includes(intent.sideEffect) &&
      intent.estimatedCostMicros <= rule.maxCostMicros
    );
  }

  private async existingApproval(
    intent: GovernedActionIntent,
    approval: ApprovalRequest,
    now: string,
  ): Promise<PermissionDecision> {
    if (!approvalMatchesIntent(approval, intent)) {
      return this.finish(intent, "DENY", "approval_hash_mismatch", now, false);
    }
    if (approval.status !== "pending") {
      return this.finish(intent, "DENY", `approval_${approval.status}`, now, true);
    }
    if (now >= approval.expiresAt)
      return this.finish(intent, "DENY", "approval_expired", now, true);
    await this.trace(intent, "ASK", "approval_pending", now);
    return Object.freeze({ decision: "ASK", approvalRequest: approval });
  }

  private async finish(
    intent: GovernedActionIntent,
    decision: "DENY",
    reasonCode: ToolFailureCode,
    now: string,
    alternativesAllowed: boolean,
    extra: Pick<PermissionDenyDecision, "automaticReview"> = {},
  ): Promise<PermissionDecision> {
    await this.trace(intent, decision, reasonCode, now);
    return Object.freeze({ decision, reasonCode, alternativesAllowed, ...extra });
  }

  private async trace(
    intent: GovernedActionIntent,
    decision: "ALLOW" | "ASK" | "DENY",
    reasonCode: string,
    now: string,
  ): Promise<void> {
    await this.dependencies.trace?.record({
      intentId: intent.id,
      policyVersion: this.dependencies.policy.version,
      facts: intent.deterministicFacts.map(({ code }) => code),
      modelRisk: intent.modelClassification.suggestedRisk,
      finalRisk: intent.finalRisk,
      decision,
      reasonCode,
      occurredAt: now,
    });
  }
}
