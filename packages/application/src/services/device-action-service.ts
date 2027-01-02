import { createIdempotencyKey, createRunId } from "@himawari-agent/domain";
import {
  renderPrompt,
  TOOL_RESULT_DEVICE_ACTION_ACCESS_UNKNOWN,
  TOOL_RESULT_DEVICE_ACTION_REASON_ACCESS_DENIED,
  TOOL_RESULT_DEVICE_ACTION_REASON_ACCESS_UNASKED,
  TOOL_RESULT_DEVICE_ACTION_REASON_APPROVAL_NOT_CONNECTED,
  TOOL_RESULT_DEVICE_ACTION_REASON_CALLED_OFF,
  TOOL_RESULT_DEVICE_ACTION_REASON_DENIED,
  TOOL_RESULT_DEVICE_ACTION_REASON_DEVICE_LOST_RECORD,
  TOOL_RESULT_DEVICE_ACTION_REASON_DEVICE_POLICY,
  TOOL_RESULT_DEVICE_ACTION_REASON_DEVICE_REVOKED,
  TOOL_RESULT_DEVICE_ACTION_REASON_DEVICE_UNSUPPORTED,
  TOOL_RESULT_DEVICE_ACTION_REASON_NOT_DELIVERED,
  TOOL_RESULT_DEVICE_ACTION_REASON_OWNER_DENIED,
  TOOL_RESULT_DEVICE_ACTION_REASON_PRESENCE_UNPROVEN,
  TOOL_RESULT_DEVICE_ACTION_REASON_REPORT_MISSING,
  TOOL_RESULT_DEVICE_ACTION_REASON_TARGET_UNKNOWN,
} from "@himawari-agent/prompt-catalog";
import { dateTimeFormat } from "../date-time-format.js";
import type { ActionUndoPlan } from "../ports/action-ledger.js";
import {
  type ActionKind,
  type ActionRiskLevel,
  APPROVAL_HAND_OVER_UNTIL,
  type DisclosureMode,
  type GovernedActionIntent,
} from "../ports/authorization.js";
import type { DataClassification } from "../ports/common.js";
import type { DecisionLedgerPort } from "../ports/decision-ledger.js";
import {
  DEVICE_ACCESS_ID_PATTERN,
  DEVICE_ACTION_ID_PATTERN,
  DEVICE_ACTION_REPORT_OUTCOMES,
  type DeviceAbilityChoice,
  type DeviceAbilityChoiceRecord,
  type DeviceAbilityStandingPort,
  type DeviceAccessNeed,
  type DeviceAccessWaiting,
  type DeviceActionAccessPort,
  type DeviceActionAuthorization,
  type DeviceActionAuthorizationPort,
  type DeviceActionDeliveryMode,
  type DeviceActionDeliveryPort,
  type DeviceActionFirstUseAsk,
  type DeviceActionIntent,
  type DeviceActionLateReadPort,
  type DeviceActionOpenRequestPort,
  type DeviceActionReasonCode,
  type DeviceActionRecord,
  type DeviceActionRecordState,
  type DeviceActionReportOutcome,
  type DeviceActionRunPort,
  type DeviceActionStorePort,
  type DeviceActionWaitingFor,
} from "../ports/device-actions.js";
import type { OwnerTimeZoneReader } from "../ports/owner-time-zones.js";
import {
  DEVICE_ACCESS_STATES,
  type DeviceAccessState,
  type PairedDevice,
  type PairedDeviceScope,
} from "../ports/paired-devices.js";
import type { DeviceMirrorItem, DeviceMirrorKind, PerceptionSense } from "../ports/perception.js";
import { computeActionRisk } from "./action-policy-service.js";
import {
  deviceAbilityDefault,
  deviceAbilityId,
  deviceAbilityKey,
  deviceAbilityOptions,
} from "./device-abilities.js";
import {
  answersWithoutDevice,
  DEVICE_ACTION_LOCALES,
  type DeviceActionArguments,
  type DeviceActionContext,
  type DeviceActionDetail,
  type DeviceActionReadBack,
  type DeviceActionRegistration,
  type DeviceActionRegistry,
  type DeviceActionTarget,
  type DeviceActionTargetData,
  type DeviceActionUndoPlan,
  describeDeviceActionParameters,
  deviceActionFingerprint,
  deviceActionLabel,
  validateDeviceActionArguments,
} from "./device-action-registry.js";

export const DEVICE_ACTION_RESULT_MAXIMUM_BYTES = 64 * 1024;
export const DEVICE_ACTION_LISTED_TARGET_DAYS = 7;
export const DEVICE_ACTION_LISTED_TARGET_READS = 500;
export const DEVICE_ACTION_REASON_MAXIMUM_CHARACTERS = 500;

const MODEL_REASONS: Readonly<Record<DeviceActionReasonCode, string | null>> = Object.freeze({
  approval_not_connected: TOOL_RESULT_DEVICE_ACTION_REASON_APPROVAL_NOT_CONNECTED.text,
  authorization_denied: TOOL_RESULT_DEVICE_ACTION_REASON_DENIED.text,
  owner_denied: TOOL_RESULT_DEVICE_ACTION_REASON_OWNER_DENIED.text,
  owner_presence_unproven: TOOL_RESULT_DEVICE_ACTION_REASON_PRESENCE_UNPROVEN.text,
  device_policy: TOOL_RESULT_DEVICE_ACTION_REASON_DEVICE_POLICY.text,
  device_revoked: TOOL_RESULT_DEVICE_ACTION_REASON_DEVICE_REVOKED.text,
  device_unsupported: TOOL_RESULT_DEVICE_ACTION_REASON_DEVICE_UNSUPPORTED.text,
  device_reported: null,
  report_missing: TOOL_RESULT_DEVICE_ACTION_REASON_REPORT_MISSING.text,
  device_lost_record: TOOL_RESULT_DEVICE_ACTION_REASON_DEVICE_LOST_RECORD.text,
  not_delivered_in_time: TOOL_RESULT_DEVICE_ACTION_REASON_NOT_DELIVERED.text,
});

export const DEVICE_ACTION_TARGET_UNKNOWN_NOTE =
  TOOL_RESULT_DEVICE_ACTION_REASON_TARGET_UNKNOWN.text;

export interface DeviceActionSettings {
  readonly expirySeconds: number;
  readonly presenceExpirySeconds: number;
  readonly waitMilliseconds: number;
  readonly reconnectMilliseconds: number;
  readonly recentMilliseconds: number;
  readonly claimBatch: number;
}

export interface DeviceActionContentPort {
  save(input: {
    readonly ref: string;
    readonly value: Readonly<Record<string, unknown>>;
    readonly dataClassification: DataClassification;
  }): Promise<void>;
  read(ref: string): Promise<Readonly<Record<string, unknown>> | undefined>;
  discard(ref: string): Promise<void>;
}

export interface DeviceActionServiceOptions {
  readonly scope: PairedDeviceScope;
  readonly registry: DeviceActionRegistry;
  readonly store: DeviceActionStorePort;
  readonly devices: (scope: PairedDeviceScope) => Promise<readonly PairedDevice[]>;
  readonly mirror: (
    input: PairedDeviceScope & {
      readonly kind: DeviceMirrorKind;
      readonly includeDeleted: boolean;
    },
  ) => Promise<readonly DeviceMirrorItem[]>;
  readonly authorization: DeviceActionAuthorizationPort;
  readonly delivery: DeviceActionDeliveryPort;
  readonly standing?: DeviceAbilityStandingPort;
  readonly openRequests?: DeviceActionOpenRequestPort;
  readonly lateReads?: DeviceActionLateReadPort;
  readonly access?: DeviceActionAccessPort;
  readonly run?: DeviceActionRunPort;
  readonly ledger: Pick<DecisionLedgerPort, "append">;
  readonly content: DeviceActionContentPort;
  readonly settings: () => DeviceActionSettings;
  readonly timeZone: OwnerTimeZoneReader;
  readonly now: () => string;
  readonly newId: () => string;
  readonly onReadFailed?: (failure: DeviceActionReadFailure) => void;
}

