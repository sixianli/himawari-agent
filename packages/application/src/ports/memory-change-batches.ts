import type { AgentId, MemoryId, OwnerId, ThreadId } from "@himawari-agent/domain";
import type { DataClassification } from "./common.js";

export type MemoryChangeBatchKind = "dream" | "cascade" | "episode";

export type MemoryChangeFlag = "stale" | "unsure";

export type MemoryChangeBatchStatus = "running" | "completed" | "failed" | "gave_up";

export type MemoryChangeBatchAction = "created" | "updated" | "trashed";

export type MemoryChangeBatchRuleAction = "updated" | "suspended" | "unsure";

export const MEMORY_CHANGE_BATCH_MAX_ATTEMPTS = 3;

export interface MemoryChangeBatchPosition {
  readonly at: string;
  readonly messageId: string;
}

export interface MemoryChangeBatch {
  readonly id: string;
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly kind: MemoryChangeBatchKind;
  readonly status: MemoryChangeBatchStatus;
  readonly attempts: number;
  readonly chargedAttempts: number;
  readonly sourceThrough: MemoryChangeBatchPosition | null;
  readonly outputRef: string | null;
  readonly errorCode: string | null;
  readonly startedAt: string;
  readonly finishedAt: string | null;
  readonly undoneAt: string | null;
  readonly sourceThreadId: string | null;
  readonly sourceRunId: string | null;
  readonly claimedBy: string | null;
}

export interface MemoryChangeBatchResumable {
  readonly batch: MemoryChangeBatch;
  readonly from: MemoryChangeBatchPosition | null;
}

export interface MemoryChangeBatchItem {
  readonly batchId: string;
  readonly ordinal: number;
  readonly memoryId: MemoryId;
  readonly action: MemoryChangeBatchAction;
  readonly beforeRevision: number | null;
  readonly beforeContentRef: string | null;
  readonly beforeStance: string | null;
  readonly afterRevision: number;
  readonly undoneRevision: number | null;
}

export interface MemoryChangeBatchRule {
  readonly batchId: string;
  readonly ruleId: string;
  readonly action: MemoryChangeBatchRuleAction;
  readonly beforeRevision: number;
  readonly beforeStatus: string;
  readonly beforeParameters: unknown;
  readonly afterRevision: number;
  readonly afterParameters: unknown;
  readonly recordedAt: string;
  readonly undoneRevision: number | null;
}

export interface MemoryBatchSourceMessage {
  readonly id: string;
  readonly threadId: ThreadId;
  readonly sequence: number;
  readonly role: "owner" | "agent";
  readonly contentRef: string;
  readonly dataClassification: DataClassification;
  readonly committedAt: string;
}

export interface MemoryCascadeRequest {
  readonly id: number;
  readonly memoryId: MemoryId;
  readonly beforeRevision: number | null;
  readonly beforeContentRef: string | null;
  readonly afterRevision: number;
  readonly trashed: boolean;
  readonly requestedAt: string;
}

export interface MemoryChangeBatchFlagRecord {
  readonly batchId: string;
  readonly memoryId: MemoryId;
  readonly flag: MemoryChangeFlag;
  readonly flaggedAt: string;
}

export interface MemoryChangeBatchScope {
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
}

export interface MemoryCascadeBacklog {
  readonly count: number;
  readonly oldestAt: string | null;
}

export interface MemoryChangeBatchOutcomes {
  readonly completed: number;
  readonly gaveUp: number;
  readonly lastCompletedAt: Readonly<Partial<Record<MemoryChangeBatchKind, string>>>;
}

