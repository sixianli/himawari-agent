export interface DeveloperMetricsInput {
  readonly ownerId: string;
  readonly agentId: string;
  readonly since: string;
  readonly until: string;
  readonly stuckBefore: string;
}

export interface DeveloperMetricsSample {
  readonly ownerCount: number;
  readonly activeOwnerCount: number;
  readonly stuckRuns: number;
  readonly runs: readonly {
    readonly source: string;
    readonly status: string;
    readonly createdAt: string;
    readonly durationMs: number | null;
  }[];
  readonly runsTruncated: boolean;
  readonly approvals: readonly {
    readonly status: string;
    readonly count: number;
    readonly responseMs: readonly number[];
  }[];
  readonly modelUsage: readonly {
    readonly provider: string;
    readonly model: string;
    readonly purpose: string;
    readonly calls: number;
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly cacheReadTokens: number;
    readonly cacheWriteTokens: number;
    readonly cacheReportedCalls: number;
    readonly cacheReportedInputTokens: number;
  }[];
  readonly actions: readonly {
    readonly tool: string;
    readonly state: string;
    readonly undo: string;
    readonly count: number;
  }[];
  readonly proposals: readonly {
    readonly outcome: string | null;
    readonly rating: string | null;
    readonly count: number;
  }[];
  readonly conditionTasks: readonly {
    readonly status: string;
    readonly createdBy: string;
    readonly count: number;
    readonly metCount: number;
  }[];
  readonly memoryBatches: readonly {
    readonly kind: string;
    readonly status: string;
    readonly undone: boolean;
    readonly count: number;
    readonly created: number;
    readonly updated: number;
    readonly trashed: number;
  }[];
  readonly activeMemories: number;
  readonly memoryChanges: readonly {
    readonly kind: string;
    readonly count: number;
  }[];
  readonly retiredMemories: number;
  readonly toolCalls: readonly {
    readonly tool: string;
    readonly outcome: string;
    readonly count: number;
    readonly durationsMs: readonly number[];
  }[];
  readonly firstTextMs: readonly number[];
  readonly toolCallsPerFinishedRun: readonly number[];
  readonly ownerStops: {
    readonly finishedRuns: number;
    readonly stopped: number;
  };
  readonly cacheHours: readonly {
    readonly hour: string;
    readonly provider: string;
    readonly model: string;
    readonly calls: number;
    readonly inputTokens: number;
    readonly cacheReadTokens: number;
  }[];
  readonly cacheUnreportedCalls: number;
  readonly cacheMisses: readonly {
    readonly release: string | null;
    readonly cause: string;
    readonly count: number;
    readonly missedTokens: number;
  }[];
  readonly releases: readonly {
    readonly release: string;
    readonly startedAt: string;
  }[];
  readonly cacheByRelease: readonly {
    readonly release: string;
    readonly calls: number;
    readonly inputTokens: number;
    readonly cacheReadTokens: number;
  }[];
}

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
  }[];
}

export interface DeveloperMetricsPort {
  read(input: DeveloperMetricsInput): Promise<DeveloperMetricsSample>;
  recordReleaseStart(input: ServiceReleaseStart): Promise<void>;
  recordOwnerStop(input: OwnerRunStop): Promise<void>;
  recordMachineSample(input: MachineSample): Promise<void>;
  recordServiceStop(input: ServiceProcessStop): Promise<void>;
  forgetMachineSamples(input: MachineSampleExpiry): Promise<number>;
  recordAppReport(input: AppReport): Promise<number>;
}
