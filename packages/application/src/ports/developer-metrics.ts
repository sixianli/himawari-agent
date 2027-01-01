import type { ModelInvocationPricing } from "./model-invocation.js";
import type { ModelRequestPart, ModelToolLoading, ModelUsagePurpose } from "./model-usage.js";
import type { OwnerSkillSource } from "./owner-skills.js";
import type { RunEndingGap, RunEndingKind } from "./run-endings.js";
import type { SkillTrialState } from "./skill-trials.js";

export interface ServiceReleaseStart {
  readonly ownerId: string;
  readonly agentId: string;
  readonly release: string;
  readonly startedAt: string;
}

export interface OwnerRunStop {
  readonly ownerId: string;
  readonly agentId: string;
  readonly runId: string;
  readonly stoppedAt: string;
}

export const MACHINE_SAMPLE_RETENTION_DAYS = 30;

export interface MachineSample {
  readonly ownerId: string;
  readonly agentId: string;
  readonly minute: string;
  readonly processStartedAt: string;
  readonly release: string | null;
  readonly cpuPermille: number | null;
  readonly memoryUsedBytes: number;
  readonly memoryTotalBytes: number;
  readonly serviceMemoryBytes: number;
  readonly diskFreeBytes: number | null;
  readonly diskTotalBytes: number | null;
  readonly databaseBytes: number | null;
  readonly networkReceivedBytes: number | null;
  readonly networkSentBytes: number | null;
}

export interface ServiceProcessStop {
  readonly ownerId: string;
  readonly agentId: string;
  readonly processStartedAt: string;
  readonly stoppedAt: string;
}

export interface MachineSampleExpiry {
  readonly ownerId: string;
  readonly agentId: string;
  readonly before: string;
}

export const APP_REPORT_ENTRY_KINDS = [
  "crash",
  "hang",
  "server_unreachable",
  "launch_to_usable",
] as const;

export interface AppReport {
  readonly ownerId: string;
  readonly agentId: string;
  readonly receivedAt: string;
  readonly platform: "ios" | "macos";
  readonly appVersion: string;
  readonly appBuild: string;
  readonly osVersion: string;
  readonly entries: readonly {
    readonly entryId: string;
    readonly kind: (typeof APP_REPORT_ENTRY_KINDS)[number];
    readonly occurredAt: string;
    readonly durationMs: number | null;
    readonly callStack?: string | null;
  }[];
}

export const APP_SCROLL_SOURCES = ["metrickit", "app"] as const;

export interface AppScrollReport {
  readonly ownerId: string;
  readonly agentId: string;
  readonly receivedAt: string;
  readonly platform: "ios" | "macos";
  readonly appVersion: string;
  readonly appBuild: string;
  readonly osVersion: string;
  readonly entries: readonly {
    readonly entryId: string;
    readonly source: (typeof APP_SCROLL_SOURCES)[number];
    readonly screen: string | null;
    readonly periodStart: string;
    readonly periodEnd: string;
    readonly scrollMs: number | null;
    readonly hitchMs: number | null;
    readonly hitchRatioMsPerS: number;
  }[];
}

export interface DeveloperFactsInput {
  readonly ownerId: string;
  readonly agentId: string;
  readonly since: string;
  readonly until: string;
  readonly spendSince: string;
  readonly actionsSince: string;
}

export interface DeveloperRunEnding {
  readonly kind: RunEndingKind;
  readonly stepsSucceeded: number;
  readonly stepsFailed: number;
  readonly waiting: number;
  readonly wentOn: number;
  readonly wouldGoOn: boolean;
  readonly firstGap: RunEndingGap | null;
}

export interface DeveloperRunFact {
  readonly id: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly status: string;
  readonly source: string;
  readonly firstTextAt: string | null;
  readonly startedAt: string | null;
  readonly waitedForOthers: boolean;
  readonly toolCalls: number;
  readonly toolFailures: number;
  readonly stopped: boolean;
  readonly denied: number;
  readonly failureCode: string | null;
  readonly questionRef: string | null;
  readonly subthreadTitle: string | null;
  readonly ending: DeveloperRunEnding | null;
}

export interface DeveloperCallFact {
  readonly runId: string;
  readonly invocationId: string;
  readonly occurredAt: string;
  readonly purpose: string;
  readonly provider: string;
  readonly model: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  readonly cacheWrite5mTokens: number | null;
  readonly cacheWrite1hTokens: number | null;
  readonly cacheReported: boolean;
  readonly shapeRecorded: boolean;
  readonly comparedInvocationId: string | null;
  readonly missCause: string | null;
  readonly missedTokens: number | null;
  readonly inputPrice: number | null;
  readonly cacheReadPrice: number | null;
  readonly cacheWritePrice: number | null;
}

export interface DeveloperInvocationFact {
  readonly runId: string;
  readonly invocationId: string;
  readonly endedAt: string | null;
  readonly startedAt: string;
  readonly status: string;
  readonly reasonCode: string | null;
  readonly firstChunkAt: string | null;
}

