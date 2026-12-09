import {
  type SubthreadRecord,
  subthreadLayer,
  type TaskTreeFacts,
  type TaskTreeRunFact,
  type TaskTreeUsageFact,
} from "@himawari-agent/application";

export const TASK_TREE_SUMMARY_SCHEMA = "himawari-task-tree-summary.v1";

const FINISHED_RUN_STATUSES: readonly string[] = ["completed", "failed", "cancelled"];
const OPEN_TOOL = "subthread_open";
const TOO_DEEP = "TOO_DEEP";

export interface TaskTreeToolEvent {
  readonly runId: string;
  readonly sequence: number;
  readonly occurredAt: string;
  readonly kind: "intent" | "result";
  readonly toolName: string;
  readonly isError: boolean;
  readonly result: unknown;
}

export interface TaskTreeSpend {
  readonly costMicros: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
}

export interface TaskTreeSummary {
  readonly schema: typeof TASK_TREE_SUMMARY_SCHEMA;
  readonly runId: string;
  readonly subthreads: readonly {
    readonly subthreadId: string;
    readonly parentSubthreadId: string | null;
    readonly layer: number;
    readonly brief: string | null;
    readonly result: string | null;
    readonly status: string;
  }[];
  readonly opened: number;
  readonly deepestLayer: number | null;
  readonly tooDeepRefusals: number;
  readonly beforeFirstSplit: {
    readonly toolCalls: number;
    readonly contextTokens: number | null;
  } | null;
  readonly contextGrowthTokens: number | null;
  readonly main: {
    readonly modelCalls: number;
    readonly toolCalls: number;
  };
  readonly spend: {
    readonly main: TaskTreeSpend;
    readonly subthreads: TaskTreeSpend;
  };
  readonly stop: {
    readonly orphans: number;
    readonly stoppedMs: number;
  } | null;
}

function spend(
  runs: readonly TaskTreeRunFact[],
  usage: readonly TaskTreeUsageFact[],
): TaskTreeSpend {
  const ids = new Set(runs.map((run) => run.runId));
  const own = usage.filter((item) => ids.has(item.runId));
  return {
    costMicros: runs.reduce((sum, run) => sum + run.spentMicros, 0),
    inputTokens: own.reduce((sum, item) => sum + item.inputTokens, 0),
    outputTokens: own.reduce((sum, item) => sum + item.outputTokens, 0),
  };
}

function millis(at: string): number {
  return Date.parse(at);
}

function stopOf(
  nodes: readonly SubthreadRecord[],
  runs: readonly TaskTreeRunFact[],
): TaskTreeSummary["stop"] {
  const stopped = nodes.filter((node) => node.status === "stopped");
  if (stopped.length === 0) return null;
  const byId = new Map(nodes.map((node) => [node.threadId, node]));
  const closedAbove = (node: SubthreadRecord): boolean => {
    let parent = byId.get(node.parentThreadId);
    const seen = new Set([node.threadId]);
    while (parent && !seen.has(parent.threadId)) {
      if (parent.status !== "open") return true;
      seen.add(parent.threadId);
      parent = byId.get(parent.parentThreadId);
    }
    return false;
  };
  const running = (node: SubthreadRecord) =>
    runs.some(
      (run) => run.threadId === node.threadId && !FINISHED_RUN_STATUSES.includes(run.status),
    );
  const orphans = nodes.filter(
    (node) =>
      (node.status === "open" && closedAbove(node)) || (node.status === "stopped" && running(node)),
  ).length;
  const stoppedAt = Math.min(...stopped.map((node) => millis(node.updatedAt)));
  const ended = runs
    .filter((run) => FINISHED_RUN_STATUSES.includes(run.status))
    .map((run) => millis(run.updatedAt))
    .filter((at) => at >= stoppedAt);
  const settledAt = Math.max(stoppedAt, ...ended, ...stopped.map((node) => millis(node.updatedAt)));
  return { orphans, stoppedMs: settledAt - stoppedAt };
}

export async function summarizeTaskTree(
  facts: TaskTreeFacts,
  read: {
    readonly text: (ref: string) => Promise<string | undefined>;
    readonly toolEvents: (runId: string) => Promise<readonly TaskTreeToolEvent[]>;
  },
): Promise<TaskTreeSummary | undefined> {
  const main = facts.mainRun;
  if (!main) return undefined;
  const ids = new Set(facts.nodes.map((node) => node.threadId));
  const subthreads = [];
  for (const node of facts.nodes)
    subthreads.push({
      subthreadId: node.threadId,
      parentSubthreadId: ids.has(node.parentThreadId) ? node.parentThreadId : null,
      layer: subthreadLayer(node),
      brief: (await read.text(node.briefRef)) ?? null,
      result: node.resultRef === null ? null : ((await read.text(node.resultRef)) ?? null),
      status: node.status,
    });
  const mainEvents = [...(await read.toolEvents(main.runId))].sort(
    (left, right) => left.sequence - right.sequence,
  );
  let tooDeepRefusals = 0;
  for (const run of [main, ...facts.runs])
    for (const event of run === main ? mainEvents : await read.toolEvents(run.runId))
      if (
        event.kind === "result" &&
        event.toolName === OPEN_TOOL &&
        event.isError &&
        JSON.stringify(event.result ?? null).includes(TOO_DEEP)
      )
        tooDeepRefusals += 1;
  const intents = mainEvents.filter((event) => event.kind === "intent");
  const firstSplit = intents.findIndex((event) => event.toolName === OPEN_TOOL);
  const mainUsage = facts.usage.filter((item) => item.runId === main.runId);
  const splitAt = firstSplit < 0 ? undefined : intents[firstSplit];
  const deciding =
    splitAt === undefined
      ? undefined
      : mainUsage.filter((item) => millis(item.occurredAt) <= millis(splitAt.occurredAt)).at(-1);
  const first = mainUsage[0];
  const last = mainUsage.at(-1);
  return {
    schema: TASK_TREE_SUMMARY_SCHEMA,
    runId: main.runId,
    subthreads,
    opened: subthreads.length,
    deepestLayer: subthreads.length === 0 ? null : Math.max(...subthreads.map((row) => row.layer)),
    tooDeepRefusals,
    beforeFirstSplit:
      splitAt === undefined
        ? null
        : { toolCalls: firstSplit, contextTokens: deciding?.inputTokens ?? null },
    contextGrowthTokens:
      first === undefined || last === undefined ? null : last.inputTokens - first.inputTokens,
    main: { modelCalls: mainUsage.length, toolCalls: intents.length },
    spend: { main: spend([main], facts.usage), subthreads: spend(facts.runs, facts.usage) },
    stop: stopOf(facts.nodes, facts.runs),
  };
}
