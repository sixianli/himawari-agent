import type {
  CacheAlertConfiguration,
  ClockPort,
  ConfiguredModelDescriptor,
} from "@himawari-agent/application";
import type {
  DeveloperMetricsPort,
  DeveloperMetricsSample,
} from "@himawari-agent/application/developer-metrics";
import {
  DEVELOPER_OVERVIEW_DEFAULT_PERIOD_DAYS,
  DEVELOPER_OVERVIEW_PERIOD_DAYS,
  type DeveloperOverview,
  type DeveloperOverviewPeriodDays,
  type DeveloperTaskTotals,
  type GatewayV2Query,
  type GatewayV2Snapshot,
} from "@himawari-agent/gateway-contracts";

export const PRODUCTION_DEVELOPER_OPERATIONS = Object.freeze(["developer.overview.read"] as const);

const DAY_MS = 86_400_000;
const MICROS_PER_DOLLAR = 1_000_000;
const PERMILLE = 1000;
export const DEFAULT_CACHE_ALERT: CacheAlertConfiguration = Object.freeze({
  floorPermille: 850,
  dropPermille: 50,
});

export interface ProductionDeveloperControlOptions {
  readonly ownerId: string;
  readonly agentId: string;
  readonly timeZone: string;
  readonly runDeadlineMs: number;
  readonly modelDescriptors: readonly ConfiguredModelDescriptor[];
  readonly metrics: DeveloperMetricsPort;
  readonly clock: ClockPort;
  readonly cacheAlert?: CacheAlertConfiguration;
}

function percentile(sorted: readonly number[], fraction: number): number {
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(fraction * sorted.length) - 1));
  return sorted[index] ?? 0;
}

function durationSummary(values: readonly number[]): DeveloperOverview["speed"]["firstText"] {
  if (values.length === 0) return null;
  const sorted = [...values].sort((left, right) => left - right);
  return { count: sorted.length, median: percentile(sorted, 0.5), p95: percentile(sorted, 0.95) };
}

function ratio(numerator: number, denominator: number): number | null {
  return denominator > 0 ? numerator / denominator : null;
}

function emptyTotals(): { -readonly [K in keyof DeveloperTaskTotals]: number } {
  return { finished: 0, completed: 0, failed: 0, cancelled: 0, open: 0 };
}

function addRun(totals: ReturnType<typeof emptyTotals>, status: string): void {
  if (status === "completed") totals.completed += 1;
  else if (status === "failed") totals.failed += 1;
  else if (status === "cancelled") totals.cancelled += 1;
  else {
    totals.open += 1;
    return;
  }
  totals.finished += 1;
}

function taskTotals(runs: DeveloperMetricsSample["runs"]): DeveloperTaskTotals {
  const totals = emptyTotals();
  for (const run of runs) addRun(totals, run.status);
  return totals;
}

function countBy<T>(rows: readonly T[], key: (row: T) => string, count: (row: T) => number) {
  const counted = new Map<string, number>();
  for (const row of rows) counted.set(key(row), (counted.get(key(row)) ?? 0) + count(row));
  return [...counted].map(([name, value]) => ({ name, count: value }));
}

export class ProductionDeveloperControl {
  readonly #options: ProductionDeveloperControlOptions;
  readonly #dayFormat: Intl.DateTimeFormat;

  constructor(options: ProductionDeveloperControlOptions) {
    this.#options = options;
    this.#dayFormat = new Intl.DateTimeFormat("en-CA", {
      timeZone: options.timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
  }

