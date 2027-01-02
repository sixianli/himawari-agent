import type { ActionKind, ActionRiskLevel, DisclosureMode } from "./authorization.js";
import type { DataClassification } from "./common.js";
import type { DeviceAccessState, PairedDeviceKind, PairedDeviceScope } from "./paired-devices.js";

export const DEVICE_ACTION_ID_PATTERN = /^dact_[0-9a-f]{32}$/u;

export const DEVICE_ACCESS_ID_PATTERN = /^[a-z][a-z0-9_-]{0,63}$/u;

export const DEVICE_ACTION_RECORD_STATES = [
  "waiting_owner",
  "queued",
  "delivered",
  "succeeded",
  "failed",
  "result_unknown",
  "expired",
  "rejected",
] as const;
export type DeviceActionRecordState = (typeof DEVICE_ACTION_RECORD_STATES)[number];

export const DEVICE_ACTION_OPEN_STATES: readonly DeviceActionRecordState[] = Object.freeze([
  "waiting_owner",
  "queued",
  "delivered",
  "result_unknown",
]);

export const DEVICE_ACTION_REASON_CODES = [
  "approval_not_connected",
  "authorization_denied",
  "owner_denied",
  "owner_presence_unproven",
  "device_policy",
  "device_revoked",
  "device_unsupported",
  "device_reported",
  "report_missing",
  "device_lost_record",
  "not_delivered_in_time",
] as const;
export type DeviceActionReasonCode = (typeof DEVICE_ACTION_REASON_CODES)[number];

export const DEVICE_ACTION_REPORT_OUTCOMES = ["succeeded", "failed", "result_unknown"] as const;
export type DeviceActionReportOutcome = (typeof DEVICE_ACTION_REPORT_OUTCOMES)[number];

export const DEVICE_ACTION_DELIVERY_MODES = ["perform", "verify"] as const;
export type DeviceActionDeliveryMode = (typeof DEVICE_ACTION_DELIVERY_MODES)[number];

export interface DeviceActionRecord extends PairedDeviceScope {
  readonly id: string;
  readonly revision: number;
  readonly deviceId: string;
  readonly action: string;
  readonly schemaVersion: number;
  readonly argumentsRef: string;
  readonly fingerprint: string;
  readonly actionKind: ActionKind;
  readonly risk: ActionRiskLevel;
  readonly ownerPresence: boolean;
  readonly approvalId: string | null;
  readonly accessId: string | null;
  readonly dataClassification: DataClassification;
  readonly state: DeviceActionRecordState;
  readonly reasonCode: DeviceActionReasonCode | null;
  readonly resultRef: string | null;
  readonly runId: string;
  readonly toolCallId: string;
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly deliveredAt: string | null;
  readonly finishedAt: string | null;
  readonly updatedAt: string;
  readonly threadId?: string | null;
}

export interface DeviceActionInsert extends PairedDeviceScope {
  readonly id: string;
  readonly deviceId: string;
  readonly action: string;
  readonly schemaVersion: number;
  readonly argumentsRef: string;
  readonly fingerprint: string;
  readonly actionKind: ActionKind;
  readonly risk: ActionRiskLevel;
  readonly ownerPresence: boolean;
  readonly approvalId: string | null;
  readonly access?: { readonly id: string; readonly resultRef: string };
  readonly dataClassification: DataClassification;
  readonly state: "waiting_owner" | "queued" | "rejected";
  readonly reasonCode: DeviceActionReasonCode | null;
  readonly runId: string;
  readonly toolCallId: string;
  readonly now: string;
  readonly expiresAt: string;
}

export type DeviceActionInsertResult =
  | { readonly kind: "created"; readonly record: DeviceActionRecord }
  | { readonly kind: "replayed"; readonly record: DeviceActionRecord }
  | { readonly kind: "open_duplicate"; readonly record: DeviceActionRecord };

export interface DeviceActionSettlement {
  readonly expired: readonly DeviceActionRecord[];
  readonly unknown: readonly DeviceActionRecord[];
}

export interface DeviceActionReopening {
  readonly forgotten: readonly DeviceActionRecord[];
  readonly pending: readonly DeviceActionRecord[];
}

