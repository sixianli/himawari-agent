import { createHash } from "node:crypto";
import {
  APPROVAL_HAND_OVER_TARGET,
  ApplicationPortError,
  type AuthorityFence,
  type AuthorizationStorePort,
  type ClockPort,
  type DeviceAbilityRef,
  type DeviceAbilityStanding,
  type GovernedActionIntent,
  type GovernedApprovalRequest,
  type IdempotentAgentCommand,
  type JsonObject,
  PHONE_APP_TARGET,
  POLICY_FACT_CODES,
  PORT_ERROR_CODES,
  type ProductConfiguration,
} from "@himawari-agent/application";
import {
  APPROVAL_ALLOWANCE_DAYS_DEFAULT,
  APPROVAL_ALLOWANCE_DAYS_MAXIMUM,
  APPROVAL_ALLOWANCE_DAYS_MINIMUM,
  APPROVAL_ALLOWANCE_INTENT_PREFIX,
  type GatewayV2Command,
} from "@himawari-agent/gateway-contracts";
import type { SqliteProductStateRepository } from "@himawari-agent/persistence-sqlite";
import { isConflict } from "./context-external-content.js";

export const OWNER_ALLOWANCE_SCOPES = ["this_task", "days", "always"] as const;
export type OwnerAllowanceScope = (typeof OWNER_ALLOWANCE_SCOPES)[number];

type AllowanceCommand = Extract<
  GatewayV2Command,
  {
    readonly type:
      | "approval.allowance.set"
      | "approval.allowance.days.set"
      | "approval.allowance.revoke";
  }
>;

const KEY_PREFIX = "owner-allowance:";
const INDEX_KEY = "owner-allowances:index";
const SETTINGS_KEY = "owner-allowances:settings";
const ID_PREFIX = "allowance:";
const DAY_MS = 86_400_000;
const TITLE_LIMIT = 120;
const WRITE_ATTEMPTS = 3;

export interface OwnerAllowanceView {
  readonly allowanceId: string;
  readonly allowFor: OwnerAllowanceScope;
  readonly title: string;
  readonly operation: string;
  readonly recipients: readonly string[];
  readonly threadId: string | null;
  readonly threadTitle: string | null;
  readonly expiresAt: string | null;
  readonly createdAt: string;
}

interface AllowanceValue {
  readonly enabled: boolean;
  readonly allowFor: OwnerAllowanceScope;
  readonly scopeKey: string;
  readonly title: string;
  readonly operation: string;
  readonly recipients: readonly string[];
  readonly threadId: string | null;
  readonly expiresAt: string | null;
  readonly createdAt: string;
  readonly approvalRequestId: string;
}

const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

function factCodes(intent: GovernedActionIntent): readonly string[] {
  return (intent.deterministicFacts ?? []).map(({ code }) => code);
}

const DEVICE_TARGET = "device";
const DEVICE_ACTION_TARGET = "device-action";
const ABILITY_TARGETS: ReadonlySet<string> = new Set([
  "tool",
  DEVICE_TARGET,
  DEVICE_ACTION_TARGET,
  PHONE_APP_TARGET,
]);

function deviceAbilityOf(intent: GovernedActionIntent): DeviceAbilityRef | null {
  const ref = (wanted: string) => intent.targets.find(({ type }) => type === wanted)?.ref;
  const deviceId = ref(DEVICE_TARGET);
  const action = ref(DEVICE_ACTION_TARGET);
  return deviceId === undefined || action === undefined ? null : { deviceId, action };
}

export const COVERED_CALL_TARGET = "covered-call";

interface AllowedCall {
  readonly scopeKey: string;
  readonly title: string | null;
}

export function coveredCallTargets(
  calls: readonly { readonly intent: GovernedActionIntent; readonly title: string | null }[],
): readonly { readonly type: string; readonly ref: string }[] {
  const found = new Map<string, string | null>();
  for (const { intent, title } of calls) {
    const scopeKey = actionScope(intent);
    if (!found.has(scopeKey)) found.set(scopeKey, title);
  }
  return [...found].map(([scopeKey, title]) => ({
    type: COVERED_CALL_TARGET,
    ref: JSON.stringify([scopeKey, title]),
  }));
}

