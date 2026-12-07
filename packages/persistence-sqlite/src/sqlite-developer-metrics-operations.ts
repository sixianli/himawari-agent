import type {
  DeveloperMetricsInput,
  DeveloperMetricsSample,
} from "@himawari-agent/application/developer-metrics";
import type Database from "better-sqlite3";
import type { SqliteApplicationFailure } from "./sqlite-durable-operations.js";

const TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u;
const TERMINAL_RUN_STATUSES = ["completed", "failed", "cancelled"] as const;
export const DEVELOPER_METRICS_RUN_ROW_LIMIT = 50_000;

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
    this.fail("INVALID_INPUT", `Unknown developer metrics operation ${operation}`);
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
    return Object.freeze({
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
    });
  }
}