export type DeviceActionReportResult =
  | { readonly kind: "recorded"; readonly record: DeviceActionRecord }
  | { readonly kind: "replayed"; readonly record: DeviceActionRecord }
  | { readonly kind: "not_found" }
  | { readonly kind: "wrong_device" }
  | { readonly kind: "not_delivered"; readonly record: DeviceActionRecord }
  | { readonly kind: "verify_only"; readonly record: DeviceActionRecord };

export const DEVICE_ABILITY_CHOICES = Object.freeze(["do", "ask", "never"] as const);
export const DEVICE_ABILITY_KEY_PREFIX = "device-ability:";
export type DeviceAbilityChoice = (typeof DEVICE_ABILITY_CHOICES)[number];

export interface DeviceAbilityRef {
  readonly deviceId: string;
  readonly action: string;
}

export interface DeviceAbilityChoiceRecord extends DeviceAbilityRef {
  readonly choice: DeviceAbilityChoice;
  readonly revision: number;
  readonly updatedAt: string;
}

export interface DeviceAbilityChoiceWrite {
  readonly record: DeviceAbilityChoiceRecord;
  readonly changed: boolean;
  readonly rejected: readonly DeviceActionRecord[];
}

export interface DeviceAbilityStanding {
  readonly until: string | null;
}

export interface DeviceAbilityStandingPort {
  active(ability: DeviceAbilityRef): Promise<DeviceAbilityStanding | null>;
  withdraw(ability: DeviceAbilityRef): Promise<void>;
}

export interface DeviceActionStorePort {
  insert(input: DeviceActionInsert): Promise<DeviceActionInsertResult>;
  read(input: PairedDeviceScope & { readonly id: string }): Promise<DeviceActionRecord | undefined>;
  readInvocation(
    input: PairedDeviceScope & { readonly runId: string; readonly toolCallId: string },
  ): Promise<DeviceActionRecord | undefined>;
  list(
    input: PairedDeviceScope & {
      readonly deviceId: string | null;
      readonly states: readonly DeviceActionRecordState[];
      readonly limit: number;
      readonly finishedSince?: string;
      readonly approvalId?: string;
    },
  ): Promise<readonly DeviceActionRecord[]>;
  settleDue(input: PairedDeviceScope & { readonly now: string }): Promise<DeviceActionSettlement>;
  claim(
    input: PairedDeviceScope & {
      readonly deviceId: string;
      readonly now: string;
      readonly limit: number;
    },
  ): Promise<readonly DeviceActionRecord[]>;
  report(
    input: PairedDeviceScope & {
      readonly id: string;
      readonly deviceId: string;
      readonly outcome: DeviceActionReportOutcome;
      readonly readBack: boolean;
      readonly resultRef: string | null;
      readonly reasonCode: DeviceActionReasonCode | null;
      readonly now: string;
    },
  ): Promise<DeviceActionReportResult>;
  holdForAccess(
    input: PairedDeviceScope & {
      readonly id: string;
      readonly deviceId: string;
      readonly revision: number;
      readonly accessId: string;
      readonly approvalId: string;
      readonly resultRef: string;
      readonly now: string;
      readonly expiresAt: string;
    },
  ): Promise<DeviceActionRecord | undefined>;
  forget(
    input: PairedDeviceScope & {
      readonly deviceId: string;
      readonly now: string;
      readonly limit: number;
    },
  ): Promise<DeviceActionReopening>;
  decide(
    input: PairedDeviceScope & {
      readonly id: string;
      readonly approved: boolean;
      readonly withdrawn?: true;
      readonly ownerPresent: boolean;
      readonly now: string;
      readonly accessExpiresAt?: string;
    },
  ): Promise<DeviceActionRecord | undefined>;
  setSupportedActions(
    input: PairedDeviceScope & {
      readonly deviceId: string;
      readonly actions: readonly string[];
      readonly access: readonly DeviceAccessState[] | null;
    },
  ): Promise<void>;
  listAbilityChoices(
    input: PairedDeviceScope & { readonly deviceId: string },
  ): Promise<readonly DeviceAbilityChoiceRecord[]>;
  writeAbilityChoice(
    input: PairedDeviceScope &
      DeviceAbilityRef & { readonly choice: DeviceAbilityChoice; readonly now: string },
  ): Promise<DeviceAbilityChoiceWrite>;
}