function allowedCalls(intent: GovernedActionIntent, title: string | null): readonly AllowedCall[] {
  const covered = intent.targets.filter(({ type }) => type === COVERED_CALL_TARGET);
  if (covered.length === 0) return [{ scopeKey: actionScope(intent), title }];
  return covered.map(({ ref }) => {
    const [scopeKey, callTitle] = JSON.parse(ref) as [string, string | null];
    return { scopeKey, title: callTitle ?? title };
  });
}

function actionScope(intent: GovernedActionIntent): string {
  const ability = deviceAbilityOf(intent);
  return digest([
    intent.capabilityRef,
    intent.operation,
    intent.actionKind,
    intent.disclosure,
    intent.sideEffect,
    [...intent.recipients].sort(),
    intent.targets
      .filter(({ type }) => type !== "input-digest")
      .filter(({ type }) => ability === null || ABILITY_TARGETS.has(type))
      .map(({ type, ref }) => `${type}\u0000${ref}`)
      .sort(),
  ]);
}

function allowanceId(scopeKey: string, threadId: string | null): string {
  return `${ID_PREFIX}${digest([scopeKey, threadId]).slice(0, 48)}`;
}

function ownerUsesOwnThings(intent: GovernedActionIntent): boolean {
  const facts = factCodes(intent);
  return (
    (facts.includes(POLICY_FACT_CODES.signedInSite) ||
      intent.targets.some(({ type }) => type === PHONE_APP_TARGET)) &&
    facts.includes(POLICY_FACT_CODES.runSourceUserMessage)
  );
}

export function allowanceNotOffered(intent: GovernedActionIntent): string | null {
  if (intent.estimatedCostMicros > 0 || intent.actionKind === "PURCHASE_OR_FUNDS")
    return "ALLOWANCE_SPENDING_ONCE_ONLY";
  if (intent.credentialOrAccessChange) return "ALLOWANCE_CREDENTIAL_ONCE_ONLY";
  if (factCodes(intent).includes(POLICY_FACT_CODES.ownerPresenceRequired))
    return "ALLOWANCE_OWNER_PRESENCE_ONCE_ONLY";
  if (intent.targets.some(({ type }) => type === APPROVAL_HAND_OVER_TARGET))
    return "ALLOWANCE_HAND_OVER_ONCE_ONLY";
  if (!intent.id?.startsWith(APPROVAL_ALLOWANCE_INTENT_PREFIX))
    return "ALLOWANCE_ACTION_ASKS_EVERY_TIME";
  return null;
}

function validDays(days: unknown): days is number {
  return (
    typeof days === "number" &&
    Number.isSafeInteger(days) &&
    days >= APPROVAL_ALLOWANCE_DAYS_MINIMUM &&
    days <= APPROVAL_ALLOWANCE_DAYS_MAXIMUM
  );
}

export class OwnerAllowances {
  readonly #configuration: Pick<ProductConfiguration, "ownerId" | "agentId">;
  readonly #state: Pick<SqliteProductStateRepository, "readScopedState" | "commitStateAndEvents">;
  readonly #store: Pick<AuthorizationStorePort, "getApproval">;
  readonly #authority: () => AuthorityFence;
  readonly #clock: ClockPort;
  readonly #threadTitle: (threadId: string) => Promise<string | null>;

  constructor(options: {
    readonly configuration: Pick<ProductConfiguration, "ownerId" | "agentId">;
    readonly state: Pick<SqliteProductStateRepository, "readScopedState" | "commitStateAndEvents">;
    readonly store: Pick<AuthorizationStorePort, "getApproval">;
    readonly authority: () => AuthorityFence;
    readonly clock: ClockPort;
    readonly threadTitle?: (threadId: string) => Promise<string | null>;
  }) {
    this.#configuration = options.configuration;
    this.#state = options.state;
    this.#store = options.store;
    this.#authority = options.authority;
    this.#clock = options.clock;
    this.#threadTitle = options.threadTitle ?? (async () => null);
  }