export interface DeviceAbilityView {
  readonly abilityId: string;
  readonly deviceId: string;
  readonly deviceName: string;
  readonly action: string;
  readonly title: DeviceActionDetail;
  readonly choice: DeviceAbilityChoice;
  readonly choices: readonly DeviceAbilityChoice[];
  readonly until: string | null;
}

export interface DeviceActionReadFailure {
  readonly event: "device_action.read_failed";
  readonly action: string;
  readonly deviceId: string;
  readonly outcome: Exclude<DeviceActionReportOutcome, "succeeded">;
}

export interface DeviceActionDescription {
  readonly name: string;
  readonly reads: boolean;
  readonly confirm: boolean;
  readonly parameters: Readonly<Record<string, unknown>>;
  readonly usage?: string;
  readonly readsSense?: PerceptionSense;
  readonly answersWithoutDevice?: boolean;
  readonly bringsFiles?: true;
  readonly sendsFile?: string;
  readonly outsideContent?: true;
}

export type DeviceActionRequestOutcome =
  | { readonly kind: "invalid"; readonly note: string | null }
  | {
      readonly kind: "recorded";
      readonly actionId: string;
      readonly state: DeviceActionRecordState;
      readonly reason: string | null;
      readonly evidence: Readonly<Record<string, unknown>> | null;
      readonly detail: DeviceActionDetail;
      readonly access: DeviceAccessNeed | null;
      readonly approvalId: string | null;
    };

export interface DeviceActionDelivery {
  readonly id: string;
  readonly mode: DeviceActionDeliveryMode;
  readonly action: string;
  readonly schemaVersion: number;
  readonly arguments: DeviceActionArguments;
  readonly ownerPresence: boolean;
  readonly readBack: DeviceActionReadBack;
  readonly snapshotBefore: boolean;
  readonly reversible: boolean;
  readonly risk: ActionRiskLevel;
  readonly expiresAt: string;
  readonly detail: DeviceActionDetail;
  readonly confirmLabel: DeviceActionDetail;
  readonly declineLabel: DeviceActionDetail;
  readonly resultMaximumBytes: number;
}

export interface DeviceActionUnderWay {
  readonly record: DeviceActionRecord;
  readonly arguments: DeviceActionArguments;
}

export type DeviceActionUndoState = "none" | "available" | "pending" | "done" | "failed";

export type DeviceActionUndoOutcome =
  | { readonly kind: "not_found" | "not_undoable" }
  | DeviceActionRequestOutcome;

export interface DeviceActionView {
  readonly id: string;
  readonly deviceId: string;
  readonly action: string;
  readonly runId: string;
  readonly threadId: string | null;
  readonly state: DeviceActionRecordState;
  readonly detail: DeviceActionDetail;
  readonly confirmLabel: DeviceActionDetail;
  readonly declineLabel: DeviceActionDetail;
  readonly risk: ActionRiskLevel;
  readonly ownerPresence: boolean;
  readonly reversible: boolean;
  readonly undo: DeviceActionUndoState;
  readonly reasonCode: DeviceActionReasonCode | null;
  readonly reason: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export type DeviceActionReportReply =
  | { readonly kind: "recorded" | "replayed"; readonly state: DeviceActionRecordState }
  | { readonly kind: "invalid" | "not_found" | "not_delivered" | "verify_only" };

const UNDO_CALL_PREFIX = "undo:";

const startedByUndo = ({ toolCallId }: DeviceActionRecord) =>
  toolCallId.startsWith(UNDO_CALL_PREFIX);

const undoToolCallId = (actionId: string, ownerPresent: boolean, attempt: number) =>
  `${UNDO_CALL_PREFIX}${actionId}${ownerPresent ? ":owner" : ""}${attempt === 0 ? "" : `:${attempt}`}`;

const UNDO_NOT_DONE: ReadonlySet<DeviceActionRecordState> = new Set([
  "failed",
  "rejected",
  "expired",
]);

const EMPTY_DETAIL: DeviceActionDetail = Object.freeze(
  Object.fromEntries(DEVICE_ACTION_LOCALES.map((locale) => [locale, ""])),
) as DeviceActionDetail;

function plainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const ABILITY_ACCESS_PREFIX = "ability:";

const turnedOnAbility = (accessId: string): string | undefined =>
  accessId.startsWith(ABILITY_ACCESS_PREFIX)
    ? accessId.slice(ABILITY_ACCESS_PREFIX.length)
    : undefined;

const askToTurnOn = (name: DeviceActionDetail): DeviceActionDetail => ({
  "zh-CN": `打开“${name["zh-CN"]}”`,
  en: `Turn on “${name.en}”`,
  ja: `「${name.ja}」をオンにする`,
});

const RECONCILE_BATCH = 100;
const ACCESS_BATCH = 500;
const ACCESS_NAME_MAXIMUM_CHARACTERS = 60;
const ACCESS_ASK_MAXIMUM_CHARACTERS = 120;
const ACCESS_REPORT_MAXIMUM = 100;

function inEveryLocale(
  value: unknown,
  maximum: number,
): Readonly<Record<string, string>> | undefined {
  if (
    !plainObject(value) ||
    Object.keys(value).length !== DEVICE_ACTION_LOCALES.length ||
    DEVICE_ACTION_LOCALES.some((locale) => {
      const words = value[locale];
      return typeof words !== "string" || words.trim() === "" || [...words].length > maximum;
    })
  )
    return undefined;
  return value as Record<string, string>;
}

function accessNeed(
  value: unknown,
  known: (id: string) => boolean = (id) => DEVICE_ACCESS_ID_PATTERN.test(id),
): DeviceAccessNeed | undefined {
  if (!plainObject(value) || Object.keys(value).some((key) => !["id", "name", "ask"].includes(key)))
    return undefined;
  const { id } = value;
  const name = inEveryLocale(value["name"], ACCESS_NAME_MAXIMUM_CHARACTERS);
  const ask = inEveryLocale(value["ask"], ACCESS_ASK_MAXIMUM_CHARACTERS);
  return typeof id === "string" && known(id) && name && ask ? { id, name, ask } : undefined;
}

function accessStates(value: unknown): readonly DeviceAccessState[] | undefined {
  if (!Array.isArray(value) || value.length > ACCESS_REPORT_MAXIMUM) return undefined;
  const states: DeviceAccessState[] = [];
  for (const entry of value as unknown[]) {
    if (
      !plainObject(entry) ||
      Object.keys(entry).some((key) => !["id", "name", "state"].includes(key))
    )
      return undefined;
    const { id, state } = entry;
    const name = inEveryLocale(entry["name"], ACCESS_NAME_MAXIMUM_CHARACTERS);
    if (
      typeof id !== "string" ||
      !DEVICE_ACCESS_ID_PATTERN.test(id) ||
      states.some((known) => known.id === id) ||
      !name ||
      !(DEVICE_ACCESS_STATES as readonly unknown[]).includes(state)
    )
      return undefined;
    states.push({ id, name, state: state as DeviceAccessState["state"] });
  }
  return states;
}

const modelName = (need: DeviceAccessNeed) => need.name["zh-CN"] ?? need.id;

function minutesIn(
  { takesMinutes }: DeviceActionRegistration,
  args: DeviceActionArguments,
): number | null {
  const minutes = takesMinutes === undefined ? undefined : args[takesMinutes];
  return typeof minutes === "number" ? minutes : null;
}

function firstUseIn(
  { asksFirst }: DeviceActionRegistration,
  args: DeviceActionArguments,
  minutes: number | null,
): DeviceActionFirstUseAsk | null {
  if (!asksFirst) return null;
  const name = String(args[asksFirst.named]).trim();
  return {
    type: asksFirst.type,
    ref: name.normalize("NFKC").toLowerCase(),
    name,
    minutes,
    permission: asksFirst.permission(name),
  };
}

const inHand = ({ state, accessId }: DeviceActionRecord) =>
  state === "queued" || state === "delivered" || (state === "waiting_owner" && accessId === null);

export class ReadOnlyDeviceActionAuthorization implements DeviceActionAuthorizationPort {
  async authorize(intent: DeviceActionIntent): Promise<DeviceActionAuthorization> {
    if (
      intent.actionKind === "READ" &&
      intent.risk === "LOW" &&
      intent.firstUse === null &&
      !intent.ownerPresence &&
      intent.ownerChoice?.choice !== "ask"
    )
      return { decision: "allow", ownerPresent: false };
    return { decision: "deny", reasonCode: "approval_not_connected" };
  }
}

export class DeviceActionService {
  readonly #options: DeviceActionServiceOptions;
  readonly #awaited = new Map<string, number>();

