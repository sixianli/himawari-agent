import type {
  DeveloperMetricsInput,
  DeveloperMetricsSample,
  MachineSample,
  MachineSampleExpiry,
  OwnerRunStop,
  ServiceProcessStop,
  ServiceReleaseStart,
} from "@himawari-agent/application/developer-metrics";
import {
  APP_REPORT_ENTRY_KINDS,
  type AppReport,
} from "@himawari-agent/application/developer-metrics";
import type Database from "better-sqlite3";
import type { SqliteApplicationFailure } from "./sqlite-durable-operations.js";

const TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u;
const MINUTE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00\.000Z$/u;

function scoped(value: { ownerId?: unknown; agentId?: unknown } | null | undefined): boolean {
  return (
    typeof value?.ownerId === "string" &&
    value.ownerId.length > 0 &&
    typeof value.agentId === "string" &&
    value.agentId.length > 0
  );
}

function count(value: unknown): boolean {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

function countOrNull(value: unknown): boolean {
  return value === null || count(value);
}
const TERMINAL_RUN_STATUSES = ["completed", "failed", "cancelled"] as const;
export const DEVELOPER_METRICS_RUN_ROW_LIMIT = 50_000;
const APP_REPORT_MAXIMUM_ENTRIES = 100;

function scopedInput(value: unknown, fail: SqliteApplicationFailure): DeveloperMetricsInput {
  const input = value as Partial<DeveloperMetricsInput> | null;
  if (
    !input ||
    typeof input.ownerId !== "string" ||
    typeof input.agentId !== "string" ||
    typeof input.since !== "string" ||
    typeof input.until !== "string" ||
    typeof input.stuckBefore !== "string" ||
    !TIME.test(input.since) ||
    !TIME.test(input.until) ||
    !TIME.test(input.stuckBefore) ||
    input.since >= input.until
  )
    fail("INVALID_INPUT", "Developer metrics need an owner, an agent and a time window");
  return input as DeveloperMetricsInput;
}

export class SqliteDeveloperMetricsOperations {
  private readonly database: Database.Database;
  private readonly fail: SqliteApplicationFailure;

  constructor(database: Database.Database, fail: SqliteApplicationFailure) {
    this.database = database;
    this.fail = fail;
  }

  execute(operation: string, payload: unknown): unknown {
    if (operation === "developerMetrics.read") return this.read(scopedInput(payload, this.fail));
    if (operation === "developerMetrics.recordReleaseStart")
      return this.recordReleaseStart(payload as ServiceReleaseStart);
    if (operation === "developerMetrics.recordOwnerStop")
      return this.recordOwnerStop(payload as OwnerRunStop);
    if (operation === "developerMetrics.recordMachineSample")
      return this.recordMachineSample(payload as MachineSample);
    if (operation === "developerMetrics.recordServiceStop")
      return this.recordServiceStop(payload as ServiceProcessStop);
    if (operation === "developerMetrics.forgetMachineSamples")
      return this.forgetMachineSamples(payload as MachineSampleExpiry);
    if (operation === "developerMetrics.recordAppReport")
      return this.recordAppReport(payload as AppReport);
    this.fail("INVALID_INPUT", `Unknown developer metrics operation ${operation}`);
  }

  private recordReleaseStart(input: ServiceReleaseStart): void {
    if (
      !input ||
      typeof input.ownerId !== "string" ||
      typeof input.agentId !== "string" ||
      typeof input.release !== "string" ||
      input.release.trim().length === 0 ||
      input.release.length > 120 ||
      typeof input.startedAt !== "string" ||
      !TIME.test(input.startedAt)
    )
      this.fail("INVALID_INPUT", "A release start needs an owner, an agent, a release and a time");
    this.database
      .prepare(
        `INSERT OR IGNORE INTO developer_recording_starts (metric, started_at)
         VALUES ('owner_stops', @startedAt),
           ('tool_calls', coalesce(
             (SELECT min(at) FROM (
               SELECT min(occurred_at) AS at FROM tool_call_observations
               UNION ALL SELECT min(first_text_at) FROM run_first_text_observations)),
             @startedAt))`,
      )
      .run({ startedAt: input.startedAt });
    const latest = this.database
      .prepare(
        `SELECT release FROM service_release_starts
          WHERE owner_id = ? AND agent_id = ? ORDER BY started_at DESC LIMIT 1`,
      )
      .get(input.ownerId, input.agentId) as { release: string } | undefined;
    if (latest?.release === input.release) return;
    this.database
      .prepare(
        `INSERT OR IGNORE INTO service_release_starts (owner_id, agent_id, release, started_at)
         VALUES (?, ?, ?, ?)`,
      )
      .run(input.ownerId, input.agentId, input.release, input.startedAt);
  }

  private recordMachineSample(input: MachineSample): void {
    if (
      !scoped(input) ||
      typeof input.minute !== "string" ||
      !MINUTE.test(input.minute) ||
      typeof input.processStartedAt !== "string" ||
      !TIME.test(input.processStartedAt) ||
      input.processStartedAt.slice(0, 16) > input.minute.slice(0, 16) ||
      !(
        input.release === null ||
        (typeof input.release === "string" &&
          input.release.trim().length > 0 &&
          input.release.length <= 120)
      ) ||
      !(
        input.cpuPermille === null ||
        (Number.isSafeInteger(input.cpuPermille) &&
          input.cpuPermille >= 0 &&
          input.cpuPermille <= 1000)
      ) ||
      !count(input.memoryUsedBytes) ||
      !count(input.memoryTotalBytes) ||
      input.memoryTotalBytes === 0 ||
      !count(input.serviceMemoryBytes) ||
      !countOrNull(input.diskFreeBytes) ||
      !countOrNull(input.diskTotalBytes) ||
      input.diskTotalBytes === 0 ||
      !countOrNull(input.databaseBytes) ||
      !countOrNull(input.networkReceivedBytes) ||
      !countOrNull(input.networkSentBytes)
    )
      this.fail("INVALID_INPUT", "A machine sample needs a scope, a whole minute and counts");
    const sampledAt = input.minute < input.processStartedAt ? input.processStartedAt : input.minute;
    this.database.transaction(() => {
      this.database
        .prepare(
          `INSERT INTO service_processes (owner_id, agent_id, started_at, release, last_sample_at)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT (owner_id, agent_id, started_at)
           DO UPDATE SET last_sample_at = max(last_sample_at, excluded.last_sample_at)`,
        )
        .run(input.ownerId, input.agentId, input.processStartedAt, input.release, sampledAt);
      this.database
        .prepare(
          `INSERT OR REPLACE INTO machine_samples (
             owner_id, agent_id, minute, process_started_at, cpu_permille,
             memory_used_bytes, memory_total_bytes, service_memory_bytes,
             disk_free_bytes, disk_total_bytes, database_bytes,
             network_received_bytes, network_sent_bytes
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          input.ownerId,
          input.agentId,
          input.minute,
          input.processStartedAt,
          input.cpuPermille,
          input.memoryUsedBytes,
          input.memoryTotalBytes,
          input.serviceMemoryBytes,
          input.diskFreeBytes,
          input.diskTotalBytes,
          input.databaseBytes,
          input.networkReceivedBytes,
          input.networkSentBytes,
        );
    })();
  }

  private recordServiceStop(input: ServiceProcessStop): void {
    if (
      !scoped(input) ||
      typeof input.processStartedAt !== "string" ||
      !TIME.test(input.processStartedAt) ||
      typeof input.stoppedAt !== "string" ||
      !TIME.test(input.stoppedAt) ||
      input.stoppedAt < input.processStartedAt
    )
      this.fail("INVALID_INPUT", "A service stop needs a scope, the process start and a time");
    this.database
      .prepare(
        `UPDATE service_processes SET stopped_at = ?
          WHERE owner_id = ? AND agent_id = ? AND started_at = ? AND stopped_at IS NULL`,
      )
      .run(input.stoppedAt, input.ownerId, input.agentId, input.processStartedAt);
  }

  private forgetMachineSamples(input: MachineSampleExpiry): number {
    if (!scoped(input) || typeof input.before !== "string" || !TIME.test(input.before))
      this.fail("INVALID_INPUT", "Forgetting machine samples needs a scope and a time");
    return this.database.transaction(() => {
      const samples = this.database
        .prepare("DELETE FROM machine_samples WHERE owner_id = ? AND agent_id = ? AND minute < ?")
        .run(input.ownerId, input.agentId, input.before).changes;
      this.database
        .prepare(
          `DELETE FROM service_processes
            WHERE owner_id = ? AND agent_id = ? AND last_sample_at < ?
              AND NOT EXISTS (
                SELECT 1 FROM machine_samples m
                 WHERE m.owner_id = service_processes.owner_id
                   AND m.agent_id = service_processes.agent_id
                   AND m.process_started_at = service_processes.started_at)`,
        )
        .run(input.ownerId, input.agentId, input.before);
      return samples;
    })();
  }

  private recordAppReport(input: AppReport): number {
    const label = (value: unknown, limit: number) =>
      typeof value === "string" && value.trim().length > 0 && value.length <= limit;
    if (
      !scoped(input) ||
      typeof input.receivedAt !== "string" ||
      !TIME.test(input.receivedAt) ||
      (input.platform !== "ios" && input.platform !== "macos") ||
      !label(input.appVersion, 40) ||
      !label(input.appBuild, 40) ||
      !label(input.osVersion, 40) ||
      !Array.isArray(input.entries) ||
      input.entries.length > APP_REPORT_MAXIMUM_ENTRIES ||
      !input.entries.every(
        (entry) =>
          label(entry?.entryId, 200) &&
          APP_REPORT_ENTRY_KINDS.includes(entry.kind) &&
          typeof entry.occurredAt === "string" &&
          TIME.test(entry.occurredAt) &&
          countOrNull(entry.durationMs),
      )
    )
      this.fail("INVALID_INPUT", "An app report needs a scope, the app and valid entries");
    const insert = this.database.prepare(
      `INSERT OR IGNORE INTO app_reports (
         owner_id, agent_id, entry_id, kind, occurred_at, duration_ms,
         platform, app_version, app_build, os_version, received_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    return this.database.transaction(() => {
      let added = 0;
      for (const entry of input.entries)
        added += insert.run(
          input.ownerId,
          input.agentId,
          entry.entryId,
          entry.kind,
          entry.occurredAt,
          entry.durationMs,
          input.platform,
          input.appVersion,
          input.appBuild,
          input.osVersion,
          input.receivedAt,
        ).changes;
      return added;
    })();
  }

  private recordOwnerStop(input: OwnerRunStop): void {
    if (
      !input ||
      typeof input.ownerId !== "string" ||
      typeof input.agentId !== "string" ||
      typeof input.runId !== "string" ||
      input.runId.trim().length === 0 ||
      typeof input.stoppedAt !== "string" ||
      !TIME.test(input.stoppedAt)
    )
      this.fail("INVALID_INPUT", "An owner stop needs an owner, an agent, a run and a time");
    this.database
      .prepare(
        `INSERT OR IGNORE INTO owner_run_stops (owner_id, agent_id, run_id, stopped_at)
         SELECT owner_id, agent_id, id, ? FROM runs WHERE id = ? AND owner_id = ? AND agent_id = ?`,
      )
      .run(input.stoppedAt, input.runId, input.ownerId, input.agentId);
  }

  private read(input: DeveloperMetricsInput): DeveloperMetricsSample {
    const scope = {
      ownerId: input.ownerId,
      agentId: input.agentId,
      since: input.since,
      until: input.until,
    };
    const ownerCount = this.database.prepare("SELECT count(*) AS count FROM owners").get() as {
      count: number;
    };
    const activeOwners = this.database
      .prepare(
        `SELECT count(DISTINCT owner_id) AS count FROM triggers
          WHERE source_type = 'user_message' AND occurred_at >= @since AND occurred_at < @until`,
      )
      .get(scope) as { count: number };
    const stuckRuns = this.database
      .prepare(
        `SELECT count(*) AS count FROM runs
          WHERE owner_id = @ownerId AND agent_id = @agentId
            AND status NOT IN (${TERMINAL_RUN_STATUSES.map(() => "?").join(", ")})
            AND created_at < @stuckBefore`,
      )
      .get(...TERMINAL_RUN_STATUSES, { ...scope, stuckBefore: input.stuckBefore }) as {
      count: number;
    };
    const runRows = this.database
      .prepare(
        `SELECT t.source_type AS source, r.status AS status, r.created_at AS createdAt,
                CASE WHEN r.status IN (${TERMINAL_RUN_STATUSES.map(() => "?").join(", ")})
                     THEN CAST(round((julianday(r.updated_at) - julianday(r.created_at)) * 86400000) AS INTEGER)
                     ELSE NULL END AS durationMs
           FROM runs r JOIN triggers t ON t.id = r.trigger_id
          WHERE r.owner_id = @ownerId AND r.agent_id = @agentId
            AND r.created_at >= @since AND r.created_at < @until
          ORDER BY r.created_at, r.id
          LIMIT ${DEVELOPER_METRICS_RUN_ROW_LIMIT + 1}`,
      )
      .all(...TERMINAL_RUN_STATUSES, scope) as DeveloperMetricsSample["runs"][number][];
    const runsTruncated = runRows.length > DEVELOPER_METRICS_RUN_ROW_LIMIT;
    const approvals = this.database
      .prepare(
        `SELECT status, count(*) AS count,
                group_concat(CASE WHEN decided_at IS NOT NULL
                  THEN CAST(round((julianday(decided_at) - julianday(requested_at)) * 86400000) AS INTEGER)
                  END) AS responseMs
           FROM approval_requests
          WHERE owner_id = @ownerId AND agent_id = @agentId
            AND requested_at >= @since AND requested_at < @until
          GROUP BY status ORDER BY status`,
      )
      .all(scope) as { status: string; count: number; responseMs: string | null }[];
    const modelUsage = this.database
      .prepare(
        `SELECT provider, model, purpose, count(*) AS calls,
                sum(input_tokens) AS inputTokens, sum(output_tokens) AS outputTokens,
                sum(cache_read_tokens) AS cacheReadTokens, sum(cache_write_tokens) AS cacheWriteTokens,
                sum(cache_reported) AS cacheReportedCalls,
                sum(CASE WHEN cache_reported = 1 THEN input_tokens ELSE 0 END) AS cacheReportedInputTokens
           FROM model_usage_observations
          WHERE owner_id = @ownerId AND agent_id = @agentId
            AND occurred_at >= @since AND occurred_at < @until
          GROUP BY provider, model, purpose ORDER BY provider, model, purpose`,
      )
      .all(scope) as DeveloperMetricsSample["modelUsage"][number][];
    const actions = this.database
      .prepare(
        `SELECT tool, state, undo, count(*) AS count FROM action_ledger
          WHERE owner_id = @ownerId AND agent_id = @agentId
            AND created_at >= @since AND created_at < @until
          GROUP BY tool, state, undo ORDER BY tool, state, undo`,
      )
      .all(scope) as DeveloperMetricsSample["actions"][number][];
    const proposals = this.database
      .prepare(
        `SELECT outcome, owner_rating AS rating, count(*) AS count FROM decision_ledger
          WHERE owner_id = @ownerId AND agent_id = @agentId AND kind = 'proposal'
            AND checked_at >= @since AND checked_at < @until
          GROUP BY outcome, owner_rating ORDER BY outcome, owner_rating`,
      )
      .all(scope) as DeveloperMetricsSample["proposals"][number][];
    const conditionTasks = this.database
      .prepare(
        `SELECT status, created_by AS createdBy, count(*) AS count, sum(met_count) AS metCount
           FROM condition_tasks
          WHERE owner_id = @ownerId AND agent_id = @agentId
          GROUP BY status, created_by ORDER BY status, created_by`,
      )
      .all(scope) as DeveloperMetricsSample["conditionTasks"][number][];
    const memoryBatches = this.database
      .prepare(
        `SELECT b.kind AS kind, b.status AS status, (b.undone_at IS NOT NULL) AS undone,
                count(DISTINCT b.id) AS count,
                sum(CASE WHEN i.action = 'created' THEN 1 ELSE 0 END) AS created,
                sum(CASE WHEN i.action = 'updated' THEN 1 ELSE 0 END) AS updated,
                sum(CASE WHEN i.action = 'trashed' THEN 1 ELSE 0 END) AS trashed
           FROM memory_change_batches b
           LEFT JOIN memory_change_batch_items i ON i.batch_id = b.id
          WHERE b.owner_id = @ownerId AND b.agent_id = @agentId
            AND b.started_at >= @since AND b.started_at < @until
          GROUP BY b.kind, b.status, undone ORDER BY b.kind, b.status, undone`,
      )
      .all(scope) as (Omit<DeveloperMetricsSample["memoryBatches"][number], "undone"> & {
      undone: number;
    })[];
    const activeMemories = this.database
      .prepare(
        `SELECT count(*) AS count FROM memory_records
          WHERE owner_id = @ownerId AND agent_id = @agentId AND status = 'active'`,
      )
      .get(scope) as { count: number };
    const memoryChanges = this.database
      .prepare(
        `SELECT h.kind AS kind, count(*) AS count
           FROM memory_history_events h JOIN memory_records m ON m.id = h.memory_id
          WHERE m.owner_id = @ownerId AND m.agent_id = @agentId
            AND h.occurred_at >= @since AND h.occurred_at < @until
          GROUP BY h.kind ORDER BY h.kind`,
      )
      .all(scope) as DeveloperMetricsSample["memoryChanges"][number][];
    const retiredMemories = this.database
      .prepare(
        `SELECT count(*) AS count FROM memory_records
          WHERE owner_id = @ownerId AND agent_id = @agentId
            AND status IN ('archived', 'trashed')
            AND updated_at >= @since AND updated_at < @until`,
      )
      .get(scope) as { count: number };
    const toolCalls = this.database
      .prepare(
        `SELECT tool, outcome, count(*) AS count, group_concat(duration_ms) AS durationsMs
           FROM tool_call_observations
          WHERE owner_id = @ownerId AND agent_id = @agentId
            AND occurred_at >= @since AND occurred_at < @until
          GROUP BY tool, outcome ORDER BY tool, outcome`,
      )
      .all(scope) as { tool: string; outcome: string; count: number; durationsMs: string | null }[];
    const recordedFinishedRuns = (metric: string) =>
      `FROM runs r
        WHERE r.owner_id = @ownerId AND r.agent_id = @agentId
          AND r.created_at >= @since AND r.created_at < @until
          AND r.status IN (${TERMINAL_RUN_STATUSES.map((status) => `'${status}'`).join(", ")})
          AND r.created_at >= (SELECT started_at FROM developer_recording_starts
            WHERE metric = '${metric}')`;
    const toolCallsPerFinishedRun = (
      this.database
        .prepare(
          `SELECT (SELECT count(*) FROM tool_call_observations c
                    WHERE c.owner_id = r.owner_id AND c.agent_id = r.agent_id AND c.run_id = r.id) AS calls
             ${recordedFinishedRuns("tool_calls")}
            ORDER BY calls`,
        )
        .all(scope) as { calls: number }[]
    ).map((row) => row.calls);
    const ownerStops = this.database
      .prepare(
        `SELECT count(*) AS finishedRuns,
                coalesce(sum(EXISTS (SELECT 1 FROM owner_run_stops s
                  WHERE s.owner_id = r.owner_id AND s.agent_id = r.agent_id AND s.run_id = r.id)), 0) AS stopped
           ${recordedFinishedRuns("owner_stops")}`,
      )
      .get(scope) as DeveloperMetricsSample["ownerStops"];
    const firstText = this.database
      .prepare(
        `SELECT CAST(round((julianday(f.first_text_at) - julianday(r.created_at)) * 86400000) AS INTEGER) AS ms
           FROM run_first_text_observations f
           JOIN runs r ON r.id = f.run_id AND r.owner_id = f.owner_id AND r.agent_id = f.agent_id
           JOIN triggers t ON t.id = r.trigger_id
          WHERE f.owner_id = @ownerId AND f.agent_id = @agentId
            AND t.source_type = 'user_message'
            AND r.created_at >= @since AND r.created_at < @until
            AND f.first_text_at >= r.created_at
          ORDER BY ms`,
      )
      .all(scope) as { ms: number }[];
    const releaseAt = (table: string) =>
      `(SELECT rs.release FROM service_release_starts rs
         WHERE rs.owner_id = ${table}.owner_id AND rs.agent_id = ${table}.agent_id
           AND rs.started_at <= ${table}.occurred_at
         ORDER BY rs.started_at DESC LIMIT 1)`;
    const cacheHours = this.database
      .prepare(
        `SELECT strftime('%Y-%m-%dT%H:00:00.000Z', occurred_at) AS hour, provider, model,
                count(*) AS calls, sum(input_tokens) AS inputTokens,
                sum(cache_read_tokens) AS cacheReadTokens
           FROM model_usage_observations
          WHERE owner_id = @ownerId AND agent_id = @agentId AND cache_reported = 1
            AND occurred_at >= @since AND occurred_at < @until
          GROUP BY hour, provider, model ORDER BY hour, provider, model`,
      )
      .all(scope) as DeveloperMetricsSample["cacheHours"][number][];
    const cacheUnreported = this.database
      .prepare(
        `SELECT count(*) AS count FROM model_usage_observations
          WHERE owner_id = @ownerId AND agent_id = @agentId AND cache_reported = 0
            AND occurred_at >= @since AND occurred_at < @until`,
      )
      .get(scope) as { count: number };
    const cacheMisses = this.database
      .prepare(
        `SELECT ${releaseAt("s")} AS release, s.miss_cause AS cause, count(*) AS count,
                sum(s.missed_tokens) AS missedTokens
           FROM model_request_shapes s
          WHERE s.owner_id = @ownerId AND s.agent_id = @agentId AND s.miss_cause IS NOT NULL
            AND s.occurred_at >= @since AND s.occurred_at < @until
          GROUP BY release, cause ORDER BY release, cause`,
      )
      .all(scope) as DeveloperMetricsSample["cacheMisses"][number][];
    const releases = this.database
      .prepare(
        `SELECT release, started_at AS startedAt FROM service_release_starts
          WHERE owner_id = @ownerId AND agent_id = @agentId AND started_at < @until
            AND started_at >= coalesce((
              SELECT max(started_at) FROM service_release_starts
               WHERE owner_id = @ownerId AND agent_id = @agentId AND started_at <= @since), @since)
          ORDER BY started_at`,
      )
      .all(scope) as DeveloperMetricsSample["releases"][number][];
    const cacheByRelease = this.database
      .prepare(
        `SELECT release, count(*) AS calls, sum(inputTokens) AS inputTokens,
                sum(cacheReadTokens) AS cacheReadTokens
           FROM (SELECT ${releaseAt("o")} AS release, o.input_tokens AS inputTokens,
                        o.cache_read_tokens AS cacheReadTokens
                   FROM model_usage_observations o
                  WHERE o.owner_id = @ownerId AND o.agent_id = @agentId AND o.cache_reported = 1
                    AND o.occurred_at >= @since AND o.occurred_at < @until)
          WHERE release IS NOT NULL
          GROUP BY release`,
      )
      .all(scope) as DeveloperMetricsSample["cacheByRelease"][number][];
    return Object.freeze({
      cacheHours,
      cacheUnreportedCalls: cacheUnreported.count,
      cacheMisses,
      releases,
      cacheByRelease,
      ownerCount: ownerCount.count,
      activeOwnerCount: activeOwners.count,
      stuckRuns: stuckRuns.count,
      runs: runsTruncated ? runRows.slice(0, DEVELOPER_METRICS_RUN_ROW_LIMIT) : runRows,
      runsTruncated,
      approvals: approvals.map((row) => ({
        status: row.status,
        count: row.count,
        responseMs: row.responseMs === null ? [] : row.responseMs.split(",").map(Number),
      })),
      modelUsage,
      actions,
      proposals,
      conditionTasks,
      memoryBatches: memoryBatches.map((row) => ({ ...row, undone: row.undone === 1 })),
      activeMemories: activeMemories.count,
      memoryChanges,
      retiredMemories: retiredMemories.count,
      toolCalls: toolCalls.map((row) => ({
        tool: row.tool,
        outcome: row.outcome,
        count: row.count,
        durationsMs: row.durationsMs === null ? [] : row.durationsMs.split(",").map(Number),
      })),
      toolCallsPerFinishedRun,
      ownerStops: { finishedRuns: ownerStops.finishedRuns, stopped: ownerStops.stopped },
      firstTextMs: firstText.map((row) => row.ms),
    });
  }
}