  #read(key: string) {
    const { ownerId, agentId } = this.#configuration;
    return this.#state.readScopedState(ownerId, agentId, key);
  }

  async #commit(
    key: string,
    expectedRevision: number | null,
    value: JsonObject,
    commandType: string,
  ): Promise<void> {
    const { ownerId, agentId } = this.#configuration;
    await this.#state.commitStateAndEvents({
      command: {
        ownerId,
        agentId,
        commandType,
        idempotencyKey:
          `${key}:${expectedRevision ?? 0}:${digest(value).slice(0, 16)}` as IdempotentAgentCommand["idempotencyKey"],
        commandFingerprint: digest([expectedRevision, value]),
        authority: this.#authority(),
      },
      state: { key, expectedRevision, value },
      events: [],
      resultRef: key,
      committedAt: this.#clock.now(),
    });
  }

  async #retry(write: () => Promise<void>): Promise<void> {
    for (let attempt = 0; ; attempt += 1) {
      try {
        await write();
        return;
      } catch (error) {
        if (!isConflict(error) || attempt >= WRITE_ATTEMPTS - 1) throw error;
      }
    }
  }

  async #index(change: (keys: readonly string[]) => readonly string[]): Promise<void> {
    await this.#retry(async () => {
      const record = await this.#read(INDEX_KEY);
      const current = Array.isArray(record?.value["keys"])
        ? (record.value["keys"] as unknown[]).filter(
            (key): key is string => typeof key === "string",
          )
        : [];
      const next = [...new Set(change(current))].sort();
      if (next.length === current.length && next.every((key, index) => key === current[index]))
        return;
      await this.#commit(
        INDEX_KEY,
        record?.revision ?? null,
        { keys: next },
        "authorization.owner_allowance.index",
      );
    });
  }

  async set(input: {
    readonly approvalRequestId: string;
    readonly allowFor: OwnerAllowanceScope;
    readonly days: number | null;
  }): Promise<string> {
    const { ownerId, agentId } = this.#configuration;
    const approval = (await this.#store.getApproval(input.approvalRequestId)) as
      | GovernedApprovalRequest
      | undefined;
    if (
      !approval ||
      approval.ownerId !== ownerId ||
      approval.agentId !== agentId ||
      !("contractVersion" in approval.intentSnapshot)
    )
      throw new ApplicationPortError(PORT_ERROR_CODES.NOT_FOUND, "ALLOWANCE_APPROVAL_NOT_FOUND");
    if (approval.status !== "approved" || approval.policyAuthorization)
      throw new ApplicationPortError(
        PORT_ERROR_CODES.INVALID_OPERATION,
        "ALLOWANCE_APPROVAL_NOT_OWNER_APPROVED",
      );
    const intent = approval.intentSnapshot;
    const refused = allowanceNotOffered(intent);
    if (refused) throw new ApplicationPortError(PORT_ERROR_CODES.INVALID_OPERATION, refused);
    const days = input.allowFor === "days" ? (input.days ?? (await this.days())) : null;
    if (days !== null && !validDays(days))
      throw new ApplicationPortError(PORT_ERROR_CODES.INVALID_OPERATION, "ALLOWANCE_DAYS_INVALID");
    if (input.allowFor !== "days" && input.days !== null)
      throw new ApplicationPortError(PORT_ERROR_CODES.INVALID_OPERATION, "ALLOWANCE_DAYS_INVALID");
    const threadId = input.allowFor === "this_task" ? intent.threadId : null;
    if (input.allowFor === "this_task" && !threadId)
      throw new ApplicationPortError(
        PORT_ERROR_CODES.INVALID_OPERATION,
        "ALLOWANCE_TASK_UNAVAILABLE",
      );
    const calls = allowedCalls(
      intent,
      approval.display?.macChrome?.standingTitle ?? approval.display?.displayTitle ?? null,
    );
    const ids: string[] = [];
    for (const call of calls)
      ids.push(await this.#allow(approval, intent, call, input.allowFor, threadId, days));
    return ids[0] as string;
  }

  async #allow(
    approval: GovernedApprovalRequest,
    intent: GovernedActionIntent,
    call: AllowedCall,
    allowFor: OwnerAllowanceScope,
    threadId: string | null,
    days: number | null,
  ): Promise<string> {
    const now = this.#clock.now();
    const { scopeKey } = call;
    const id = allowanceId(scopeKey, threadId);
    const key = `${KEY_PREFIX}${id}`;
    const value: AllowanceValue = {
      enabled: true,
      allowFor,
      scopeKey,
      title: (call.title ?? intent.operation).slice(0, TITLE_LIMIT),
      operation: intent.operation,
      recipients: [...intent.recipients].sort(),
      threadId,
      expiresAt: days === null ? null : new Date(Date.parse(now) + days * DAY_MS).toISOString(),
      createdAt: now,
      approvalRequestId: approval.id,
    };
    await this.#index((keys) => [...keys, key]);
    await this.#retry(async () => {
      const record = await this.#read(key);
      if (
        record?.value["enabled"] === true &&
        record.value["approvalRequestId"] === approval.id &&
        record.value["allowFor"] === allowFor
      )
        return;
      await this.#commit(
        key,
        record?.revision ?? null,
        { ...value, recipients: [...value.recipients] },
        "authorization.owner_allowance.set",
      );
    });
    return id;
  }

  async days(): Promise<number> {
    const days = (await this.#read(SETTINGS_KEY))?.value["days"];
    return validDays(days) ? days : APPROVAL_ALLOWANCE_DAYS_DEFAULT;
  }

  async setDays(days: number): Promise<void> {
    if (!validDays(days))
      throw new ApplicationPortError(PORT_ERROR_CODES.INVALID_OPERATION, "ALLOWANCE_DAYS_INVALID");
    await this.#retry(async () => {
      const record = await this.#read(SETTINGS_KEY);
      if (record?.value["days"] === days) return;
      await this.#commit(
        SETTINGS_KEY,
        record?.revision ?? null,
        { ...record?.value, days },
        "authorization.owner_allowance.days",
      );
    });
  }

  handles(command: GatewayV2Command): command is AllowanceCommand {
    return (
      command.type === "approval.allowance.set" ||
      command.type === "approval.allowance.days.set" ||
      command.type === "approval.allowance.revoke"
    );
  }

  async execute(
    command: AllowanceCommand,
  ): Promise<{ readonly resultRef: string; readonly replayed: false }> {
    if (command.type === "approval.allowance.days.set") {
      await this.setDays(command.payload.days);
      return { resultRef: SETTINGS_KEY, replayed: false };
    }
    if (command.type === "approval.allowance.revoke") {
      await this.revoke(command.payload.allowanceId);
      return { resultRef: command.payload.allowanceId, replayed: false };
    }
    return { resultRef: await this.set(command.payload), replayed: false };
  }

  async revoke(id: string): Promise<void> {
    if (!id.startsWith(ID_PREFIX))
      throw new ApplicationPortError(PORT_ERROR_CODES.NOT_FOUND, "ALLOWANCE_NOT_FOUND");
    const key = `${KEY_PREFIX}${id}`;
    await this.#retry(async () => {
      const record = await this.#read(key);
      if (!record)
        throw new ApplicationPortError(PORT_ERROR_CODES.NOT_FOUND, "ALLOWANCE_NOT_FOUND");
      if (record.value["enabled"] !== true) return;
      await this.#commit(
        key,
        record.revision,
        { ...record.value, enabled: false, revokedAt: this.#clock.now() },
        "authorization.owner_allowance.revoke",
      );
    });
    await this.#index((keys) => keys.filter((existing) => existing !== key));
  }

  async #listedKeys(): Promise<readonly string[]> {
    const index = await this.#read(INDEX_KEY);
    return Array.isArray(index?.value["keys"])
      ? (index.value["keys"] as unknown[]).filter((key): key is string => typeof key === "string")
      : [];
  }

  async #taskTitle(threadId: string): Promise<string | null> {
    const title = await this.#threadTitle(threadId).catch(() => null);
    if (!title) return null;
    const printable = [...title]
      .map((character) => {
        const code = character.charCodeAt(0);
        return code < 0x20 || code === 0x7f ? " " : character;
      })
      .join("");
    return printable.trim().slice(0, TITLE_LIMIT).trim() || null;
  }

  async #grantedFor(value: Partial<AllowanceValue>): Promise<{
    readonly ability: DeviceAbilityRef | null;
    readonly stands: boolean;
  }> {
    const approval = value.approvalRequestId
      ? await this.#store.getApproval(value.approvalRequestId)
      : undefined;
    if (!approval || !("contractVersion" in approval.intentSnapshot))
      return { ability: null, stands: true };
    const intent = approval.intentSnapshot as GovernedActionIntent;
    const ability = deviceAbilityOf(intent);
    return { ability, stands: ability === null || value.scopeKey === actionScope(intent) };
  }

  async #forAbility(ability: DeviceAbilityRef) {
    const found: {
      readonly id: string;
      readonly value: Partial<AllowanceValue>;
      readonly stands: boolean;
    }[] = [];
    for (const key of await this.#listedKeys()) {
      const value = (await this.#read(key))?.value as Partial<AllowanceValue> | undefined;
      if (value?.enabled !== true) continue;
      const granted = await this.#grantedFor(value);
      if (
        granted.ability?.deviceId === ability.deviceId &&
        granted.ability.action === ability.action
      )
        found.push({ id: key.slice(KEY_PREFIX.length), value, stands: granted.stands });
    }
    return found;
  }

  async activeForAbility(ability: DeviceAbilityRef): Promise<DeviceAbilityStanding | null> {
    const now = this.#clock.now();
    const ends = (await this.#forAbility(ability))
      .filter(({ value, stands }) => stands && value.allowFor !== "this_task")
      .map(({ value }) => value.expiresAt ?? null)
      .filter((expiresAt) => expiresAt === null || expiresAt > now);
    if (ends.length === 0) return null;
    return { until: ends.includes(null) ? null : (ends.sort().at(-1) ?? null) };
  }

  async withdrawForAbility(ability: DeviceAbilityRef): Promise<void> {
    for (const { id } of await this.#forAbility(ability)) await this.revoke(id);
  }

  async list(): Promise<readonly OwnerAllowanceView[]> {
    const keys = await this.#listedKeys();
    const now = this.#clock.now();
    const views: OwnerAllowanceView[] = [];
    for (const key of keys) {
      const record = await this.#read(key);
      const value = record?.value as Partial<AllowanceValue> | undefined;
      if (!value || value.enabled !== true) continue;
      if (typeof value.expiresAt === "string" && value.expiresAt <= now) continue;
      if (!(await this.#grantedFor(value)).stands) continue;
      const threadId = typeof value.threadId === "string" ? value.threadId : null;
      views.push({
        allowanceId: key.slice(KEY_PREFIX.length),
        allowFor: value.allowFor as OwnerAllowanceScope,
        title: String(value.title ?? ""),
        operation: String(value.operation ?? ""),
        recipients: Array.isArray(value.recipients) ? [...value.recipients] : [],
        threadId,
        threadTitle: threadId ? await this.#taskTitle(threadId) : null,
        expiresAt: typeof value.expiresAt === "string" ? value.expiresAt : null,
        createdAt: String(value.createdAt ?? ""),
      });
    }
    return views.sort(
      (left, right) =>
        right.createdAt.localeCompare(left.createdAt) ||
        left.allowanceId.localeCompare(right.allowanceId),
    );
  }

  async match(
    intent: GovernedActionIntent,
  ): Promise<{ readonly key: string; readonly revision: number } | undefined> {
    if (allowanceNotOffered(intent)) return undefined;
    const [call, ...others] = allowedCalls(intent, null);
    if (!call || others.length > 0) return undefined;
    const { scopeKey } = call;
    const external = factCodes(intent).includes(POLICY_FACT_CODES.contextExternalContent);
    const now = this.#clock.now();
    const onlyForGood = external && ownerUsesOwnThings(intent);
    const threads = [
      ...(intent.threadId ? [intent.threadId] : []),
      ...(external && !onlyForGood ? [] : [null]),
    ];
    const listed = new Set(await this.#listedKeys());
    for (const threadId of threads) {
      const key = `${KEY_PREFIX}${allowanceId(scopeKey, threadId)}`;
      if (!listed.has(key)) continue;
      const record = await this.#read(key);
      const value = record?.value as Partial<AllowanceValue> | undefined;
      if (!record || !value || value.enabled !== true || value.scopeKey !== scopeKey) continue;
      if ((value.allowFor === "this_task") !== (threadId !== null)) continue;
      if (onlyForGood && threadId === null && value.allowFor !== "always") continue;
      if (typeof value.expiresAt === "string" && value.expiresAt <= now) continue;
      return { key, revision: record.revision };
    }
    return undefined;
  }
}
