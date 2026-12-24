import type { DataClassification } from "./common.js";
import type { OwnerRuleScope } from "./owner-rules.js";

export type SubthreadStatus = "open" | "returned" | "stopped";
export const SUBTHREAD_STARTERS = Object.freeze(["owner", "self"] as const);
export type SubthreadStarter = (typeof SUBTHREAD_STARTERS)[number];

const MAIN_LAYER = 1;

export function subthreadLayer(subthread: Pick<SubthreadRecord, "depth">): number {
  return MAIN_LAYER + subthread.depth;
}

export const THREAD_TASK_STATUSES = Object.freeze([
  "pending",
  "in_progress",
  "completed",
  "deleted",
] as const);

export type ThreadTaskStatus = (typeof THREAD_TASK_STATUSES)[number];

export interface SubthreadHandOver {
  readonly outcome: string | null;
  readonly silenceRef: string | null;
}

export interface SubthreadRecord {
  readonly threadId: string;
  readonly parentThreadId: string;
  readonly rootThreadId: string;
  readonly depth: number;
  readonly maxLayers: number;
  readonly matter: string;
  readonly openKey: string;
  readonly openedByRunId: string;
  readonly openedByToolCallId: string | null;
  readonly briefRef: string;
  readonly resultRef: string | null;
  readonly classification: DataClassification;
  readonly status: SubthreadStatus;
  readonly stuckAt: string | null;
  readonly progressRef: string | null;
  readonly progressAt: string | null;
  readonly askedAt: string | null;
  readonly budgetMicros: number | null;
  readonly budgetHitAt: string | null;
  readonly title: string | null;
  readonly startedBy: SubthreadStarter;
  readonly basisRef: string | null;
  readonly approvalRunId: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface TaskTreeRunFact {
  readonly runId: string;
  readonly threadId: string;
  readonly status: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly spentMicros: number;
}

export interface TaskTreeUsageFact {
  readonly runId: string;
  readonly invocationId: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly occurredAt: string;
}

export interface UntitledRoundRecord {
  readonly runId: string;
  readonly contentRef: string;
  readonly classification: DataClassification;
}

export interface RoundSummaryRecord {
  readonly runId: string;
  readonly titleRef: string | null;
  readonly subthreadCount: number;
}

export interface TaskTreeRoundRunFact {
  readonly runId: string;
  readonly status: string;
  readonly createdAt: string;
  readonly causedBy: readonly string[];
}

export interface TaskTreeFacts {
  readonly mainRun: TaskTreeRunFact | undefined;
  readonly nodes: readonly SubthreadRecord[];
  readonly runs: readonly TaskTreeRunFact[];
  readonly usage: readonly TaskTreeUsageFact[];
  readonly followUpRuns: readonly TaskTreeRoundRunFact[];
  readonly followUpNodes: readonly SubthreadRecord[];
}

export type SubthreadTimerStatus = "active" | "paused" | "cancelled" | "finished";
export type SubthreadTimerCreator = "owner" | "agreed" | "self";

export interface SubthreadTimerRecord {
  readonly id: string;
  readonly threadId: string;
  readonly schedule: Readonly<Record<string, unknown>>;
  readonly taskRef: string;
  readonly ownerWordsRef: string | null;
  readonly createdBy: SubthreadTimerCreator;
  readonly status: SubthreadTimerStatus;
  readonly nextAt: string | null;
  readonly lastScheduledAt: string | null;
  readonly runCount: number;
  readonly runBudgetMicros: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export type ConditionTaskStatus = "waiting" | "done" | "stopped" | "expired";
export type ConditionTaskRepeat = "once" | "every";

export interface ConditionTaskRecord {
  readonly id: string;
  readonly threadId: string;
  readonly title: string;
  readonly conditionRef: string;
  readonly actionRef: string;
  readonly ownerWordsRef: string | null;
  readonly repeat: ConditionTaskRepeat;
  readonly createdBy: SubthreadTimerCreator;
  readonly timerId: string | null;
  readonly status: ConditionTaskStatus;
  readonly expiresAt: string | null;
  readonly lastCheckedAt: string | null;
  readonly metCount: number;
  readonly lastMetAt: string | null;
  readonly lastMetRef: string | null;
  readonly revision: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface SubthreadExchangeRecord {
  readonly id: string;
  readonly threadId: string;
  readonly direction: string;
  readonly kind: string;
  readonly textRef: string;
  readonly createdAt: string;
}

export type ResultGoneReason = "stopped" | "returned" | "stuck";

export interface ResultEntryRecord {
  readonly writerThreadId: string;
  readonly name: string;
  readonly version: number;
  readonly summaryRef: string;
  readonly bodyRef: string;
  readonly classification: DataClassification;
  readonly externalContent: boolean;
  readonly createdAt: string;
}

export interface ResultNoticeRecord {
  readonly id: string;
  readonly receiverThreadId: string;
  readonly kind: "ready" | "gone" | "changed";
  readonly writerThreadId: string;
  readonly name: string;
  readonly version: number | null;
  readonly reason: ResultGoneReason | null;
  readonly externalContent: boolean;
  readonly createdAt: string;
}

export type ResultRecordOutcome =
  | { readonly outcome: "recorded"; readonly entry: ResultEntryRecord }
  | { readonly outcome: "closed" }
  | { readonly outcome: "too_many_names" }
  | { readonly outcome: "too_many_versions" };

export type ResultWaitOutcome =
  | { readonly outcome: "available"; readonly version: number }
  | { readonly outcome: "gone"; readonly reason: ResultGoneReason }
  | { readonly outcome: "waiting" }
  | { readonly outcome: "other_matter" }
  | { readonly outcome: "cycle" };

export interface ThreadTaskRecord {
  readonly threadId: string;
  readonly number: number;
  readonly status: ThreadTaskStatus;
  readonly blockedBy: readonly number[];
  readonly assigneeThreadId: string | null;
  readonly contentRef: string;
  readonly classification: DataClassification;
  readonly revision: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ThreadTaskChangeRecord {
  readonly threadId: string;
  readonly number: number;
  readonly revision: number;
  readonly runId: string | null;
  readonly contentRef: string;
  readonly classification: DataClassification;
  readonly changedAt: string;
}

export interface ThreadTaskWrite {
  readonly status: ThreadTaskStatus;
  readonly blockedBy: readonly number[];
  readonly assigneeThreadId: string | null;
  readonly contentRef: string;
  readonly classification: DataClassification;
}

export type ThreadTaskChangeOutcome =
  | { readonly outcome: "changed"; readonly task: ThreadTaskRecord }
  | { readonly outcome: "missing" }
  | { readonly outcome: "stale"; readonly task: ThreadTaskRecord }
  | { readonly outcome: "cycle" }
  | { readonly outcome: "unknown_dependency" };

export interface SubthreadStorePort {
  open(
    input: OwnerRuleScope & {
      readonly threadId: string;
      readonly parentThreadId: string;
      readonly maxLayers: number;
      readonly matter: string;
      readonly title?: string;
      readonly openKey: string;
      readonly openedByRunId: string;
      readonly openedByToolCallId?: string;
      readonly startedBy?: SubthreadStarter;
      readonly basisRef?: string;
      readonly briefRef: string;
      readonly classification: DataClassification;
      readonly now: string;
    },
  ): Promise<{ readonly subthread: SubthreadRecord; readonly created: boolean }>;
  read(input: OwnerRuleScope & { readonly threadId: string }): Promise<SubthreadRecord | undefined>;
  readByOpenKey(
    input: OwnerRuleScope & { readonly openKey: string },
  ): Promise<SubthreadRecord | undefined>;
  list(
    input: OwnerRuleScope & { readonly parentThreadId: string },
  ): Promise<readonly SubthreadRecord[]>;
  settle(
    input: OwnerRuleScope & {
      readonly threadId: string;
      readonly to: "returned" | "stopped";
      readonly resultRef: string | null;
      readonly now: string;
    },
  ): Promise<SubthreadRecord | undefined>;
  stopTree(
    input: OwnerRuleScope & { readonly threadId: string; readonly now: string },
  ): Promise<readonly SubthreadRecord[]>;
  countAsOwners(
    input: OwnerRuleScope & { readonly threadId: string; readonly now: string },
  ): Promise<void>;
  reopen(
    input: OwnerRuleScope & { readonly threadId: string; readonly now: string },
  ): Promise<SubthreadRecord | undefined>;
  createTask(
    input: OwnerRuleScope & {
      readonly threadId: string;
      readonly task: ThreadTaskWrite;
      readonly runId: string | null;
      readonly now: string;
    },
  ): Promise<ThreadTaskChangeOutcome>;
  updateTask(
    input: OwnerRuleScope & {
      readonly threadId: string;
      readonly number: number;
      readonly expectedRevision: number;
      readonly task: ThreadTaskWrite;
      readonly blocks: readonly number[];
      readonly runId: string | null;
      readonly now: string;
    },
  ): Promise<ThreadTaskChangeOutcome>;
  listTasks(
    input: OwnerRuleScope & { readonly threadId: string },
  ): Promise<readonly ThreadTaskRecord[]>;
  listTaskChanges(
    input: OwnerRuleScope & { readonly threadId: string; readonly limit: number },
  ): Promise<readonly ThreadTaskChangeRecord[]>;
  noteActivity(
    input: OwnerRuleScope & {
      readonly threadId: string;
      readonly progressRef?: string;
      readonly asked?: boolean;
      readonly budgetMicros?: number;
      readonly budgetHit?: boolean;
      readonly approvalRunId?: string | null;
      readonly now: string;
    },
  ): Promise<SubthreadRecord | undefined>;
  listWaiting(
    input: OwnerRuleScope & { readonly parentThreadId: string },
  ): Promise<readonly string[]>;
  listQueued(
    input: OwnerRuleScope & { readonly parentThreadId: string },
  ): Promise<readonly string[]>;
  listOwnUnread(
    input: OwnerRuleScope & { readonly parentThreadId: string },
  ): Promise<readonly SubthreadRecord[]>;
  lastHandedToMain(
    input: OwnerRuleScope & { readonly threadId: string },
  ): Promise<SubthreadHandOver | undefined>;
  spentMicros(input: OwnerRuleScope & { readonly threadId: string }): Promise<number>;
  branchSpentMicros(input: OwnerRuleScope & { readonly threadId: string }): Promise<number>;
  listOrphans(input: OwnerRuleScope): Promise<readonly string[]>;
  taskTreeFacts(input: OwnerRuleScope & { readonly runId: string }): Promise<TaskTreeFacts>;
  recordRoundTitle(
    input: OwnerRuleScope & {
      readonly runId: string;
      readonly threadId: string;
      readonly titleRef: string;
      readonly now: string;
    },
  ): Promise<void>;
  untitledRounds(
    input: OwnerRuleScope & { readonly threadId: string; readonly limit: number },
  ): Promise<readonly UntitledRoundRecord[]>;
  roundSummaries(
    input: OwnerRuleScope & { readonly runIds: readonly string[] },
  ): Promise<readonly RoundSummaryRecord[]>;
  recordExchange(
    input: OwnerRuleScope & {
      readonly id: string;
      readonly threadId: string;
      readonly direction: string;
      readonly kind: string;
      readonly textRef: string;
      readonly now: string;
    },
  ): Promise<void>;
  listExchanges(
    input: OwnerRuleScope & { readonly threadId: string; readonly limit: number },
  ): Promise<readonly SubthreadExchangeRecord[]>;
  listAwaitingApproval(input: OwnerRuleScope): Promise<readonly SubthreadRecord[]>;
  createTimer(
    input: OwnerRuleScope & {
      readonly id: string;
      readonly threadId: string;
      readonly schedule: Readonly<Record<string, unknown>>;
      readonly taskRef: string;
      readonly ownerWordsRef: string | null;
      readonly createdBy: SubthreadTimerCreator;
      readonly nextAt: string | null;
      readonly runBudgetMicros: number;
      readonly now: string;
    },
  ): Promise<SubthreadTimerRecord>;
  readTimer(
    input: OwnerRuleScope & { readonly id: string },
  ): Promise<SubthreadTimerRecord | undefined>;
  listTimers(
    input: OwnerRuleScope & { readonly limit: number },
  ): Promise<readonly SubthreadTimerRecord[]>;
  listActiveTimers(input: OwnerRuleScope): Promise<readonly SubthreadTimerRecord[]>;
  listDueTimers(
    input: OwnerRuleScope & { readonly now: string; readonly limit: number },
  ): Promise<readonly SubthreadTimerRecord[]>;
  advanceTimer(
    input: OwnerRuleScope & {
      readonly id: string;
      readonly scheduledAt: string | null;
      readonly nextAt: string | null;
      readonly finished: boolean;
      readonly now: string;
    },
  ): Promise<SubthreadTimerRecord | undefined>;
  setTimerStatus(
    input: OwnerRuleScope & {
      readonly id: string;
      readonly from: readonly SubthreadTimerStatus[];
      readonly to: SubthreadTimerStatus;
      readonly nextAt?: string | null;
      readonly now: string;
    },
  ): Promise<SubthreadTimerRecord | undefined>;
  createCondition(
    input: OwnerRuleScope & {
      readonly id: string;
      readonly threadId: string;
      readonly title: string;
      readonly conditionRef: string;
      readonly actionRef: string;
      readonly ownerWordsRef: string | null;
      readonly repeat: ConditionTaskRepeat;
      readonly createdBy: SubthreadTimerCreator;
      readonly timerId: string | null;
      readonly expiresAt: string | null;
      readonly now: string;
    },
  ): Promise<ConditionTaskRecord>;
  readCondition(
    input: OwnerRuleScope & { readonly id: string },
  ): Promise<ConditionTaskRecord | undefined>;
  listConditions(
    input: OwnerRuleScope & {
      readonly statuses: readonly ConditionTaskStatus[];
      readonly limit: number;
    },
  ): Promise<readonly ConditionTaskRecord[]>;
  changeCondition(
    input: OwnerRuleScope & {
      readonly id: string;
      readonly revision: number;
      readonly title?: string;
      readonly conditionRef?: string;
      readonly actionRef?: string;
      readonly expiresAt?: string | null;
      readonly status?: ConditionTaskStatus;
      readonly met?: { readonly ref: string };
      readonly now: string;
    },
  ): Promise<ConditionTaskRecord | undefined>;
  noteConditionsChecked(
    input: OwnerRuleScope & { readonly ids: readonly string[]; readonly now: string },
  ): Promise<void>;
  markStuck(
    input: OwnerRuleScope & {
      readonly threadId: string;
      readonly stuck: boolean;
      readonly now: string;
    },
  ): Promise<SubthreadRecord | undefined>;
  recordResult(
    input: OwnerRuleScope & {
      readonly writerThreadId: string;
      readonly name: string;
      readonly summaryRef: string;
      readonly bodyRef: string;
      readonly classification: DataClassification;
      readonly externalContent: boolean;
      readonly maxNames: number;
      readonly maxVersions: number;
      readonly now: string;
    },
  ): Promise<ResultRecordOutcome>;
  listResults(
    input: OwnerRuleScope & {
      readonly parentThreadId: string;
      readonly matter: string;
      readonly writerThreadId: string | null;
    },
  ): Promise<readonly ResultEntryRecord[]>;
  readResult(
    input: OwnerRuleScope & {
      readonly readerThreadId: string;
      readonly writerThreadId: string;
      readonly name: string;
      readonly now: string;
    },
  ): Promise<ResultEntryRecord | undefined>;
  waitResult(
    input: OwnerRuleScope & {
      readonly waitId: string;
      readonly waiterThreadId: string;
      readonly writerThreadId: string;
      readonly name: string;
      readonly now: string;
    },
  ): Promise<ResultWaitOutcome>;
  listResultNotices(
    input: OwnerRuleScope & { readonly limit: number },
  ): Promise<readonly ResultNoticeRecord[]>;
  deleteResultNotice(input: OwnerRuleScope & { readonly id: string }): Promise<void>;
}