export interface DeviceActionOwnerChoice {
  readonly choice: Exclude<DeviceAbilityChoice, "never">;
  readonly key: string;
  readonly revision: number;
}

export interface DeviceActionFirstUseAsk {
  readonly type: string;
  readonly ref: string;
  readonly name: string;
  readonly minutes: number | null;
  readonly permission: Readonly<Record<string, string>>;
}

export interface DeviceActionIntent extends PairedDeviceScope {
  readonly actionId: string;
  readonly runId: string;
  readonly toolCallId: string;
  readonly deviceId: string;
  readonly deviceKind: PairedDeviceKind;
  readonly action: string;
  readonly schemaVersion: number;
  readonly arguments: Readonly<Record<string, unknown>>;
  readonly actionKind: ActionKind;
  readonly risk: ActionRiskLevel;
  readonly target: { readonly type: string; readonly ref: string } | null;
  readonly disclosure: DisclosureMode;
  readonly reversible: boolean;
  readonly undoable: boolean;
  readonly alwaysAsk: boolean;
  readonly firstUse: DeviceActionFirstUseAsk | null;
  readonly ownerPresence: boolean;
  readonly ownerChoice: DeviceActionOwnerChoice | null;
  readonly title: Readonly<Record<string, string>>;
  readonly detail: Readonly<Record<string, string>>;
  readonly dataClassification: DataClassification;
  readonly requestedAt: string;
  readonly expiresAt: string;
}

export type DeviceActionAuthorization =
  | { readonly decision: "allow"; readonly ownerPresent: boolean }
  | { readonly decision: "approval"; readonly approvalId: string }
  | { readonly decision: "deny"; readonly reasonCode: DeviceActionReasonCode };

export type DeviceActionResolution =
  | { readonly decision: "pending" }
  | { readonly decision: "allow"; readonly ownerPresent: boolean }
  | { readonly decision: "deny"; readonly reasonCode: DeviceActionReasonCode };

export interface DeviceActionAuthorizationPort {
  authorize(intent: DeviceActionIntent): Promise<DeviceActionAuthorization>;
  resolve?(approvalId: string): Promise<DeviceActionResolution>;
  withdraw?(approvalId: string): Promise<void>;
}

export interface DeviceActionDeliveryPort {
  connected(deviceId: string): boolean;
  leftWithin(deviceId: string, milliseconds: number): boolean;
  waitConnected(deviceId: string, milliseconds: number): Promise<boolean>;
  announce(deviceId: string): void;
  settled(actionId: string): void;
  waitFor(actionId: string, milliseconds: number, signal?: AbortSignal): Promise<void>;
}

export type DeviceActionWaitingFor = "owner" | "device";

export interface DeviceActionRunPort {
  stoppedByOwner(runId: string): Promise<boolean>;
  waiting(input: {
    readonly runId: string;
    readonly toolCallId: string;
    readonly waitingFor: DeviceActionWaitingFor | null;
  }): void;
}

export interface DeviceAccessNeed {
  readonly id: string;
  readonly name: Readonly<Record<string, string>>;
  readonly ask: Readonly<Record<string, string>>;
}

export type DeviceAccessWaiting = Pick<
  DeviceActionRecord,
  "runId" | "toolCallId" | "deviceId" | "action" | "dataClassification" | "revision"
>;

export interface DeviceActionAccessPort {
  wanted(runId: string): Promise<boolean>;
  ask(input: {
    readonly record: DeviceAccessWaiting;
    readonly need: DeviceAccessNeed;
    readonly settledOn: "device" | "server";
    readonly uses: readonly Readonly<Record<string, string>>[];
    readonly approvalId: string | null;
  }): Promise<string | null>;
  withdraw(approvalId: string): Promise<void>;
}

export interface DeviceActionLateRead {
  readonly record: DeviceActionRecord;
  readonly evidence: Readonly<Record<string, unknown>> | null;
  readonly reason: string | null;
}

export interface DeviceActionLateReadPort {
  arrived(input: DeviceActionLateRead): Promise<void>;
}

export interface DeviceActionOpenRequestPort {
  requestOpen(input: {
    readonly record: DeviceActionRecord;
    readonly detail: Readonly<Record<string, string>>;
  }): Promise<void>;
}