export const LOOK_DRAWING_SPEND = "look-drawing";
export const CACHE_KEEPALIVE_SPEND = "cache-keepalive" satisfies ModelUsagePurpose;

export interface DeveloperSpendPricing extends ModelInvocationPricing {
  readonly model: string;
}

export interface DeveloperSpendFact {
  readonly at: string;
  readonly costMicros: number;
  readonly confirmed: boolean;
  readonly source: string | null;
  readonly runId: string | null;
  readonly model: string;
  readonly pricedAs: DeveloperSpendPricing | null;
}

export interface DeveloperAppReportFact {
  readonly entryId: string;
  readonly kind: string;
  readonly occurredAt: string;
  readonly durationMs: number | null;
  readonly platform: "ios" | "macos";
  readonly appVersion: string;
  readonly appBuild: string;
  readonly callStack: string | null;
}

export interface DeveloperAppScrollFact {
  readonly source: (typeof APP_SCROLL_SOURCES)[number];
  readonly screen: string | null;
  readonly periodStart: string;
  readonly periodEnd: string;
  readonly scrollMs: number | null;
  readonly hitchMs: number | null;
  readonly hitchRatioMsPerS: number;
  readonly platform: "ios" | "macos";
  readonly appVersion: string;
  readonly appBuild: string;
}

export interface DeveloperToolFact {
  readonly runId: string;
  readonly toolCallId: string;
  readonly tool: string;
  readonly outcome: string;
  readonly errorCode: string | null;
  readonly durationMs: number | null;
  readonly occurredAt: string;
}

export interface DeveloperProcessFact {
  readonly startedAt: string;
  readonly release: string | null;
  readonly lastSampleAt: string | null;
  readonly stoppedAt: string | null;
}

export interface DeveloperMemoryRunFact {
  readonly id: string;
  readonly status: "running" | "completed" | "failed" | "gave_up";
  readonly attempts: number;
  readonly chargedAttempts: number;
  readonly errorCode: string | null;
  readonly startedAt: string;
  readonly finishedAt: string | null;
  readonly fromAt: string | null;
  readonly throughAt: string | null;
  readonly messages: number;
}

export interface DeveloperSkippedMessageFact {
  readonly batchId: string;
  readonly threadId: string;
  readonly messageId: string;
  readonly sentAt: string;
  readonly gaveUpAt: string | null;
  readonly chargedAttempts: number;
  readonly errorCode: string | null;
}

export interface DeveloperWakeFact {
  readonly id: string;
  readonly kind: string;
  readonly runId: string | null;
  readonly status: string;
  readonly outcome: string | null;
  readonly reasonCode: string | null;
  readonly createdAt: string;
}

export interface DeveloperActionFact {
  readonly id: string;
  readonly runId: string;
  readonly tool: string;
  readonly capabilityRef: string;
  readonly detail: string;
  readonly title: string | null;
  readonly state: string;
  readonly basis: string | null;
  readonly errorCode: string | null;
  readonly undoOf: string | null;
  readonly createdAt: string;
}

export interface DeveloperJobFact {
  readonly threadId: string;
  readonly openedByRunId: string;
  readonly title: string | null;
  readonly briefRef: string;
  readonly status: string;
  readonly stuck: boolean;
  readonly waitingApproval: boolean;
  readonly overBudget: boolean;
  readonly lastRunStatus: string | null;
  readonly lastRunId: string | null;
  readonly runs: number;
  readonly cutOffRuns: number;
  readonly workedMs: number;
  readonly costMicros: number;
  readonly createdAt: string;
}

export interface DeveloperUsageFacts {
  readonly wakes: readonly DeveloperWakeFact[];
  readonly stuckWakes: readonly DeveloperWakeFact[];
  readonly nextReview: { readonly dueAt: string; readonly status: string } | null;
  readonly missed: readonly { readonly runId: string; readonly at: string }[];
  readonly actions: readonly DeveloperActionFact[];
  readonly jobs: readonly DeveloperJobFact[];
  readonly lastWakeAt: string | null;
  readonly lastActions: readonly {
    readonly capabilityRef: string;
    readonly runId: string;
    readonly at: string;
  }[];
  readonly lastJobAt: string | null;
  readonly undoneMemoryBatches: readonly {
    readonly id: string;
    readonly kind: string;
    readonly undoneAt: string;
    readonly runId: string | null;
  }[];
  readonly reconnects: readonly { readonly name: string; readonly since: string }[];
  readonly proposals: readonly {
    readonly runId: string;
    readonly createdAt: string;
    readonly outcome: string | null;
  }[];
  readonly skillTrials: readonly {
    readonly name: string;
    readonly source: OwnerSkillSource;
    readonly state: SkillTrialState;
    readonly createdAt: string;
    readonly runId: string;
    readonly spentMicros: number;
  }[];
}

