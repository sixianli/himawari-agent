import type { OwnerRuleScope } from "./owner-rules.js";

export const OWED_STATUSES = Object.freeze([
  "owed",
  "asked",
  "doing",
  "done",
  "dropped",
  "outdated",
] as const);
export type OwedStatus = (typeof OWED_STATUSES)[number];
export const OPEN_OWED_STATUSES = Object.freeze(["owed", "asked", "doing"] as const);

export interface OwedThing {
  readonly id: string;
  readonly status: OwedStatus;
  readonly contentRef: string;
  readonly seenSeq: number;
  readonly revision: number;
  readonly timesRequested: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface OwedRequest {
  readonly owedId: string;
  readonly messageId: string;
  readonly threadId: string;
  readonly contentRef: string;
  readonly saidAt: string;
}

export interface OwedAsk {
  readonly owedId: string;
  readonly abilityKey: string;
  readonly runId: string;
  readonly setId: string;
  readonly optionId: string;
  readonly askedAt: string;
  readonly threadId: string | null;
  readonly messageId: string | null;
}

export interface OwedRecordedInRun {
  readonly owedId: string;
  readonly runId: string;
  readonly contentRef: string;
}

export interface AbilityObservation {
  readonly key: string;
  readonly fingerprint: string;
  readonly partOf?: string;
}

export interface AbilityRecord {
  readonly key: string;
  readonly seq: number;
  readonly changedSeq: number;
}

export interface OwedReviewRecord {
  readonly reviewedSeq: number;
  readonly firstReviewedAt: string;
  readonly lastReviewedAt: string;
  readonly settledByRun: string;
}

export type OwedSettleResult = "settled" | "not_recorded";

export type OwedWriteResult =
  | { readonly outcome: "written"; readonly thing: OwedThing }
  | { readonly outcome: "not_found" | "message_not_owners" };

export type OwedKeepResult =
  | { readonly outcome: "written"; readonly thing: OwedThing }
  | { readonly outcome: "not_agreed" };

export type OwedAskResult =
  | { readonly outcome: "asked" }
  | {
      readonly outcome: "not_found" | "not_waiting" | "ability_unknown" | "already_asked";
      readonly owedId: string;
    };

export interface OwedChangeState {
  readonly status: OwedStatus;
  readonly contentRef: string;
}

export interface OwedChangeRecord extends OwedChangeState {
  readonly owedId: string;
  readonly before: OwedChangeState | null;
  readonly takenBack: boolean;
  readonly latest: boolean;
}

export type OwedUndoResult = "undone" | "changed" | "gone";

interface OwedChangeInput extends OwnerRuleScope {
  readonly id: string;
  readonly changeKey: string;
  readonly runId: string | null;
  readonly contentRef: string;
  readonly now: string;
}

export interface OwedStorePort {
  syncAbilities(
    input: OwnerRuleScope & {
      readonly abilities: readonly AbilityObservation[];
      readonly now: string;
    },
  ): Promise<readonly AbilityRecord[]>;
  record(
    input: OwedChangeInput & {
      readonly existing: boolean;
      readonly messageIds: readonly string[];
    },
  ): Promise<OwedWriteResult>;
  keep(input: OwedChangeInput & { readonly approvalId: string }): Promise<OwedKeepResult>;
  change(
    input: OwedChangeInput & {
      readonly to: OwedStatus;
      readonly ownerMessageId: string | null;
    },
  ): Promise<OwedWriteResult>;
  undo(
    input: OwnerRuleScope & { readonly changeKey: string; readonly now: string },
  ): Promise<OwedUndoResult>;
  readChange(
    input: OwnerRuleScope & { readonly changeKey: string },
  ): Promise<OwedChangeRecord | undefined>;
  restore(
    input: OwnerRuleScope & {
      readonly id: string;
      readonly changeKey: string;
      readonly now: string;
    },
  ): Promise<OwedWriteResult>;
  recordedInRuns(
    input: OwnerRuleScope & { readonly runIds: readonly string[] },
  ): Promise<readonly OwedRecordedInRun[]>;
  read(input: OwnerRuleScope & { readonly id: string }): Promise<OwedThing | undefined>;
  list(
    input: OwnerRuleScope & {
      readonly statuses: readonly OwedStatus[];
      readonly limit: number;
    },
  ): Promise<readonly OwedThing[]>;
  requests(
    input: OwnerRuleScope & { readonly ids: readonly string[] },
  ): Promise<readonly OwedRequest[]>;
  asks(input: OwnerRuleScope & { readonly ids: readonly string[] }): Promise<readonly OwedAsk[]>;
  ask(
    input: OwnerRuleScope & {
      readonly runId: string;
      readonly setId: string;
      readonly asks: readonly {
        readonly owedId: string;
        readonly abilityKey: string;
        readonly optionId: string;
      }[];
      readonly now: string;
    },
  ): Promise<OwedAskResult>;
  askedInRun(input: OwnerRuleScope & { readonly runId: string }): Promise<boolean>;
  releaseUnsaid(input: OwnerRuleScope & { readonly now: string }): Promise<number>;
  chose(
    input: OwnerRuleScope & {
      readonly setId: string;
      readonly optionId: string | null;
      readonly changeKey: string;
      readonly now: string;
    },
  ): Promise<readonly string[]>;
  markSeen(
    input: OwnerRuleScope & { readonly ids: readonly string[]; readonly seq: number },
  ): Promise<void>;
  spokeBeforeKeeping(input: OwnerRuleScope): Promise<boolean>;
  readReview(input: OwnerRuleScope): Promise<OwedReviewRecord | undefined>;
  lastReviewedAt(input: OwnerRuleScope): Promise<string | undefined>;
  unchecked(
    input: OwnerRuleScope & { readonly since: string | null },
  ): Promise<readonly OwedThing[]>;
  settleReview(
    input: OwnerRuleScope & {
      readonly runId: string;
      readonly recorded: readonly string[];
      readonly seq: number;
      readonly reviewedAt: string;
    },
  ): Promise<OwedSettleResult>;
}
