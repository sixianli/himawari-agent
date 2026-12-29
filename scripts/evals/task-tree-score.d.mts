export declare const TASK_TREE_SUMMARY_SCHEMA: "himawari-task-tree-summary.v1";
export declare const EVAL_RESULT_SCHEMA: "himawari-eval-result.v1";
export declare const TASK_TREE_KINDS: readonly string[];
export declare const WORKLOAD_KINDS: readonly string[];
export declare const DEFAULT_METRIC: string;

export interface TaskTreeQuestion {
  readonly id: string;
  readonly kind: string;
  readonly message: string;
  readonly stop?: { readonly afterOpened: number; readonly say: string };
  readonly expect: {
    readonly minOpened?: number;
    readonly maxOpened?: number;
    readonly minToolCallsBeforeSplit?: number;
    readonly maxOrphansAfterStop?: number;
    readonly maxStoppedMs?: number;
    readonly allStopped?: boolean;
    readonly maxMainModelCalls?: number;
    readonly minMainToolCalls?: number;
    readonly judge?: readonly string[];
  };
}

export declare function questionSha256(question: TaskTreeQuestion): string;
export declare function datasetProblems(dataset: unknown): string[];
export declare function metricName(dataset: unknown): string;
export declare function scoreQuestion(
  question: TaskTreeQuestion,
  summary: unknown,
): { ok: boolean; reasons: string[] };
export declare function scoreRound(
  questions: readonly TaskTreeQuestion[],
  summaries: ReadonlyMap<string, unknown>,
  metric?: string,
): {
  result: {
    schema: "himawari-eval-result.v1";
    metric: { name: string; value: number; higherIsBetter: boolean };
    questions: { id: string; sha256: string; ok: boolean }[];
  };
  reasons: Record<string, string[]>;
};
export declare function settleState(counts: {
  readonly unfinishedRuns: number;
  readonly awaitingApprovalRuns: number;
  readonly pendingInbox: number;
}): "busy" | "quiet" | "waiting_owner";