  constructor(options: DeviceActionServiceOptions) {
    this.#options = options;
  }

  descriptions(): readonly DeviceActionDescription[] {
    const { registry } = this.#options;
    return registry.names().flatMap((name) => {
      const registration = registry.get(name) as DeviceActionRegistration;
      if (registration.undoOnly) return [];
      const reads = registration.actionKind === "READ" && registration.escalation === null;
      return Object.freeze({
        name,
        reads,
        confirm: !reads,
        parameters: describeDeviceActionParameters(registration.parameters),
        ...(registration.usage === undefined ? {} : { usage: registration.usage }),
        ...(registration.readsSense === undefined ? {} : { readsSense: registration.readsSense }),
        ...(registration.answersWithoutDevice === undefined ? {} : { answersWithoutDevice: true }),
        ...(registration.bringsFiles ? { bringsFiles: true } : {}),
        ...(registration.sendsFile === undefined ? {} : { sendsFile: registration.sendsFile }),
        ...(registration.resultOrigin === "external" ? { outsideContent: true } : {}),
      });
    });
  }

  async turnedOff(device: PairedDevice): Promise<readonly string[]> {
    if (!this.#options.access || device.access === null) return [];
    const offered = await this.offered(device);
    return this.#options.registry
      .supportedBy(device.kind, device.supportedActions)
      .filter((name) => !this.#options.registry.get(name)?.undoOnly && !offered.includes(name));
  }

  async offered(device: PairedDevice): Promise<readonly string[]> {
    const choices = await this.#choices(device.id);
    return this.#options.registry
      .supportedBy(device.kind, device.supportedActions)
      .filter((name) => {
        const registration = this.#options.registry.get(name);
        return (
          !registration?.undoOnly &&
          choices.get(registration?.followsAbility ?? name)?.choice !== "never"
        );
      });
  }

  #localTime = (milliseconds: number): string => {
    const parts = Object.fromEntries(
      dateTimeFormat("en-CA", {
        timeZone: this.#options.timeZone.current(),
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
      })
        .formatToParts(new Date(milliseconds))
        .map(({ type, value }) => [type, value]),
    );
    return `${parts["year"]}-${parts["month"]}-${parts["day"]} ${parts["hour"]}:${parts["minute"]}`;
  };

  async #context(
    registration: DeviceActionRegistration,
    args: DeviceActionArguments,
    deviceId: string,
  ): Promise<DeviceActionContext | undefined> {
    const rule = registration.target;
    const id = rule === null ? undefined : args[rule.idKey];
    if (rule === null || id === undefined) return { target: null, localTime: this.#localTime };
    const mirrored =
      rule.mirrorKind === null
        ? []
        : await this.#options.mirror({
            ...this.#options.scope,
            kind: rule.mirrorKind,
            includeDeleted: false,
          });
    const item = mirrored.find((entry) => entry.deviceId === deviceId && entry.externalId === id);
    if (item && item.data !== null) return { target: item.data, localTime: this.#localTime };
    const listed = rule.listedBy ? await this.#listed(rule, id, deviceId) : null;
    return listed ? { target: listed, localTime: this.#localTime } : undefined;
  }

  async #listed(
    rule: DeviceActionTarget,
    id: unknown,
    deviceId: string,
  ): Promise<DeviceActionTargetData | null> {
    const lister = rule.listedBy;
    if (!lister || typeof id !== "string") return null;
    const since = new Date(
      Date.parse(this.#options.now()) - DEVICE_ACTION_LISTED_TARGET_DAYS * 86_400_000,
    ).toISOString();
    const reads = (
      await this.#options.store.list({
        ...this.#options.scope,
        deviceId,
        states: ["succeeded"],
        limit: DEVICE_ACTION_LISTED_TARGET_READS,
        finishedSince: since,
      })
    )
      .filter((record) => record.action === lister.action && record.resultRef !== null)
      .sort((a, b) => (b.finishedAt ?? "").localeCompare(a.finishedAt ?? ""));
    for (const record of reads) {
      const stored = await this.#options.content.read(record.resultRef as string);
      const evidence = plainObject(stored?.["evidence"]) ? stored["evidence"] : null;
      const done = plainObject(evidence?.["done"]) ? evidence["done"] : null;
      const items = Array.isArray(done?.[lister.list]) ? (done[lister.list] as unknown[]) : [];
      const found = items.find(
        (entry): entry is Record<string, unknown> => plainObject(entry) && entry[rule.idKey] === id,
      );
      if (found)
        return Object.freeze(
          Object.fromEntries(
            Object.entries(found).filter(
              (pair): pair is [string, string | number | boolean] =>
                pair[0] !== rule.idKey && ["string", "number", "boolean"].includes(typeof pair[1]),
            ),
          ),
        );
    }
    return null;
  }