export interface DeveloperMachineInput {
  readonly ownerId: string;
  readonly agentId: string;
  readonly since: string;
  readonly until: string;
  readonly bucketMinutes: number;
}

export interface DeveloperMachineBucket {
  readonly at: string;
  readonly cpuPermille: number | null;
  readonly serviceMemoryBytes: number | null;
  readonly diskFreeBytes: number | null;
  readonly databaseBytes: number | null;
  readonly networkBytesPerSecond: number | null;
}

export interface DeveloperMachine {
  readonly firstMinute: string | null;
  readonly sampledMinutes: number;
  readonly memoryTotalBytes: number | null;
  readonly diskTotalBytes: number | null;
  readonly buckets: readonly DeveloperMachineBucket[];
}

export interface DeveloperFacts {
  readonly usage: DeveloperUsageFacts;
  readonly runs: readonly DeveloperRunFact[];
  readonly calls: readonly DeveloperCallFact[];
  readonly invocations: readonly DeveloperInvocationFact[];
  readonly tools: readonly DeveloperToolFact[];
  readonly spend: readonly DeveloperSpendFact[];
  readonly releases: readonly { readonly release: string; readonly startedAt: string }[];
  readonly appReports: readonly DeveloperAppReportFact[];
  readonly appScrolls: readonly DeveloperAppScrollFact[];
  readonly processes: readonly DeveloperProcessFact[];
  readonly memoryRuns: readonly DeveloperMemoryRunFact[];
  readonly skippedMessages: readonly DeveloperSkippedMessageFact[];
  readonly recordingStarts: {
    readonly ownerStops: string | null;
    readonly toolCalls: string | null;
  };
}

export interface DeveloperRunInput {
  readonly ownerId: string;
  readonly agentId: string;
  readonly runId: string;
}

export interface DeveloperRunCall {
  readonly invocationId: string;
  readonly purpose: string | null;
  readonly provider: string;
  readonly model: string;
  readonly status: string;
  readonly reasonCode: string | null;
  readonly startedAt: string;
  readonly endedAt: string | null;
  readonly firstChunkAt: string | null;
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
  readonly cacheReadTokens: number | null;
  readonly costMicros: number | null;
  readonly parts: readonly ModelRequestPart[] | null;
  readonly toolLoading: ModelToolLoading | null;
}

export interface DeveloperSizeSample {
  readonly provider: string;
  readonly model: string;
  readonly inputTokens: number;
  readonly definitionWeight: number;
  readonly otherWeight: number;
}

export interface DeveloperRunTool {
  readonly toolCallId: string;
  readonly tool: string;
  readonly outcome: string;
  readonly errorCode: string | null;
  readonly durationMs: number | null;
  readonly occurredAt: string;
}

export interface DeveloperRunApproval {
  readonly status: string;
  readonly requestedAt: string;
  readonly decidedAt: string | null;
}

export interface DeveloperRunEvent {
  readonly eventType: string;
  readonly occurredAt: string;
}

export interface DeveloperRunDetail {
  readonly id: string;
  readonly createdAt: string;
  readonly startedAt: string | null;
  readonly waitedFor: { readonly runId: string; readonly wordsRef: string | null } | null;
  readonly updatedAt: string;
  readonly answerRef: string | null;
  readonly calls: readonly DeveloperRunCall[];
  readonly tools: readonly DeveloperRunTool[];
  readonly approvals: readonly DeveloperRunApproval[];
  readonly events: readonly DeveloperRunEvent[];
  readonly summariesFirstSeen: readonly { readonly digest: string; readonly at: string }[];
  readonly sizeSamples: readonly DeveloperSizeSample[];
  readonly toolRuns: Readonly<Record<string, number>>;
}

export interface RunStepDurationInput {
  readonly ownerId: string;
  readonly agentId: string;
  readonly since: string;
  readonly until: string;
  readonly quantile: number;
}

export interface RunStepDuration {
  readonly samples: number;
  readonly quantileMs: number | null;
}

export interface DeveloperMetricsPort {
  readFacts(input: DeveloperFactsInput): Promise<DeveloperFacts>;
  readStepDuration(input: RunStepDurationInput): Promise<RunStepDuration>;
  readRun(input: DeveloperRunInput): Promise<DeveloperRunDetail | null>;
  readMachine(input: DeveloperMachineInput): Promise<DeveloperMachine>;
  recordReleaseStart(input: ServiceReleaseStart): Promise<void>;
  recordOwnerStop(input: OwnerRunStop): Promise<void>;
  recordMachineSample(input: MachineSample): Promise<void>;
  recordServiceStop(input: ServiceProcessStop): Promise<void>;
  forgetMachineSamples(input: MachineSampleExpiry): Promise<number>;
  recordAppReport(input: AppReport): Promise<number>;
  recordAppScroll(input: AppScrollReport): Promise<number>;
}
