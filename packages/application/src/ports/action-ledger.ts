export const ACTION_UNDO_MODES = Object.freeze([
  "program",
  "assisted",
  "none",
  "not_listed",
] as const);
export type ActionUndoMode = (typeof ACTION_UNDO_MODES)[number];

export const ACTION_LEDGER_STATES = Object.freeze([
  "asked",
  "started",
  "done",
  "not_done",
  "unknown",
] as const);
export type ActionLedgerState = (typeof ACTION_LEDGER_STATES)[number];
export type ActionLedgerSettledState = Exclude<ActionLedgerState, "asked" | "started">;

export const ACTION_LEDGER_BASES = Object.freeze([
  "approved",
  "rule",
  "allowance",
  "option",
  "policy",
] as const);
export type ActionLedgerBasis = (typeof ACTION_LEDGER_BASES)[number];

export const ACTION_HOLD_DEFAULT_SECONDS = 10;
export const ACTION_HOLD_MAXIMUM_SECONDS = 30;
export const ACTION_HOLD_UNASKED_MINIMUM_SECONDS = 5;
export const ACTION_HOLD_SETTING_KEY = "action-hold-seconds";
export const ACTION_WITHDRAWN_ERROR_CODE = "OWNER_WITHDREW";
export const ACTION_UNDO_CHANGED_ERROR_CODE = "UNDO_TARGET_CHANGED";
export const ACTION_UNDO_GONE_ERROR_CODE = "UNDO_TARGET_GONE";
export const ACTION_UNDO_FAILED_ERROR_CODE = "UNDO_FAILED";
export type ActionUndoResult = "undone" | "changed" | "gone" | "pending";
export interface ActionUndoSteps {
  readonly verify?: () => Promise<Exclude<ActionUndoResult, "undone" | "pending"> | null>;
  readonly apply: (undoId: string) => Promise<ActionUndoResult>;
}
export type ActionUndoPlan = ActionUndoResult | ActionUndoSteps;

export const ACTION_REASON_CHARACTERS = 200;

export const ACTION_LEDGER_LOCALES = Object.freeze(["zh", "en", "ja"] as const);
export type ActionLedgerLocale = (typeof ACTION_LEDGER_LOCALES)[number];
export type ActionLedgerDetail = Readonly<Record<ActionLedgerLocale, string>>;

export interface ActionLedgerScope {
  readonly ownerId: string;
  readonly agentId: string;
}

export interface ActionLedgerEntry extends ActionLedgerScope {
  readonly id: string;
  readonly runId: string;
  readonly toolCallId: string;
  readonly step: string | null;
  readonly threadId: string;
  readonly tool: string;
  readonly capabilityRef: string;
  readonly detail: ActionLedgerDetail;
  readonly title: string | null;
  readonly preview: string | null;
  readonly reason: string | null;
  readonly undo: Exclude<ActionUndoMode, "not_listed">;
  readonly state: ActionLedgerState;
  readonly basis: ActionLedgerBasis | null;
  readonly basisRef: string | null;
  readonly errorCode: string | null;
  readonly createdAt: string;
  readonly startedAt: string | null;
  readonly settledAt: string | null;
  readonly holdUntil: string | null;
  readonly undoOf: string | null;
}

export type ActionLedgerRecordInput = Omit<
  ActionLedgerEntry,
  | "state"
  | "basis"
  | "basisRef"
  | "errorCode"
  | "startedAt"
  | "settledAt"
  | "holdUntil"
  | "undoOf"
  | "reason"
> & { readonly undoOf?: string; readonly reason?: string | null } & (
    | { readonly state: "asked" }
    | {
        readonly state: "started";
        readonly basis: ActionLedgerBasis;
        readonly basisRef: string | null;
        readonly holdUntil: string | null;
      }
  );

export interface ActionLedgerStorePort {
  record(input: ActionLedgerRecordInput): Promise<ActionLedgerEntry>;
  start(
    input: ActionLedgerScope & {
      readonly id: string;
      readonly basis: ActionLedgerBasis;
      readonly basisRef: string | null;
      readonly holdUntil: string | null;
      readonly at: string;
    },
  ): Promise<ActionLedgerEntry | undefined>;
  withdraw(
    input: ActionLedgerScope & { readonly id: string; readonly at: string },
  ): Promise<ActionLedgerEntry | undefined>;
  putAway(
    input: ActionLedgerScope & { readonly ids: readonly string[]; readonly at: string },
  ): Promise<void>;
  settle(
    input: ActionLedgerScope & {
      readonly runId: string;
      readonly toolCallId: string;
      readonly step?: string;
      readonly state: ActionLedgerSettledState;
      readonly errorCode: string | null;
      readonly at: string;
    },
  ): Promise<readonly ActionLedgerEntry[]>;
  confirm(
    input: ActionLedgerScope & {
      readonly runId: string;
      readonly toolCallId: string;
      readonly step: string;
      readonly state: "done" | "not_done";
      readonly title: string | null;
      readonly preview: string | null;
      readonly at: string;
    },
  ): Promise<ActionLedgerEntry | undefined>;
  get(input: ActionLedgerScope & { readonly id: string }): Promise<ActionLedgerEntry | undefined>;
  latestUndo(
    input: ActionLedgerScope & { readonly undoOf: string },
  ): Promise<ActionLedgerEntry | undefined>;
  list(
    input: ActionLedgerScope & {
      readonly before?: { readonly createdAt: string; readonly id: string };
      readonly limit: number;
      readonly runId?: string;
      readonly stepPrefix?: string;
    },
  ): Promise<readonly ActionLedgerEntry[]>;
}