  async query(query: GatewayV2Query): Promise<GatewayV2Snapshot> {
    if (query.type !== "developer.overview.read")
      throw new Error("DEVELOPER_OPERATION_NOT_INSTALLED");
    const periodDays = query.payload.periodDays ?? DEVELOPER_OVERVIEW_DEFAULT_PERIOD_DAYS;
    const until = new Date(this.#options.clock.now());
    const since = new Date(until.getTime() - periodDays * DAY_MS);
    const previousSince = new Date(since.getTime() - periodDays * DAY_MS);
    const scope = {
      ownerId: this.#options.ownerId,
      agentId: this.#options.agentId,
      stuckBefore: new Date(until.getTime() - this.#options.runDeadlineMs).toISOString(),
    };
    const [current, previous] = await Promise.all([
      this.#options.metrics.read({
        ...scope,
        since: since.toISOString(),
        until: until.toISOString(),
      }),
      this.#options.metrics.read({
        ...scope,
        since: previousSince.toISOString(),
        until: since.toISOString(),
      }),
    ]);
    return {
      ...query,
      kind: "snapshot",
      type: "developer.overview.snapshot",
      actor: { actorType: "system", actorId: "agent-service" },
      payload: this.#overview(periodDays, since, until, current, previous),
    };
  }

  #overview(
    periodDays: DeveloperOverviewPeriodDays,
    since: Date,
    until: Date,
    current: DeveloperMetricsSample,
    previous: DeveloperMetricsSample,
  ): DeveloperOverview {
    const total = taskTotals(current.runs);
    const previousTotal = taskTotals(previous.runs);
    const sources = new Map<string, ReturnType<typeof emptyTotals>>();
    const days = new Map<string, ReturnType<typeof emptyTotals>>();
    for (const run of current.runs) {
      const bySource = sources.get(run.source) ?? emptyTotals();
      addRun(bySource, run.status);
      sources.set(run.source, bySource);
      const day = this.#dayFormat.format(new Date(run.createdAt));
      const byDay = days.get(day) ?? emptyTotals();
      addRun(byDay, run.status);
      days.set(day, byDay);
    }
    const durations = current.runs
      .filter((run) => run.status === "completed" && run.durationMs !== null)
      .map((run) => run.durationMs as number);
    const approvalCount = (status: string) =>
      current.approvals.find((row) => row.status === status)?.count ?? 0;
    const responses = current.approvals
      .flatMap((row) => row.responseMs)
      .sort((left, right) => left - right);
    const approved = approvalCount("approved");
    const denied = approvalCount("denied");
    return {
      periodDays,
      periodChoices: [...DEVELOPER_OVERVIEW_PERIOD_DAYS],
      since: since.toISOString(),
      until: until.toISOString(),
      timeZone: this.#options.timeZone,
      ownerCount: current.ownerCount,
      activeOwnerCount: current.activeOwnerCount,
      previousActiveOwnerCount: previous.activeOwnerCount,
      tasks: {
        total,
        previousTotal,
        successRate: ratio(total.completed, total.completed + total.failed),
        previousSuccessRate: ratio(
          previousTotal.completed,
          previousTotal.completed + previousTotal.failed,
        ),
        bySource: [...sources].map(([source, totals]) => ({ source, ...totals })),
        daily: [...days].map(([date, totals]) => ({ date, ...totals })),
        completedDurationMs: durationSummary(durations),
        truncated: current.runsTruncated,
        stuck: current.stuckRuns,
      },
      approvals: {
        byStatus: current.approvals.map((row) => ({ status: row.status, count: row.count })),
        approvalRate: ratio(approved, approved + denied),
        medianResponseMs: responses.length === 0 ? null : percentile(responses, 0.5),
      },
      models: this.#models(current.modelUsage),
      actions: {
        byTool: countBy(
          current.actions,
          (row) => row.tool,
          (row) => row.count,
        ).map(({ name, count }) => ({
          tool: name,
          total: count,
          byState: countBy(
            current.actions.filter((row) => row.tool === name),
            (row) => row.state,
            (row) => row.count,
          ).map((entry) => ({ state: entry.name, count: entry.count })),
        })),
        byUndo: countBy(
          current.actions,
          (row) => row.undo,
          (row) => row.count,
        ).map((entry) => ({ undo: entry.name, count: entry.count })),
      },
      proposals: {
        byOutcome: countBy(
          current.proposals,
          (row) => row.outcome ?? "none",
          (row) => row.count,
        ).map((entry) => ({ outcome: entry.name, count: entry.count })),
        byRating: countBy(
          current.proposals.filter((row) => row.rating !== null),
          (row) => row.rating as string,
          (row) => row.count,
        ).map((entry) => ({ rating: entry.name, count: entry.count })),
      },
      conditionTasks: {
        byStatus: countBy(
          current.conditionTasks,
          (row) => row.status,
          (row) => row.count,
        ).map((entry) => ({ status: entry.name, count: entry.count })),
        byCreator: countBy(
          current.conditionTasks,
          (row) => row.createdBy,
          (row) => row.count,
        ).map((entry) => ({ createdBy: entry.name, count: entry.count })),
        metCount: current.conditionTasks.reduce((sum, row) => sum + row.metCount, 0),
      },
      speed: {
        firstText: durationSummary(current.firstTextMs),
        previousFirstText: durationSummary(previous.firstTextMs),
      },
      tools: this.#tools(current.toolCalls),
      quality: this.#quality(current, previous),
      cache: this.#cache(current, previous),
      memory: {
        active: current.activeMemories,
        changes: current.memoryChanges.map((row) => ({ kind: row.kind, count: row.count })),
        retired: current.retiredMemories,
        batches: current.memoryBatches.map((row) => ({
          kind: row.kind,
          status: row.status,
          undone: row.undone,
          count: row.count,
          created: row.created,
          updated: row.updated,
          trashed: row.trashed,
        })),
      },
    };
  }

  #quality(
    current: DeveloperMetricsSample,
    previous: DeveloperMetricsSample,
  ): DeveloperOverview["quality"] {
    const costPerCompleted = (sample: DeveloperMetricsSample) => {
      const completed = taskTotals(sample.runs).completed;
      const costs = this.#models(sample.modelUsage).map((model) => model.estimatedCostUsd);
      if (completed === 0 || costs.includes(null)) return null;
      return (costs as number[]).reduce((sum, cost) => sum + cost, 0) / completed;
    };
    const batches = current.memoryBatches.reduce((sum, row) => sum + row.count, 0);
    const undone = current.memoryBatches
      .filter((row) => row.undone)
      .reduce((sum, row) => sum + row.count, 0);
    return {
      costPerCompletedTaskUsd: costPerCompleted(current),
      previousCostPerCompletedTaskUsd: costPerCompleted(previous),
      toolCallsPerTask: durationSummary(current.toolCallsPerFinishedRun),
      ownerStops: {
        finished: current.ownerStops.finishedRuns,
        stopped: current.ownerStops.stopped,
        rate: ratio(current.ownerStops.stopped, current.ownerStops.finishedRuns),
      },
      memoryUndo: { batches, undone, rate: ratio(undone, batches) },
    };
  }

  #cache(
    current: DeveloperMetricsSample,
    previous: DeveloperMetricsSample,
  ): DeveloperOverview["cache"] {
    const hitRate = (sample: DeveloperMetricsSample) =>
      ratio(
        sample.cacheHours.reduce((sum, row) => sum + row.cacheReadTokens, 0),
        sample.cacheHours.reduce((sum, row) => sum + row.inputTokens, 0),
      );
    const days = new Map<
      string,
      {
        date: string;
        provider: string;
        model: string;
        calls: number;
        inputTokens: number;
        cacheReadTokens: number;
      }
    >();
    for (const row of current.cacheHours) {
      const date = this.#dayFormat.format(new Date(row.hour));
      const key = `${date}\u0000${row.provider}\u0000${row.model}`;
      const day = days.get(key) ?? {
        date,
        provider: row.provider,
        model: row.model,
        calls: 0,
        inputTokens: 0,
        cacheReadTokens: 0,
      };
      day.calls += row.calls;
      day.inputTokens += row.inputTokens;
      day.cacheReadTokens += row.cacheReadTokens;
      days.set(key, day);
    }
    const misses = (rows: DeveloperMetricsSample["cacheMisses"]) =>
      [...new Set(rows.map((row) => row.cause))]
        .map((cause) => {
          const matching = rows.filter((row) => row.cause === cause);
          return {
            cause,
            count: matching.reduce((sum, row) => sum + row.count, 0),
            missedTokens: matching.reduce((sum, row) => sum + row.missedTokens, 0),
          };
        })
        .sort(
          (left, right) =>
            right.missedTokens - left.missedTokens || left.cause.localeCompare(right.cause),
        );
    const started = new Map(current.releases.map((row) => [row.release, row.startedAt]));
    const alert = this.#options.cacheAlert ?? DEFAULT_CACHE_ALERT;
    const drop = alert.dropPermille / PERMILLE;
    const byRelease = current.cacheByRelease
      .map((row) => ({
        release: row.release,
        calls: row.calls,
        inputTokens: row.inputTokens,
        cacheReadTokens: row.cacheReadTokens,
        hitRate: ratio(row.cacheReadTokens, row.inputTokens),
        misses: misses(current.cacheMisses.filter((miss) => miss.release === row.release)),
      }))
      .sort((left, right) =>
        (started.get(right.release) ?? "").localeCompare(started.get(left.release) ?? ""),
      );
    return {
      floor: alert.floorPermille / PERMILLE,
      drop,
      hitRate: hitRate(current),
      previousHitRate: hitRate(previous),
      unreportedCalls: current.cacheUnreportedCalls,
      daily: [...days.values()].map((day) => ({
        ...day,
        hitRate: ratio(day.cacheReadTokens, day.inputTokens),
      })),
      releases: current.releases.map((row) => ({
        release: row.release,
        startedAt: row.startedAt,
        date: this.#dayFormat.format(new Date(row.startedAt)),
      })),
      byRelease: byRelease.map((row, index) => {
        const earlier = byRelease[index + 1]?.hitRate ?? null;
        return {
          ...row,
          dropped: row.hitRate !== null && earlier !== null && row.hitRate < earlier - drop,
        };
      }),
      misses: misses(current.cacheMisses),
    };
  }

  #tools(calls: DeveloperMetricsSample["toolCalls"]): DeveloperOverview["tools"] {
    const tools = [...new Set(calls.map((row) => row.tool))];
    return tools
      .map((tool) => {
        const rows = calls.filter((row) => row.tool === tool);
        const count = (outcome: string) =>
          rows.filter((row) => row.outcome === outcome).reduce((sum, row) => sum + row.count, 0);
        return {
          tool,
          calls: rows.reduce((sum, row) => sum + row.count, 0),
          failed: count("failed"),
          notDispatched: count("not_dispatched"),
          unresolved: count("unresolved"),
          duration: durationSummary(rows.flatMap((row) => row.durationsMs)),
        };
      })
      .sort((left, right) => right.calls - left.calls || left.tool.localeCompare(right.tool));
  }

  #models(usage: DeveloperMetricsSample["modelUsage"]): DeveloperOverview["models"] {
    const grouped = new Map<string, DeveloperMetricsSample["modelUsage"][number][]>();
    for (const row of usage) {
      const key = `${row.provider}\u0000${row.model}`;
      grouped.set(key, [...(grouped.get(key) ?? []), row]);
    }
    return [...grouped.values()].map((rows) => {
      const first = rows[0] as DeveloperMetricsSample["modelUsage"][number];
      const sum = (pick: (row: DeveloperMetricsSample["modelUsage"][number]) => number) =>
        rows.reduce((total, row) => total + pick(row), 0);
      const inputTokens = sum((row) => row.inputTokens);
      const outputTokens = sum((row) => row.outputTokens);
      const cacheReadTokens = sum((row) => row.cacheReadTokens);
      const cacheWriteTokens = sum((row) => row.cacheWriteTokens);
      const cacheReportedInputTokens = sum((row) => row.cacheReportedInputTokens);
      const descriptor = this.#options.modelDescriptors.find(
        (candidate) => candidate.provider === first.provider && candidate.model === first.model,
      );
      const costMicros = descriptor
        ? (inputTokens - cacheReadTokens - cacheWriteTokens) * descriptor.cost.input +
          cacheReadTokens * descriptor.cost.cacheRead +
          cacheWriteTokens * descriptor.cost.cacheWrite +
          outputTokens * descriptor.cost.output
        : null;
      return {
        provider: first.provider,
        model: first.model,
        calls: sum((row) => row.calls),
        inputTokens,
        outputTokens,
        cacheReadTokens,
        cacheHitRate: ratio(cacheReadTokens, cacheReportedInputTokens),
        estimatedCostUsd: costMicros === null ? null : costMicros / MICROS_PER_DOLLAR,
        byPurpose: rows.map((row) => ({ purpose: row.purpose, calls: row.calls })),
      };
    });
  }
}