export interface MemoryChangeBatchStorePort {
  position(
    input: MemoryChangeBatchScope & { readonly kind: MemoryChangeBatchKind },
  ): Promise<MemoryChangeBatchPosition | null>;
  resumable(
    input: MemoryChangeBatchScope & { readonly kind: MemoryChangeBatchKind },
  ): Promise<MemoryChangeBatchResumable | null>;
  sourceMessagesAfter(
    input: MemoryChangeBatchScope & {
      readonly after: MemoryChangeBatchPosition | null;
      readonly limit: number;
    },
  ): Promise<readonly MemoryBatchSourceMessage[]>;
  begin(
    input: MemoryChangeBatchScope & {
      readonly id: string;
      readonly kind: MemoryChangeBatchKind;
      readonly startedAt: string;
      readonly claimedBy: string;
      readonly sourceThreadId?: string;
      readonly sourceRunId?: string;
    },
  ): Promise<MemoryChangeBatch>;
  attachOutput(input: { readonly id: string; readonly outputRef: string }): Promise<void>;
  recordItem(item: Omit<MemoryChangeBatchItem, "undoneRevision">): Promise<void>;
  finish(input: {
    readonly id: string;
    readonly status: Exclude<MemoryChangeBatchStatus, "running">;
    readonly sourceThrough: MemoryChangeBatchPosition | null;
    readonly errorCode: string | null;
    readonly finishedAt: string;
    readonly charged: boolean;
  }): Promise<void>;
  split(input: {
    readonly id: string;
    readonly status: Exclude<MemoryChangeBatchStatus, "running">;
    readonly sourceThrough: MemoryChangeBatchPosition;
    readonly nextId: string;
    readonly nextThrough: MemoryChangeBatchPosition;
    readonly errorCode: string | null;
    readonly finishedAt: string;
  }): Promise<void>;
  read(id: string): Promise<MemoryChangeBatch | undefined>;
  listItems(batchId: string): Promise<readonly MemoryChangeBatchItem[]>;
  list(
    input: MemoryChangeBatchScope & { readonly limit: number },
  ): Promise<readonly MemoryChangeBatch[]>;
  listForRuns(
    input: MemoryChangeBatchScope & { readonly runIds: readonly string[] },
  ): Promise<readonly MemoryChangeBatch[]>;
  markItemUndone(input: {
    readonly batchId: string;
    readonly ordinal: number;
    readonly undoneRevision: number;
  }): Promise<void>;
  markUndone(input: { readonly id: string; readonly undoneAt: string }): Promise<boolean>;
  pendingCascades(
    input: MemoryChangeBatchScope & { readonly limit: number },
  ): Promise<readonly MemoryCascadeRequest[]>;
  cascadeBacklog(input: MemoryChangeBatchScope): Promise<MemoryCascadeBacklog>;
  cascadeRequest(
    input: MemoryChangeBatchScope & { readonly id: number },
  ): Promise<MemoryCascadeRequest | undefined>;
  outcomesSince(
    input: MemoryChangeBatchScope & { readonly since: string },
  ): Promise<MemoryChangeBatchOutcomes>;
  requestCascadeForNew(
    input: MemoryChangeBatchScope & {
      readonly memoryId: MemoryId;
      readonly afterRevision: number;
      readonly requestedAt: string;
    },
  ): Promise<boolean>;
  finishCascade(input: {
    readonly id: number;
    readonly batchId: string | null;
    readonly outcome: "cascaded" | "skipped";
    readonly doneAt: string;
  }): Promise<void>;
  writtenByBatch(input: {
    readonly memoryId: MemoryId;
    readonly revision: number;
  }): Promise<boolean>;
  recordFlag(input: MemoryChangeBatchFlagRecord): Promise<void>;
  listFlags(batchId: string): Promise<readonly MemoryChangeBatchFlagRecord[]>;
  changeRule(input: {
    readonly batchId: string;
    readonly ruleId: string;
    readonly expectedRevision: number;
    readonly action: MemoryChangeBatchRuleAction;
    readonly parameters: Readonly<Record<string, unknown>> | null;
    readonly now: string;
  }): Promise<MemoryChangeBatchRule | undefined>;
  listRules(batchId: string): Promise<readonly MemoryChangeBatchRule[]>;
  undoRule(input: {
    readonly batchId: string;
    readonly ruleId: string;
    readonly now: string;
  }): Promise<boolean>;
}