  async #detail(record: DeviceActionRecord): Promise<{
    readonly detail: DeviceActionDetail;
    readonly arguments: DeviceActionArguments;
    readonly registration: DeviceActionRegistration | undefined;
  }> {
    const stored = await this.#options.content.read(record.argumentsRef);
    const args = plainObject(stored?.["arguments"]) ? stored["arguments"] : {};
    const detail = plainObject(stored?.["detail"])
      ? (stored["detail"] as DeviceActionDetail)
      : EMPTY_DETAIL;
    return { detail, arguments: args, registration: this.#options.registry.get(record.action) };
  }

  async #ledger(record: DeviceActionRecord): Promise<void> {
    await this.#options.ledger.append({
      id: `ledger:device-action:${record.id}:${record.state}${record.accessId === null ? "" : `:${record.revision}`}`,
      ...this.#options.scope,
      kind: "device_action",
      decidedAt: record.updatedAt,
      outcome: record.state,
      reasonCode: `device_action_${record.reasonCode ?? record.actionKind.toLowerCase()}`,
      subjectRef: record.id,
      inputs: { memoryIds: [], ruleIds: [] },
      reasonRef: null,
      contentRef: null,
      costMicros: 0,
      durationMs: 0,
    });
  }

  async reconcile(approvalId?: string): Promise<void> {
    const { authorization, store, scope } = this.#options;
    const resolve = authorization.resolve?.bind(authorization);
    if (!resolve) return;
    const waiting = await store.list({
      ...scope,
      deviceId: null,
      states: ["waiting_owner"],
      limit: RECONCILE_BATCH,
      ...(approvalId === undefined ? {} : { approvalId }),
    });
    for (const record of waiting) {
      if (record.approvalId === null) continue;
      const outcome = await resolve(record.approvalId);
      if (outcome.decision === "pending") continue;
      await this.#apply({
        actionId: record.id,
        approved: outcome.decision === "allow",
        ownerPresent: outcome.decision === "allow" && outcome.ownerPresent,
      });
    }
  }

  async noLongerNeeded(approvalId: string): Promise<void> {
    const { store, scope } = this.#options;
    const waiting = await store.list({
      ...scope,
      deviceId: null,
      states: ["waiting_owner"],
      limit: RECONCILE_BATCH,
      approvalId,
    });
    for (const { id } of waiting) {
      const dropped = await store.decide({
        ...scope,
        id,
        approved: false,
        withdrawn: true,
        ownerPresent: false,
        now: this.#options.now(),
      });
      if (dropped?.state === "rejected") await this.#ledger(dropped);
    }
  }

  async settle(): Promise<void> {
    await this.reconcile();
    const settled = await this.#options.store.settleDue({
      ...this.#options.scope,
      now: this.#options.now(),
    });
    for (const record of [...settled.expired, ...settled.unknown]) {
      await this.#ledger(record);
      this.#options.delivery.settled(record.id);
      if (record.state === "expired") await this.#accessOver(record);
    }
  }

  async #outcome(record: DeviceActionRecord): Promise<DeviceActionRequestOutcome> {
    const { detail } = await this.#detail(record);
    const result =
      record.resultRef === null ? undefined : await this.#options.content.read(record.resultRef);
    const reported = typeof result?.["reason"] === "string" ? result["reason"] : null;
    const access = accessNeed(result?.["access"], () => true) ?? null;
    return {
      kind: "recorded",
      actionId: record.id,
      state: record.state,
      reason:
        record.reasonCode === null
          ? reported
          : record.reasonCode === "owner_denied" && access
            ? renderPrompt(TOOL_RESULT_DEVICE_ACTION_REASON_ACCESS_DENIED, {
                name: modelName(access),
              })
            : (MODEL_REASONS[record.reasonCode] ?? reported),
      evidence: plainObject(result?.["evidence"]) ? result["evidence"] : null,
      detail,
      access,
      approvalId: record.approvalId,
    };
  }

  async #accessOver(record: DeviceActionRecord): Promise<void> {
    if (record.accessId === null || startedByUndo(record) || this.#awaited.has(record.id)) return;
    const outcome = await this.#outcome(record);
    await this.#options.lateReads?.arrived({
      record,
      evidence: null,
      reason: outcome.kind === "recorded" ? outcome.reason : null,
    });
  }

  async #waitingForAccess(deviceId: string): Promise<readonly DeviceActionRecord[]> {
    const waiting = await this.#options.store.list({
      ...this.#options.scope,
      deviceId,
      states: ["waiting_owner"],
      limit: ACCESS_BATCH,
    });
    return waiting.filter(({ accessId }) => accessId !== null);
  }

  async #accessNoLongerWanted(records: readonly DeviceActionRecord[]): Promise<void> {
    for (const record of records) {
      if (record.accessId === null) continue;
      const others = await this.#waitingForAccess(record.deviceId);
      if (
        record.approvalId !== null &&
        !others.some(({ approvalId }) => approvalId === record.approvalId)
      )
        await this.#options.access?.withdraw(record.approvalId);
      await this.#accessOver(record);
    }
  }

  async leaving(deviceId: string): Promise<() => Promise<void>> {
    const { scope, store } = this.#options;
    const waiting = await this.#waitingForAccess(deviceId);
    return async () => {
      const left = await Promise.all(waiting.map(({ id }) => store.read({ ...scope, id })));
      await this.#accessNoLongerWanted(
        left.flatMap((record) => (record?.state === "rejected" ? [record] : [])),
      );
    };
  }

  async #holdForAccess(
    record: DeviceActionRecord,
    need: DeviceAccessNeed,
  ): Promise<DeviceActionRecord | "unasked" | undefined> {
    const { access, scope, store } = this.#options;
    const device = (await this.#activeDevices()).find(({ id }) => id === record.deviceId);
    if (!access || !device?.access) return undefined;
    if (!(await access.wanted(record.runId))) return "unasked";
    const asked = await this.#askForAccess(record, need, (await this.#detail(record)).detail);
    if (!asked) return undefined;
    const { approvalId } = asked;
    const resultRef = `device-action:${record.id}:access:${record.revision}`;
    await this.#options.content.save({
      ref: resultRef,
      value: { evidence: null, reason: null, access: need },
      dataClassification: record.dataClassification,
    });
    const held = await store.holdForAccess({
      ...scope,
      id: record.id,
      deviceId: record.deviceId,
      revision: record.revision,
      accessId: need.id,
      approvalId,
      resultRef,
      now: this.#options.now(),
      expiresAt: APPROVAL_HAND_OVER_UNTIL,
    });
    if (held) {
      await this.#ledger(held);
      this.#options.delivery.settled(held.id);
      return held;
    }
    await this.#options.content.discard(resultRef).catch(() => undefined);
    if (asked.fresh) await access.withdraw(approvalId);
    return undefined;
  }

  async #askForAccess(
    record: DeviceAccessWaiting,
    need: DeviceAccessNeed,
    use: DeviceActionDetail,
  ): Promise<{ readonly approvalId: string; readonly fresh: boolean } | undefined> {
    const same = (await this.#waitingForAccess(record.deviceId)).filter(
      ({ accessId }) => accessId === need.id,
    );
    const uses = new Map<string, DeviceActionDetail>();
    for (const waiting of same) {
      const { detail, registration } = await this.#detail(waiting);
      if (!registration?.asksAccess) uses.set(JSON.stringify(detail), detail);
    }
    if (!this.#options.registry.get(record.action)?.asksAccess) uses.set(JSON.stringify(use), use);
    const approvalId = await this.#options.access?.ask({
      record,
      need,
      settledOn: turnedOnAbility(need.id) === undefined ? "device" : "server",
      uses: [...uses.values()],
      approvalId: same[0]?.approvalId ?? null,
    });
    return approvalId ? { approvalId, fresh: same.length === 0 } : undefined;
  }

  #abilityNeed(ability: string): DeviceAccessNeed {
    const registration = this.#options.registry.get(ability) as DeviceActionRegistration;
    const name = registration.abilityTitle ?? registration.title;
    return { id: `${ABILITY_ACCESS_PREFIX}${ability}`, name, ask: askToTurnOn(name) };
  }

  #expiresAt(
    registration: DeviceActionRegistration,
    args: DeviceActionArguments,
    ownerPresence: boolean,
    now: string,
  ): string {
    const settings = this.#options.settings();
    return new Date(
      Date.parse(now) +
        (registration.waitsSeconds?.(args) ??
          (ownerPresence ? settings.presenceExpirySeconds : settings.expirySeconds)) *
          1000 +
        (minutesIn(registration, args) ?? 0) * 60_000,
    ).toISOString();
  }

  async request(input: {
    readonly runId: string;
    readonly toolCallId: string;
    readonly dataClassification: DataClassification;
    readonly device: PairedDevice;
    readonly action: string;
    readonly arguments: Readonly<Record<string, unknown>>;
    readonly ownerTapped?: boolean;
    readonly signal?: AbortSignal;
  }): Promise<DeviceActionRequestOutcome> {
    const { scope, store, registry } = this.#options;
    await this.settle();
    const replayed = await store.readInvocation({
      ...scope,
      runId: input.runId,
      toolCallId: input.toolCallId,
    });
    if (replayed) return this.#repeated(replayed, input);
    const registration = registry.get(input.action);
    if (!registration) return { kind: "invalid", note: null };
    const args = validateDeviceActionArguments(registration.parameters, input.arguments);
    if (!args) return { kind: "invalid", note: null };
    if (
      registration.asksAccess &&
      !input.device.access?.some(({ id }) => id === args[registration.asksAccess ?? ""])
    )
      return { kind: "invalid", note: TOOL_RESULT_DEVICE_ACTION_ACCESS_UNKNOWN.text };
    const context = await this.#context(registration, args, input.device.id);
    if (!context) return { kind: "invalid", note: DEVICE_ACTION_TARGET_UNKNOWN_NOTE };
    const now = this.#options.now();
    const actionKind = registry.kindOf(registration, args, context);
    const ownerPresence = registration.ownerPresence(args, context);
    const minutes = minutesIn(registration, args);
    const id = this.#options.newId();
    if (!DEVICE_ACTION_ID_PATTERN.test(id)) throw new Error("DEVICE_ACTION_ID_INVALID");
    const expiresAt = this.#expiresAt(registration, args, ownerPresence, now);
    const targetRef = registration.target === null ? undefined : args[registration.target.idKey];
    const target =
      registration.target === null || targetRef === undefined
        ? null
        : {
            type: registration.target.mirrorKind ?? registration.target.idKey,
            ref: String(targetRef),
          };
    const recipients = registration.recipients?.(args) ?? [];
    const disclosure = recipients.length > 0 ? "named_recipients" : "none";
    const risk = this.#risk({
      id,
      runId: input.runId,
      toolCallId: input.toolCallId,
      action: input.action,
      schemaVersion: registration.schemaVersion,
      actionKind,
      reversible: registration.reversible,
      target,
      deviceId: input.device.id,
      dataClassification: input.dataClassification,
      recipients,
      disclosure,
      now,
      expiresAt,
    });
    const detail = registration.detail(args, context);
    const chosen = (await this.#choices(input.device.id)).get(
      registration.followsAbility ?? input.action,
    );
    const supported = registry
      .supportedBy(input.device.kind, input.device.supportedActions)
      .includes(input.action);
    const intent: DeviceActionIntent = {
      ...scope,
      actionId: id,
      runId: input.runId,
      toolCallId: input.toolCallId,
      deviceId: input.device.id,
      deviceKind: input.device.kind,
      action: input.action,
      schemaVersion: registration.schemaVersion,
      arguments: args,
      actionKind,
      risk,
      target,
      disclosure,
      reversible: registration.reversible,
      undoable: registration.undo !== undefined,
      alwaysAsk: registration.asksEachTime?.(args) ?? false,
      firstUse: firstUseIn(registration, args, minutes),
      ownerPresence,
      ownerChoice:
        chosen === undefined || chosen.choice === "never" || input.ownerTapped
          ? null
          : {
              choice: chosen.choice,
              key: deviceAbilityKey(chosen),
              revision: chosen.revision,
            },
      title: registration.title,
      detail,
      dataClassification: input.dataClassification,
      requestedAt: now,
      expiresAt,
    };
    const turnedOff = chosen?.choice === "never";
    const decision: DeviceActionAuthorization = !supported
      ? { decision: "deny", reasonCode: "device_unsupported" }
      : turnedOff && !(await this.#mayOfferToTurnOn(input.device, input.runId))
        ? { decision: "deny", reasonCode: "device_policy" }
        : await this.#options.authorization.authorize(intent);
    const verdict: DeviceActionAuthorization =
      decision.decision === "allow" && ownerPresence && !decision.ownerPresent
        ? { decision: "deny", reasonCode: "owner_presence_unproven" }
        : decision;
    const turnOn =
      turnedOff && verdict.decision === "allow"
        ? this.#abilityNeed(registration.followsAbility ?? input.action)
        : undefined;
    const asked =
      turnOn &&
      (await this.#askForAccess(
        {
          runId: input.runId,
          toolCallId: input.toolCallId,
          deviceId: input.device.id,
          action: input.action,
          dataClassification: input.dataClassification,
          revision: 1,
        },
        turnOn,
        detail,
      ));
    if (turnOn && !asked) throw new Error("DEVICE_ABILITY_ASK_UNAVAILABLE");
    const argumentsRef = `device-action:${id}:arguments`;
    const needRef = `device-action:${id}:access:1`;
    const discard = async () => {
      await this.#options.content.discard(argumentsRef).catch(() => undefined);
      if (turnOn) await this.#options.content.discard(needRef).catch(() => undefined);
      if (asked?.fresh) await this.#options.access?.withdraw(asked.approvalId);
    };
    await this.#options.content.save({
      ref: argumentsRef,
      value: { arguments: args, detail },
      dataClassification: input.dataClassification,
    });
    if (turnOn)
      await this.#options.content.save({
        ref: needRef,
        value: { evidence: null, reason: null, access: turnOn },
        dataClassification: input.dataClassification,
      });
    const inserted = await store
      .insert({
        ...scope,
        id,
        deviceId: input.device.id,
        action: input.action,
        schemaVersion: registration.schemaVersion,
        argumentsRef,
        fingerprint: deviceActionFingerprint(input.action, args),
        actionKind,
        risk,
        ownerPresence,
        approvalId:
          asked?.approvalId ?? (verdict.decision === "approval" ? verdict.approvalId : null),
        ...(turnOn ? { access: { id: turnOn.id, resultRef: needRef } } : {}),
        dataClassification: input.dataClassification,
        state:
          verdict.decision === "allow"
            ? turnOn
              ? "waiting_owner"
              : "queued"
            : verdict.decision === "approval"
              ? "waiting_owner"
              : "rejected",
        reasonCode: verdict.decision === "deny" ? verdict.reasonCode : null,
        runId: input.runId,
        toolCallId: input.toolCallId,
        now,
        expiresAt: turnOn ? APPROVAL_HAND_OVER_UNTIL : expiresAt,
      })
      .catch(async (error: unknown) => {
        await discard();
        throw error;
      });
    if (inserted.kind !== "created") {
      await discard();
      return this.#repeated(inserted.record, input);
    }
    await this.#ledger(inserted.record);
    if (input.signal && registration.takesMinutes !== undefined)
      return this.#outcome(await this.#seenThrough(inserted.record, input.device, input.signal));
    if (inserted.record.state !== "queued") return this.#outcome(inserted.record);
    const settled = (await this.#reachable(input.device))
      ? await this.#awaitResult(inserted.record)
      : inserted.record;
    if (settled.state === "queued" && !answersWithoutDevice(registration, args))
      await this.#options.openRequests?.requestOpen({ record: settled, detail });
    return this.#outcome(settled);
  }

  async #mayOfferToTurnOn(device: PairedDevice, runId: string): Promise<boolean> {
    const { access } = this.#options;
    return access !== undefined && device.access !== null && (await access.wanted(runId));
  }

  async #repeated(
    record: DeviceActionRecord,
    {
      device,
      action,
      signal,
    }: {
      readonly device: PairedDevice;
      readonly action: string;
      readonly signal?: AbortSignal;
    },
  ): Promise<DeviceActionRequestOutcome> {
    if (record.deviceId !== device.id || record.action !== action)
      return { kind: "invalid", note: null };
    if (signal && this.#options.registry.get(action)?.takesMinutes !== undefined)
      return this.#outcome(await this.#seenThrough(record, device, signal));
    if (!["queued", "delivered", "result_unknown"].includes(record.state))
      return this.#outcome(record);
    if (record.state === "result_unknown" && record.actionKind !== "READ") {
      this.#options.delivery.announce(record.deviceId);
      return this.#outcome(record);
    }
    return this.#outcome(
      (await this.#reachable(device)) ? await this.#awaitResult(record) : record,
    );
  }

  async #reachable(device: PairedDevice): Promise<boolean> {
    const { delivery, now } = this.#options;
    if (delivery.connected(device.id)) return true;
    const { reconnectMilliseconds, recentMilliseconds } = this.#options.settings();
    const seenRecently =
      device.lastSeenAt !== null &&
      Date.parse(now()) - Date.parse(device.lastSeenAt) <= recentMilliseconds;
    if (!seenRecently && !delivery.leftWithin(device.id, recentMilliseconds)) return false;
    return delivery.waitConnected(device.id, reconnectMilliseconds);
  }

  async #awaitResult(record: DeviceActionRecord): Promise<DeviceActionRecord> {
    const { delivery, store, scope } = this.#options;
    return this.#whileAwaited(record.id, async () => {
      const waiting = delivery.waitFor(record.id, this.#options.settings().waitMilliseconds);
      delivery.announce(record.deviceId);
      await waiting;
      return (await store.read({ ...scope, id: record.id })) ?? record;
    });
  }

  async #whileAwaited<T>(id: string, work: () => Promise<T>): Promise<T> {
    this.#awaited.set(id, (this.#awaited.get(id) ?? 0) + 1);
    try {
      return await work();
    } finally {
      const others = (this.#awaited.get(id) ?? 1) - 1;
      if (others > 0) this.#awaited.set(id, others);
      else this.#awaited.delete(id);
    }
  }

  async #seenThrough(
    record: DeviceActionRecord,
    device: PairedDevice,
    signal: AbortSignal,
  ): Promise<DeviceActionRecord> {
    const { delivery, store, scope, settings, openRequests, run } = this.#options;
    const { runId, toolCallId } = record;
    const waiting = (waitingFor: DeviceActionWaitingFor | null) =>
      run?.waiting({ runId, toolCallId, waitingFor });
    return this.#whileAwaited(record.id, async () => {
      let now = record;
      let asked = false;
      try {
        while (inHand(now) && !signal.aborted) {
          if (now.state === "waiting_owner") waiting("owner");
          if (now.state === "delivered") waiting(null);
          if (now.state === "queued" && !asked && !(await this.#reachable(device))) {
            asked = true;
            waiting("device");
            await openRequests?.requestOpen({
              record: now,
              detail: (await this.#detail(now)).detail,
            });
          }
          const before = now;
          const settled = delivery.waitFor(now.id, settings().waitMilliseconds, signal);
          if (now.state === "queued") delivery.announce(now.deviceId);
          await settled;
          if (signal.aborted) break;
          await this.settle();
          now = (await store.read({ ...scope, id: now.id })) ?? now;
          if (before.state === "waiting_owner" && now.state === "queued")
            asked = !delivery.connected(now.deviceId);
        }
      } finally {
        waiting(null);
      }
      if (now.state === "waiting_owner" && now.approvalId !== null && (await this.#calledOff(now)))
        await this.#options.authorization.withdraw?.(now.approvalId);
      return now;
    });
  }

  #risk(input: {
    readonly id: string;
    readonly runId: string;
    readonly toolCallId: string;
    readonly action: string;
    readonly schemaVersion: number;
    readonly actionKind: ActionKind;
    readonly reversible: boolean;
    readonly target: { readonly type: string; readonly ref: string } | null;
    readonly deviceId: string;
    readonly dataClassification: DataClassification;
    readonly recipients: readonly string[];
    readonly disclosure: DisclosureMode;
    readonly now: string;
    readonly expiresAt: string;
  }): ActionRiskLevel {
    const resourceRef = input.target
      ? `${input.target.type}:${input.target.ref}`
      : `device:${input.deviceId}`;
    const intent: GovernedActionIntent = {
      id: input.id,
      ...this.#options.scope,
      runId: createRunId(input.runId),
      capabilityRef: "device.action",
      operation: input.action,
      resourceRef,
      dataClassification: input.dataClassification,
      sideEffect:
        input.actionKind === "READ" ? "none" : input.reversible ? "reversible" : "irreversible",
      estimatedCostMicros: 0,
      frequency: { count: 1, intervalMs: null },
      idempotencyKey: createIdempotencyKey(`${input.runId}:${input.toolCallId}`),
      reversible: input.reversible,
      requestedAt: input.now,
      contractVersion: "authorization.v2",
      threadId: "",
      actionKind: input.actionKind,
      capabilityVersion: String(input.schemaVersion),
      targets: input.target ? [input.target] : [],
      resourceRefs: [resourceRef],
      disclosure: input.disclosure,
      recipients: input.recipients,
      credentialOrAccessChange: false,
      expiresAt: input.expiresAt,
      modelClassification: {
        actionKind: input.actionKind,
        suggestedRisk: "LOW",
        reasonCode: "device_action_registry",
      },
      deterministicFacts: [],
      finalRisk: "LOW",
    };
    return computeActionRisk(intent);
  }

  async #delivery(record: DeviceActionRecord): Promise<DeviceActionDelivery | undefined> {
    const { detail, arguments: args, registration } = await this.#detail(record);
    if (!registration) return undefined;
    return Object.freeze({
      id: record.id,
      mode: record.state === "result_unknown" ? "verify" : "perform",
      action: record.action,
      schemaVersion: record.schemaVersion,
      arguments: args,
      ownerPresence: record.ownerPresence,
      readBack: registration.readBack,
      snapshotBefore: registration.snapshotBefore,
      reversible: registration.reversible,
      risk: record.risk,
      expiresAt: record.expiresAt,
      detail,
      confirmLabel: deviceActionLabel(registration.confirmLabel, args),
      declineLabel: registration.declineLabel,
      resultMaximumBytes: DEVICE_ACTION_RESULT_MAXIMUM_BYTES,
    });
  }

  async claim(deviceId: string): Promise<readonly DeviceActionDelivery[]> {
    await this.settle();
    const records = await this.#options.store.claim({
      ...this.#options.scope,
      deviceId,
      now: this.#options.now(),
      limit: this.#options.settings().claimBatch,
    });
    const deliveries: DeviceActionDelivery[] = [];
    for (const record of records) {
      if (record.state === "delivered" && record.deliveredAt === record.updatedAt)
        await this.#ledger(record);
      if (await this.#calledOff(record)) {
        await this.report(deviceId, {
          id: record.id,
          outcome: "failed",
          readBack: false,
          reason: TOOL_RESULT_DEVICE_ACTION_REASON_CALLED_OFF.text,
        });
        continue;
      }
      this.#options.run?.waiting({
        runId: record.runId,
        toolCallId: record.toolCallId,
        waitingFor: null,
      });
      const delivery = await this.#delivery(record);
      if (delivery) deliveries.push(delivery);
    }
    return deliveries;
  }

  async underWay(deviceId: string, actionId: string): Promise<DeviceActionUnderWay | undefined> {
    const record = await this.#options.store.read({ ...this.#options.scope, id: actionId });
    if (!record || record.deviceId !== deviceId || record.state !== "delivered") return undefined;
    if (await this.#calledOff(record)) return undefined;
    return { record, arguments: (await this.#detail(record)).arguments };
  }

  async #calledOff(record: DeviceActionRecord): Promise<boolean> {
    return (
      this.#options.registry.get(record.action)?.takesMinutes !== undefined &&
      !startedByUndo(record) &&
      ((await this.#options.run?.stoppedByOwner(record.runId)) ?? false)
    );
  }

  async sentFile(deviceId: string, actionId: string): Promise<string | undefined> {
    const underWay = await this.underWay(deviceId, actionId);
    if (!underWay) return undefined;
    const { record, arguments: args } = underWay;
    const registration = this.#options.registry.get(record.action);
    const file = registration?.sendsFile === undefined ? undefined : args[registration.sendsFile];
    return typeof file === "string" ? file : undefined;
  }

  async reopen(deviceId: string): Promise<readonly DeviceActionDelivery[]> {
    await this.settle();
    const now = this.#options.now();
    const reopening = await this.#options.store.forget({
      ...this.#options.scope,
      deviceId,
      now,
      limit: this.#options.settings().claimBatch,
    });
    for (const record of reopening.forgotten) {
      await this.#ledger(record);
      this.#options.delivery.settled(record.id);
    }
    const deliveries: DeviceActionDelivery[] = [];
    for (const record of reopening.pending) {
      const delivery = await this.#delivery(record);
      if (delivery) deliveries.push(delivery);
    }
    return deliveries;
  }

  async report(
    deviceId: string,
    body: Readonly<Record<string, unknown>>,
  ): Promise<DeviceActionReportReply> {
    const { id, outcome, readBack, evidence } = body;
    const need = body["needs"] === undefined ? undefined : accessNeed(body["needs"]);
    let reason = body["reason"];
    if (
      Object.keys(body).some(
        (key) => !["id", "outcome", "readBack", "evidence", "reason", "needs"].includes(key),
      ) ||
      typeof id !== "string" ||
      !DEVICE_ACTION_ID_PATTERN.test(id) ||
      !(DEVICE_ACTION_REPORT_OUTCOMES as readonly unknown[]).includes(outcome) ||
      typeof readBack !== "boolean" ||
      (evidence !== undefined && !plainObject(evidence)) ||
      (reason !== undefined &&
        (typeof reason !== "string" ||
          reason.length === 0 ||
          [...reason].length > DEVICE_ACTION_REASON_MAXIMUM_CHARACTERS)) ||
      (outcome === "succeeded" && reason !== undefined) ||
      (body["needs"] !== undefined && (need === undefined || outcome !== "failed")) ||
      new TextEncoder().encode(JSON.stringify(evidence ?? {})).length >
        DEVICE_ACTION_RESULT_MAXIMUM_BYTES
    )
      return { kind: "invalid" };
    const { scope, store } = this.#options;
    const existing = await store.read({ ...scope, id });
    if (!existing || existing.deviceId !== deviceId) return { kind: "not_found" };
    const registration = this.#options.registry.get(existing.action);
    if (
      outcome === "succeeded" &&
      registration !== undefined &&
      registration.readBack !== "none" &&
      !readBack
    )
      return { kind: "invalid" };
    if (need && existing.state === "delivered") {
      const held = await this.#holdForAccess(existing, need);
      if (held === "unasked")
        reason = renderPrompt(TOOL_RESULT_DEVICE_ACTION_REASON_ACCESS_UNASKED, {
          name: modelName(need),
        });
      else if (held) return { kind: "recorded", state: held.state };
    }
    const resultRef =
      evidence === undefined && reason === undefined
        ? null
        : `device-action:${id}:result:${existing.revision}`;
    const accepted =
      existing.state === "delivered" ||
      (existing.state === "result_unknown" && readBack && outcome !== "result_unknown");
    if (resultRef !== null && accepted)
      await this.#options.content.save({
        ref: resultRef,
        value: { evidence: evidence ?? null, reason: reason ?? null },
        dataClassification: existing.dataClassification,
      });
    const reported = await store
      .report({
        ...scope,
        id,
        deviceId,
        outcome: outcome as DeviceActionReportOutcome,
        readBack,
        resultRef: accepted ? resultRef : null,
        reasonCode: outcome === "succeeded" ? null : "device_reported",
        now: this.#options.now(),
      })
      .catch(async (error: unknown) => {
        if (resultRef !== null && accepted)
          await this.#options.content.discard(resultRef).catch(() => undefined);
        throw error;
      });
    if (reported.kind === "not_found" || reported.kind === "wrong_device")
      return { kind: "not_found" };
    if (reported.kind === "not_delivered" || reported.kind === "verify_only")
      return { kind: reported.kind };
    if (reported.kind === "recorded") {
      const late =
        !this.#awaited.has(id) &&
        !startedByUndo(existing) &&
        !(await this.#calledOff(existing)) &&
        ((existing.accessId !== null && outcome !== "result_unknown") ||
          (registration?.actionKind === "READ" &&
            existing.state === "delivered" &&
            !answersWithoutDevice(registration, (await this.#detail(existing)).arguments)));
      await this.#ledger(reported.record);
      this.#options.delivery.settled(id);
      if (late)
        await this.#options.lateReads?.arrived({
          record: reported.record,
          evidence: plainObject(evidence) ? evidence : null,
          reason: typeof reason === "string" ? reason : null,
        });
      if (registration?.actionKind === "READ" && outcome !== "succeeded")
        this.#options.onReadFailed?.({
          event: "device_action.read_failed",
          action: existing.action,
          deviceId,
          outcome: outcome as Exclude<DeviceActionReportOutcome, "succeeded">,
        });
    }
    return { kind: reported.kind, state: reported.record.state };
  }

  async reportSupported(
    device: PairedDevice,
    names: unknown,
    access?: unknown,
  ): Promise<readonly string[] | undefined> {
    const states = access === undefined ? null : accessStates(access);
    if (
      !Array.isArray(names) ||
      names.length > 500 ||
      names.some((name) => typeof name !== "string" || name.length === 0 || name.length > 64) ||
      states === undefined
    )
      return undefined;
    const kept = this.#options.registry.supportedBy(device.kind, names as string[]);
    await this.#options.store.setSupportedActions({
      ...this.#options.scope,
      deviceId: device.id,
      actions: kept,
      access: states,
    });
    return kept;
  }

  async abilities(): Promise<readonly DeviceAbilityView[]> {
    const { registry, scope } = this.#options;
    const views: DeviceAbilityView[] = [];
    for (const device of await this.#activeDevices()) {
      const choices = await this.#choices(device.id);
      for (const action of registry.supportedBy(device.kind, device.supportedActions)) {
        const registration = registry.get(action) as DeviceActionRegistration;
        if (registration.followsAbility || registration.asksAccess) continue;
        const ability = { ...scope, deviceId: device.id, action };
        const options = deviceAbilityOptions(registration);
        const chosen = choices.get(action)?.choice ?? deviceAbilityDefault(registration);
        const standing =
          chosen === "ask" && options.includes("do")
            ? ((await this.#options.standing?.active(ability)) ?? null)
            : null;
        views.push(
          Object.freeze({
            abilityId: deviceAbilityId(ability),
            deviceId: device.id,
            deviceName: device.name,
            action,
            title: registration.abilityTitle ?? registration.title,
            choice: standing ? "do" : chosen,
            choices: options,
            until: standing?.until ?? null,
          }),
        );
      }
    }
    return views;
  }

  async chooseAbility(input: {
    readonly abilityId: string;
    readonly choice: DeviceAbilityChoice;
  }): Promise<"written" | "not_found" | "not_offered"> {
    const { registry } = this.#options;
    const separator = input.abilityId.indexOf(":");
    const deviceId = input.abilityId.slice(0, Math.max(separator, 0));
    const action = input.abilityId.slice(separator + 1);
    const device = (await this.#activeDevices()).find(({ id }) => id === deviceId);
    const registration = registry.get(action);
    if (
      !device ||
      !registration ||
      registration.followsAbility ||
      registration.asksAccess ||
      !registry.supportedBy(device.kind, device.supportedActions).includes(action)
    )
      return "not_found";
    if (!deviceAbilityOptions(registration).includes(input.choice)) return "not_offered";
    await this.#writeChoice(deviceId, action, input.choice);
    if (input.choice !== "never") await this.#turnedOn(deviceId, action);
    return "written";
  }

  async #turnedOn(deviceId: string, action: string): Promise<void> {
    const waiting = (await this.#waitingForAccess(deviceId)).filter(
      ({ accessId }) => accessId !== null && turnedOnAbility(accessId) === action,
    );
    for (const { id } of waiting)
      await this.#apply({ actionId: id, approved: true, ownerPresent: false });
    for (const approvalId of new Set(waiting.map((record) => record.approvalId)))
      if (approvalId !== null) await this.#options.access?.withdraw(approvalId);
  }

  async #writeChoice(deviceId: string, action: string, choice: DeviceAbilityChoice): Promise<void> {
    const { store, scope } = this.#options;
    const now = this.#options.now();
    const written = await store.writeAbilityChoice({ ...scope, deviceId, action, choice, now });
    await this.#options.standing?.withdraw({ deviceId, action });
    for (const record of written.rejected) {
      await this.#ledger(record);
      this.#options.delivery.settled(record.id);
    }
    await this.#accessNoLongerWanted(written.rejected);
    if (written.changed)
      await this.#options.ledger.append({
        id: `ledger:device-ability:${deviceAbilityId({ deviceId, action })}:${written.record.revision}`,
        ...scope,
        kind: "device_action",
        decidedAt: now,
        outcome: "policy_changed",
        reasonCode: "device_policy_owner_change",
        subjectRef: deviceId,
        inputs: { memoryIds: [], ruleIds: [] },
        reasonRef: null,
        contentRef: null,
        costMicros: 0,
        durationMs: 0,
      });
  }

  async #activeDevices(): Promise<readonly PairedDevice[]> {
    return (await this.#options.devices(this.#options.scope)).filter(
      ({ status }) => status === "active",
    );
  }

  async #choices(deviceId: string): Promise<ReadonlyMap<string, DeviceAbilityChoiceRecord>> {
    const records = await this.#options.store.listAbilityChoices({
      ...this.#options.scope,
      deviceId,
    });
    return new Map(records.map((record) => [record.action, record]));
  }

  async decide(input: {
    readonly actionId: string;
    readonly approved: boolean;
    readonly ownerPresent: boolean;
  }): Promise<DeviceActionRecordState | undefined> {
    await this.settle();
    return this.#apply(input);
  }

  async #apply(input: {
    readonly actionId: string;
    readonly approved: boolean;
    readonly ownerPresent: boolean;
  }): Promise<DeviceActionRecordState | undefined> {
    const { store, scope } = this.#options;
    const before = await store.read({ ...scope, id: input.actionId });
    if (!before) return undefined;
    const ability = before.accessId === null ? undefined : turnedOnAbility(before.accessId);
    if (ability !== undefined && input.approved && before.state === "waiting_owner") {
      const choice = (await this.#choices(before.deviceId)).get(ability)?.choice;
      const turning = this.#options.registry.get(ability);
      if (choice === "never" && turning)
        await this.#writeChoice(before.deviceId, ability, deviceAbilityDefault(turning));
    }
    const now = this.#options.now();
    const { arguments: args, registration } = await this.#detail(before);
    const record = await store.decide({
      ...scope,
      id: input.actionId,
      approved: input.approved,
      ownerPresent: input.ownerPresent,
      now,
      ...(before.accessId === null || !registration
        ? {}
        : { accessExpiresAt: this.#expiresAt(registration, args, before.ownerPresence, now) }),
    });
    if (!record) return undefined;
    if (before.state === "waiting_owner" && record.state !== "waiting_owner") {
      await this.#ledger(record);
      this.#options.delivery.settled(record.id);
      if (record.state === "queued") {
        if (this.#options.delivery.connected(record.deviceId))
          this.#options.delivery.announce(record.deviceId);
        else
          await this.#options.openRequests?.requestOpen({
            record,
            detail: (await this.#detail(record)).detail,
          });
      } else await this.#accessOver(record);
    }
    return record.state;
  }

  async #undoPlan(record: DeviceActionRecord): Promise<DeviceActionUndoPlan | null> {
    if (record.state !== "succeeded") return null;
    const registration = this.#options.registry.get(record.action);
    if (!registration?.undo) return null;
    const { arguments: args } = await this.#detail(record);
    const result =
      record.resultRef === null ? undefined : await this.#options.content.read(record.resultRef);
    const evidence = plainObject(result?.["evidence"]) ? result["evidence"] : {};
    const plan = registration.undo(args, evidence);
    const target = plan && this.#options.registry.get(plan.action);
    if (!plan || !target || !validateDeviceActionArguments(target.parameters, plan.arguments))
      return null;
    return plan;
  }

  async #lastUndo(record: DeviceActionRecord): Promise<{
    readonly attempt: number;
    readonly owner: DeviceActionRecord | undefined;
    readonly plain: DeviceActionRecord | undefined;
  }> {
    const read = (ownerPresent: boolean, attempt: number) =>
      this.#options.store.readInvocation({
        ...this.#options.scope,
        runId: record.runId,
        toolCallId: undoToolCallId(record.id, ownerPresent, attempt),
      });
    let last = { attempt: 0, owner: await read(true, 0), plain: await read(false, 0) };
    while (last.owner || last.plain) {
      const attempt = last.attempt + 1;
      const next = { attempt, owner: await read(true, attempt), plain: await read(false, attempt) };
      if (!next.owner && !next.plain) break;
      last = next;
    }
    return last;
  }

  async #undoState(record: DeviceActionRecord): Promise<DeviceActionUndoState> {
    const { owner, plain } = await this.#lastUndo(record);
    const reverse = owner ?? (plain?.state === "rejected" ? null : plain);
    if (reverse) {
      if (reverse.state === "succeeded") return "done";
      return UNDO_NOT_DONE.has(reverse.state) ? "failed" : "pending";
    }
    return (await this.#undoPlan(record)) ? "available" : "none";
  }

  async #undoKey(
    record: DeviceActionRecord,
    ownerPresent: boolean,
    retry: boolean,
  ): Promise<string> {
    const { attempt, owner, plain } = await this.#lastUndo(record);
    const last = owner ?? plain;
    if (retry && last && UNDO_NOT_DONE.has(last.state))
      return undoToolCallId(record.id, ownerPresent, attempt + 1);
    if (owner) return undoToolCallId(record.id, true, attempt);
    if (plain && plain.state !== "rejected") return undoToolCallId(record.id, false, attempt);
    return undoToolCallId(record.id, ownerPresent, attempt);
  }

  async undo(input: {
    readonly device: PairedDevice;
    readonly actionId: string;
    readonly ownerPresent: boolean;
    readonly retry?: boolean;
  }): Promise<DeviceActionUndoOutcome> {
    const { scope, store } = this.#options;
    const record = await store.read({ ...scope, id: input.actionId });
    if (!record || record.deviceId !== input.device.id) return { kind: "not_found" };
    const plan = await this.#undoPlan(record);
    if (!plan) return { kind: "not_undoable" };
    return this.request({
      runId: record.runId,
      toolCallId: await this.#undoKey(record, input.ownerPresent, input.retry ?? false),
      dataClassification: record.dataClassification,
      device: input.device,
      action: plan.action,
      arguments: plan.arguments,
      ownerTapped: true,
    });
  }

  async planUndoInvocation(input: {
    readonly runId: string;
    readonly toolCallId: string;
  }): Promise<ActionUndoPlan> {
    const { scope, store } = this.#options;
    const record = await store.readInvocation({ ...scope, ...input });
    if (!record) return "gone";
    const state = await this.#undoState(record);
    if (state === "done") return "undone";
    if (state === "pending") return "pending";
    if (state === "none") return "gone";
    const device = (await this.#options.devices(scope)).find(({ id }) => id === record.deviceId);
    if (!device) return "gone";
    return {
      apply: async () => {
        const outcome = await this.undo({
          device,
          actionId: record.id,
          ownerPresent: true,
          retry: true,
        });
        if (outcome.kind !== "recorded") return "gone";
        if (outcome.state === "succeeded") return "undone";
        if (UNDO_NOT_DONE.has(outcome.state)) throw new Error("DEVICE_ACTION_UNDO_FAILED");
        return "pending";
      },
    };
  }

  async views(input: {
    readonly deviceId: string | null;
    readonly states: readonly DeviceActionRecordState[];
    readonly limit: number;
    readonly finishedSince?: string;
  }): Promise<readonly DeviceActionView[]> {
    await this.settle();
    const records = await this.#options.store.list({ ...this.#options.scope, ...input });
    const views: DeviceActionView[] = [];
    for (const record of records) {
      const outcome = await this.#outcome(record);
      if (outcome.kind !== "recorded") continue;
      const { arguments: args, registration } = await this.#detail(record);
      views.push(
        Object.freeze({
          id: record.id,
          deviceId: record.deviceId,
          state: record.state,
          action: record.action,
          runId: record.runId,
          threadId: record.threadId ?? null,
          detail: outcome.detail,
          confirmLabel: registration
            ? deviceActionLabel(registration.confirmLabel, args)
            : EMPTY_DETAIL,
          declineLabel: registration?.declineLabel ?? EMPTY_DETAIL,
          risk: record.risk,
          ownerPresence: record.ownerPresence,
          reversible: registration?.reversible ?? false,
          undo: await this.#undoState(record),
          reasonCode: record.reasonCode,
          reason: outcome.reason,
          createdAt: record.createdAt,
          updatedAt: record.updatedAt,
        }),
      );
    }
    return views;
  }
}
