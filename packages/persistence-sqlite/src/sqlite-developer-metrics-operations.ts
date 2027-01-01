import type {
  DeveloperFacts,
  DeveloperFactsInput,
  DeveloperMachine,
  DeveloperMachineInput,
  DeveloperRunCall,
  DeveloperRunDetail,
  DeveloperRunInput,
  DeveloperSizeSample,
  DeveloperSpendFact,
  DeveloperSpendPricing,
  DeveloperUsageFacts,
  MachineSample,
  MachineSampleExpiry,
  OwnerRunStop,
  RunStepDuration,
  RunStepDurationInput,
  ServiceProcessStop,
  ServiceReleaseStart,
} from "@himawari-agent/application/developer-metrics";
import {
  APP_REPORT_ENTRY_KINDS,
  APP_SCROLL_SOURCES,
  type AppReport,
  type AppScrollReport,
  CACHE_KEEPALIVE_SPEND,
  LOOK_DRAWING_SPEND,
} from "@himawari-agent/application/developer-metrics";
import {
  MODEL_REQUEST_PART_SECTIONS,
  type ModelRequestPart,
  type ModelToolLoading,
  ONE_HOUR_CACHE_WRITE_INPUT_MULTIPLIER,
  TOOL_USAGE_WINDOW_DAYS,
} from "@himawari-agent/application/model-usage";
import { OWNER_MESSAGE_INBOX_KIND } from "@himawari-agent/domain";
import type Database from "better-sqlite3";
import type { SqliteApplicationFailure } from "./sqlite-durable-operations.js";
import { MODEL_INVOCATION_OPERATION_PREFIX } from "./sqlite-model-invocation-operations.ts";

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
const APP_REPORT_MAXIMUM_ENTRIES = 100;
const MEMORY_RUNS_SHOWN = 50;
const RUN_CUT_OFF = "RUN_EXECUTION_DEADLINE_EXCEEDED";
const JOBS_REMEMBERED = 20;
const SKIPPED_MESSAGES_SHOWN = 200;
const DREAM_SOURCE_MESSAGE = `m.owner_id = @ownerId AND m.agent_id = @agentId
  AND m.role IN ('owner', 'agent') AND m.internal = 0 AND m.message_status = 'committed'
  AND t.status = 'open' AND t.origin = 'owner'`;
const APP_CALL_STACK_MAXIMUM_LENGTH = 65536;

function callStackFits(kind: unknown, value: unknown): boolean {
  if (value === undefined || value === null) return true;
  if (kind !== "crash" && kind !== "hang") return false;
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > APP_CALL_STACK_MAXIMUM_LENGTH
  )
    return false;
  try {
    const parsed: unknown = JSON.parse(value);
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed);
  } catch {
    return false;
  }
}
const APP_SCROLL_MAXIMUM_ENTRIES = 100;
const APP_SCROLL_MAXIMUM_HITCH_RATIO = 1000;

function factsInput(value: unknown, fail: SqliteApplicationFailure): DeveloperFactsInput {
  const input = value as Partial<DeveloperFactsInput> | null;
  if (
    !scoped(input) ||
    typeof input?.since !== "string" ||
    typeof input.until !== "string" ||
    typeof input.spendSince !== "string" ||
    !TIME.test(input.since) ||
    !TIME.test(input.until) ||
    !TIME.test(input.spendSince) ||
    input.since >= input.until ||
    input.spendSince >= input.until
  )
    fail("INVALID_INPUT", "Developer facts need an owner, an agent and a time window");
  return input as DeveloperFactsInput;
}

function stepDurationInput(value: unknown, fail: SqliteApplicationFailure): RunStepDurationInput {
  const input = value as Partial<RunStepDurationInput> | null;
  if (
    !scoped(input) ||
    typeof input?.since !== "string" ||
    typeof input.until !== "string" ||
    !TIME.test(input.since) ||
    !TIME.test(input.until) ||
    input.since >= input.until ||
    typeof input.quantile !== "number" ||
    !(input.quantile > 0 && input.quantile <= 1)
  )
    fail("INVALID_INPUT", "A step duration read needs an owner, an agent, a window and a quantile");
  return input as RunStepDurationInput;
}

const MACHINE_BUCKETS_MAXIMUM = 2000;

function machineInput(value: unknown, fail: SqliteApplicationFailure): DeveloperMachineInput {
  const input = value as Partial<DeveloperMachineInput> | null;
  if (
    !scoped(input) ||
    typeof input?.since !== "string" ||
    typeof input.until !== "string" ||
    !TIME.test(input.since) ||
    !TIME.test(input.until) ||
    input.since >= input.until ||
    !Number.isSafeInteger(input.bucketMinutes) ||
    (input.bucketMinutes as number) < 1 ||
    (Date.parse(input.until) - Date.parse(input.since)) / 60_000 / (input.bucketMinutes as number) >
      MACHINE_BUCKETS_MAXIMUM
  )
    fail("INVALID_INPUT", "A machine read needs an owner, an agent, a window and a bucket size");
  return input as DeveloperMachineInput;
}

function runInput(value: unknown, fail: SqliteApplicationFailure): DeveloperRunInput {
  const input = value as Partial<DeveloperRunInput> | null;
  if (!scoped(input) || typeof input?.runId !== "string" || input.runId.length === 0)
    fail("INVALID_INPUT", "A developer run read needs an owner, an agent and a run");
  return input as DeveloperRunInput;
}

const SECTIONS: ReadonlySet<string> = new Set(MODEL_REQUEST_PART_SECTIONS);

const TOOL_USAGE_WINDOW = `-${TOOL_USAGE_WINDOW_DAYS} days`;
const SIZE_SAMPLE_CALLS = 60;

interface SpendRow
  extends Omit<DeveloperSpendFact, "confirmed" | "pricedAs">,
    Omit<DeveloperSpendPricing, "model"> {
  readonly confirmed: number;
  readonly pricedModel: string | null;
}

interface StoredToolLoading {
  readonly opening: string | null;
  readonly deferred: string | null;
  readonly appended: number | null;
  readonly reloads: number | null;
}

function storedToolLoading(row: StoredToolLoading): ModelToolLoading | null {
  if (row.opening === null || row.deferred === null) return null;
  return {
    opening: JSON.parse(row.opening) as string[],
    deferred: (JSON.parse(row.deferred) as [string, number][]).map(([name, weight]) => ({
      name,
      weight,
    })),
    appended: row.appended === 1,
    reloads: row.reloads ?? 0,
  };
}

function storedParts(value: string | null): ModelRequestPart[] | null {
  if (value === null) return null;
  const parsed: unknown = JSON.parse(value);
  if (!Array.isArray(parsed)) return null;
  return parsed.flatMap((entry: unknown) => {
    if (!Array.isArray(entry)) return [];
    const [section, kind, name, weight, digest] = entry as unknown[];
    return typeof section === "string" &&
      SECTIONS.has(section) &&
      typeof kind === "string" &&
      typeof name === "string" &&
      count(weight) &&
      typeof digest === "string"
      ? [
          {
            section: section as ModelRequestPart["section"],
            kind,
            name,
            weight: weight as number,
            digest,
          },
        ]
      : [];
  });
}

export class SqliteDeveloperMetricsOperations {
  private readonly database: Database.Database;
  private readonly fail: SqliteApplicationFailure;

  constructor(database: Database.Database, fail: SqliteApplicationFailure) {
    this.database = database;
    this.fail = fail;
  }

  readonly operations = {
    "developerMetrics.readFacts": (payload: DeveloperFactsInput) =>
      this.readFacts(factsInput(payload, this.fail)),
    "developerMetrics.readRun": (payload: DeveloperRunInput) =>
      this.readRun(runInput(payload, this.fail)),
    "developerMetrics.readStepDuration": (payload: RunStepDurationInput) =>
      this.readStepDuration(stepDurationInput(payload, this.fail)),
    "developerMetrics.readMachine": (payload: DeveloperMachineInput) =>
      this.readMachine(machineInput(payload, this.fail)),
    "developerMetrics.recordReleaseStart": (payload: ServiceReleaseStart) =>
      this.recordReleaseStart(payload),
    "developerMetrics.recordOwnerStop": (payload: OwnerRunStop) => this.recordOwnerStop(payload),
    "developerMetrics.recordMachineSample": (payload: MachineSample) =>
      this.recordMachineSample(payload),
    "developerMetrics.recordServiceStop": (payload: ServiceProcessStop) =>
      this.recordServiceStop(payload),
    "developerMetrics.forgetMachineSamples": (payload: MachineSampleExpiry) =>
      this.forgetMachineSamples(payload),
    "developerMetrics.recordAppReport": (payload: AppReport) => this.recordAppReport(payload),
    "developerMetrics.recordAppScroll": (payload: AppScrollReport) => this.recordAppScroll(payload),
  };

  private readRun(input: DeveloperRunInput): DeveloperRunDetail | null {
    const run = this.database
      .prepare(
        `SELECT r.id, r.created_at AS createdAt, r.updated_at AS updatedAt, r.thread_id AS threadId,
                start.started_at AS startedAt, start.waited_for_run_id AS waitedForRunId,
                (SELECT COALESCE(said.content_ref, asked.payload_ref) FROM runs ahead
                   JOIN triggers asked ON asked.id = ahead.trigger_id
                   LEFT JOIN thread_messages said
                     ON asked.source_type = 'user_message' AND said.id = asked.source_id
                    AND said.owner_id = ahead.owner_id AND said.agent_id = ahead.agent_id
                  WHERE ahead.id = start.waited_for_run_id AND ahead.owner_id = r.owner_id
                    AND ahead.agent_id = r.agent_id) AS waitedForWordsRef,
                (SELECT m.content_ref FROM thread_messages m
                  WHERE m.owner_id = r.owner_id AND m.agent_id = r.agent_id AND m.run_id = r.id
                    AND m.role = 'agent' AND m.message_status = 'committed'
                  ORDER BY m.sequence DESC LIMIT 1) AS answerRef
           FROM runs r LEFT JOIN run_starts start ON start.run_id = r.id
          WHERE r.owner_id = @ownerId AND r.agent_id = @agentId AND r.id = @runId`,
      )
      .get(input) as
      | {
          id: string;
          createdAt: string;
          updatedAt: string;
          threadId: string | null;
          answerRef: string | null;
          startedAt: string | null;
          waitedForRunId: string | null;
          waitedForWordsRef: string | null;
        }
      | undefined;
    if (!run) return null;
    const calls = (
      this.database
        .prepare(
          `SELECT i.invocation_id AS invocationId, u.purpose, i.provider, i.model, i.status,
                  i.reason_code AS reasonCode, i.started_at AS startedAt,
                  coalesce(i.settled_at, i.observed_at, i.released_at) AS endedAt,
                  p.first_chunk_at AS firstChunkAt, u.input_tokens AS inputTokens,
                  u.output_tokens AS outputTokens,
                  CASE WHEN u.cache_reported = 1 THEN u.cache_read_tokens END AS cacheReadTokens,
                  i.actual_cost_micros AS costMicros,
                  p.parts AS parts, l.opening, l.deferred, l.appended, l.reloads
             FROM model_invocation_identities i
             LEFT JOIN model_usage_observations u
               ON u.owner_id = i.owner_id AND u.agent_id = i.agent_id AND u.run_id = i.run_id
              AND u.invocation_id = i.invocation_id
             LEFT JOIN model_request_parts p
               ON p.owner_id = i.owner_id AND p.agent_id = i.agent_id AND p.run_id = i.run_id
              AND p.invocation_id = i.invocation_id
             LEFT JOIN model_request_tool_loading l
               ON l.owner_id = i.owner_id AND l.agent_id = i.agent_id AND l.run_id = i.run_id
              AND l.invocation_id = i.invocation_id
            WHERE i.owner_id = @ownerId AND i.agent_id = @agentId AND i.run_id = @runId
              AND i.started_at IS NOT NULL AND i.source <> 'embedding'
            ORDER BY i.started_at, i.ordinal, i.invocation_id`,
        )
        .all(input) as (Omit<DeveloperRunCall, "parts" | "toolLoading"> & {
        parts: string | null;
      } & StoredToolLoading)[]
    ).map(({ opening, deferred, appended, reloads, ...call }) => ({
      ...call,
      parts: storedParts(call.parts),
      toolLoading: storedToolLoading({ opening, deferred, appended, reloads }),
    }));
    const models = new Map(
      calls.map(({ provider, model }) => [`${provider}/${model}`, { provider, model }]),
    );
    const samplesOf = this.database.prepare(
      `SELECT @provider AS provider, @model AS model, c.inputTokens,
              sum(CASE WHEN json_extract(e.value, '$[0]') = 'tools'
                         OR json_extract(e.value, '$[1]') = 'tool'
                       THEN json_extract(e.value, '$[3]') ELSE 0 END) AS definitionWeight,
              sum(CASE WHEN json_extract(e.value, '$[0]') = 'tools'
                         OR json_extract(e.value, '$[1]') = 'tool'
                       THEN 0 ELSE json_extract(e.value, '$[3]') END) AS otherWeight
         FROM (SELECT u.run_id, u.invocation_id, u.input_tokens AS inputTokens, p.parts
                 FROM model_usage_observations u
                 JOIN model_request_parts p
                   ON p.owner_id = u.owner_id AND p.agent_id = u.agent_id AND p.run_id = u.run_id
                  AND p.invocation_id = u.invocation_id
                WHERE u.owner_id = @ownerId AND u.agent_id = @agentId AND u.purpose = 'chat'
                  AND u.provider = @provider AND u.model = @model AND u.input_tokens > 0
                  AND p.parts IS NOT NULL
                ORDER BY u.occurred_at DESC LIMIT ${SIZE_SAMPLE_CALLS}) c,
              json_each(c.parts) e
        GROUP BY c.run_id, c.invocation_id`,
    );
    const sizeSamples = [...models.values()].flatMap(
      ({ provider, model }) =>
        samplesOf.all({
          ownerId: input.ownerId,
          agentId: input.agentId,
          provider,
          model,
        }) as DeveloperSizeSample[],
    );
    const toolRuns = Object.fromEntries(
      (
        this.database
          .prepare(
            `SELECT tool, count(DISTINCT run_id) AS runs FROM tool_call_observations
              WHERE owner_id = @ownerId AND agent_id = @agentId
                AND occurred_at >= strftime('%Y-%m-%dT%H:%M:%fZ', @until, '${TOOL_USAGE_WINDOW}')
                AND occurred_at <= @until
              GROUP BY tool`,
          )
          .all({
            ownerId: input.ownerId,
            agentId: input.agentId,
            until: run.updatedAt,
          }) as { tool: string; runs: number }[]
      ).map(({ tool, runs }) => [tool, runs]),
    );
    const tools = this.database
      .prepare(
        `SELECT tool_call_id AS toolCallId, tool, outcome, error_code AS errorCode,
                duration_ms AS durationMs, occurred_at AS occurredAt
           FROM tool_call_observations
          WHERE owner_id = @ownerId AND agent_id = @agentId AND run_id = @runId
          ORDER BY occurred_at, tool_call_id`,
      )
      .all(input) as DeveloperRunDetail["tools"][number][];
    const approvals = this.database
      .prepare(
        `SELECT status, requested_at AS requestedAt, decided_at AS decidedAt
           FROM approval_requests
          WHERE owner_id = @ownerId AND agent_id = @agentId AND run_id = @runId
          ORDER BY requested_at, id`,
      )
      .all(input) as DeveloperRunDetail["approvals"][number][];
    const events = this.database
      .prepare(
        `SELECT event_type AS eventType, occurred_at AS occurredAt
           FROM trace_events
          WHERE owner_id = @ownerId AND agent_id = @agentId AND run_id = @runId
            AND event_type IN ('memory.query', 'memory.candidates', 'memory.selection', 'context.formed')
          ORDER BY sequence`,
      )
      .all(input) as DeveloperRunDetail["events"][number][];
    const summaries = [
      ...new Set(
        calls.flatMap((call) =>
          (call.parts ?? [])
            .filter((part) => part.section === "summary")
            .map((part) => part.digest),
        ),
      ),
    ];
    const firstSeen = this.database.prepare(
      `SELECT min(i.started_at) AS at
         FROM model_request_parts p
         JOIN runs r ON r.owner_id = p.owner_id AND r.agent_id = p.agent_id AND r.id = p.run_id
         JOIN model_invocation_identities i
           ON i.owner_id = p.owner_id AND i.agent_id = p.agent_id AND i.run_id = p.run_id
          AND i.invocation_id = p.invocation_id
        WHERE p.owner_id = @ownerId AND p.agent_id = @agentId
          AND r.thread_id IS @threadId AND instr(p.parts, @digest) > 0`,
    );
    const summariesFirstSeen = summaries.flatMap((digest) => {
      const seen = firstSeen.get({ ...input, threadId: run.threadId, digest }) as
        | { at: string | null }
        | undefined;
      return seen?.at ? [{ digest, at: seen.at }] : [];
    });
    return {
      id: run.id,
      createdAt: run.createdAt,
      updatedAt: run.updatedAt,
      startedAt: run.startedAt,
      waitedFor:
        run.waitedForRunId === null
          ? null
          : { runId: run.waitedForRunId, wordsRef: run.waitedForWordsRef },
      answerRef: run.answerRef,
      calls,
      tools,
      approvals,
      events,
      summariesFirstSeen,
      sizeSamples,
      toolRuns,
    };
  }

  private readMachine(input: DeveloperMachineInput): DeveloperMachine {
    const scope = {
      ownerId: input.ownerId,
      agentId: input.agentId,
      since: input.since,
      until: input.until,
      bucket: input.bucketMinutes * 60,
    };
    const summary = this.database
      .prepare(
        `SELECT min(minute) AS firstMinute, count(*) AS sampledMinutes,
                max(memory_total_bytes) AS memoryTotalBytes, max(disk_total_bytes) AS diskTotalBytes
           FROM machine_samples
          WHERE owner_id = @ownerId AND agent_id = @agentId
            AND minute >= @since AND minute < @until`,
      )
      .get(scope) as Omit<DeveloperMachine, "buckets">;
    const buckets = this.database
      .prepare(
        `WITH samples AS (
           SELECT minute, cpu_permille, service_memory_bytes, disk_free_bytes, database_bytes,
                  CASE
                    WHEN previous_minute IS NULL OR previous_received IS NULL OR previous_sent IS NULL
                      OR network_received_bytes IS NULL OR network_sent_bytes IS NULL
                      OR network_received_bytes < previous_received OR network_sent_bytes < previous_sent
                      OR unixepoch(minute) - unixepoch(previous_minute) <= 0
                      THEN NULL
                    ELSE (network_received_bytes - previous_received + network_sent_bytes - previous_sent)
                      / (unixepoch(minute) - unixepoch(previous_minute))
                  END AS network
             FROM (
               SELECT *, lag(minute) OVER (ORDER BY minute) AS previous_minute,
                      lag(network_received_bytes) OVER (ORDER BY minute) AS previous_received,
                      lag(network_sent_bytes) OVER (ORDER BY minute) AS previous_sent
                 FROM machine_samples
                WHERE owner_id = @ownerId AND agent_id = @agentId
                  AND minute >= strftime('%Y-%m-%dT%H:%M:%fZ', @since, '-1 minute')
                  AND minute < @until)
            WHERE minute >= @since
         )
         SELECT strftime('%Y-%m-%dT%H:%M:%fZ',
                  unixepoch(@since) + ((unixepoch(minute) - unixepoch(@since)) / CAST(@bucket AS INTEGER)) * CAST(@bucket AS INTEGER),
                  'unixepoch') AS at,
                max(cpu_permille) AS cpuPermille, max(service_memory_bytes) AS serviceMemoryBytes,
                min(disk_free_bytes) AS diskFreeBytes, max(database_bytes) AS databaseBytes,
                max(network) AS networkBytesPerSecond
           FROM samples
          GROUP BY at
          ORDER BY at`,
      )
      .all(scope) as DeveloperMachine["buckets"][number][];
    return { ...summary, buckets };
  }

  private readUsage(
    scope: { ownerId: string; agentId: string; since: string; until: string },
    actionsSince: string,
  ): DeveloperUsageFacts {
    const undoneMemoryBatches = this.database
      .prepare(
        `SELECT id, kind, undone_at AS undoneAt, source_run_id AS runId FROM memory_change_batches
          WHERE owner_id = @ownerId AND agent_id = @agentId
            AND undone_at >= @since AND undone_at < @until
          ORDER BY undone_at`,
      )
      .all(scope) as DeveloperUsageFacts["undoneMemoryBatches"][number][];
    const mainWakes = `owner_id = @ownerId AND agent_id = @agentId
            AND source_kind NOT IN ('${OWNER_MESSAGE_INBOX_KIND}', 'approval_answer')
            AND (thread_id IS NULL OR thread_id IN (SELECT thread_id FROM main_threads
              WHERE owner_id = @ownerId AND agent_id = @agentId))`;
    const wakeColumns = `id, source_kind AS kind, run_id AS runId, status, outcome,
                reason_code AS reasonCode, created_at AS createdAt`;
    const wakes = this.database
      .prepare(
        `SELECT ${wakeColumns} FROM inbox_events
          WHERE ${mainWakes} AND created_at >= @since AND created_at < @until
          ORDER BY created_at, id`,
      )
      .all(scope) as DeveloperUsageFacts["wakes"][number][];
    const stuckWakes = this.database
      .prepare(
        `SELECT ${wakeColumns} FROM inbox_events
          WHERE ${mainWakes} AND status = 'failed'
          ORDER BY created_at, id`,
      )
      .all(scope) as DeveloperUsageFacts["stuckWakes"][number][];
    const lastWake = this.database
      .prepare(`SELECT max(created_at) AS at FROM inbox_events WHERE ${mainWakes}`)
      .get(scope) as { at: string | null };
    const nextReview = this.database
      .prepare(
        `SELECT due_at AS dueAt, status FROM main_thread_reviews
          WHERE owner_id = @ownerId AND agent_id = @agentId AND status IN ('active', 'paused')
          ORDER BY due_at, id LIMIT 1`,
      )
      .get(scope) as NonNullable<DeveloperUsageFacts["nextReview"]> | undefined;
    const missed = this.database
      .prepare(
        `SELECT run_id AS runId, created_at AS at FROM missed_records
          WHERE owner_id = @ownerId AND agent_id = @agentId
            AND created_at >= @since AND created_at < @until
          ORDER BY created_at, id`,
      )
      .all(scope) as DeveloperUsageFacts["missed"][number][];
    const actions = this.database
      .prepare(
        `SELECT id, run_id AS runId, tool, capability_ref AS capabilityRef,
                json_extract(detail, '$.zh') AS detail, title, state, basis,
                error_code AS errorCode, undo_of AS undoOf, created_at AS createdAt
           FROM action_ledger
          WHERE owner_id = @ownerId AND agent_id = @agentId
            AND created_at >= @actionsSince AND created_at < @until
          ORDER BY created_at, id`,
      )
      .all({ ...scope, actionsSince }) as DeveloperUsageFacts["actions"][number][];
    const lastActions = this.database
      .prepare(
        `SELECT capability_ref AS capabilityRef, run_id AS runId, max(created_at) AS at
           FROM action_ledger
          WHERE owner_id = @ownerId AND agent_id = @agentId AND undo_of IS NULL
          GROUP BY capability_ref ORDER BY at DESC, capability_ref`,
      )
      .all(scope) as DeveloperUsageFacts["lastActions"][number][];
    const jobs = (
      this.database
        .prepare(
          `WITH rounds AS (
             SELECT r.id, r.thread_id, r.status,
                    CAST(round((julianday(r.updated_at) - julianday(r.created_at)) * 86400000)
                      AS INTEGER) AS ms,
                    coalesce(k.diagnostic_code = @cutOff, 0) AS cut_off,
                    (SELECT sum(a.actual_cost_micros) FROM model_budget_accounts b
                       JOIN model_budget_allocations a
                         ON a.owner_id = b.owner_id AND a.agent_id = b.agent_id
                        AND a.account_id = b.account_id
                      WHERE b.owner_id = r.owner_id AND b.agent_id = r.agent_id
                        AND b.run_id = r.id) AS cost,
                    row_number() OVER (PARTITION BY r.thread_id ORDER BY r.created_at DESC, r.id DESC)
                      AS newest
               FROM runs r
               LEFT JOIN run_coordination_checkpoints k
                 ON k.owner_id = r.owner_id AND k.agent_id = r.agent_id AND k.run_id = r.id
              WHERE r.owner_id = @ownerId AND r.agent_id = @agentId
                AND (r.thread_id IN (SELECT thread_id FROM subthreads
                    WHERE owner_id = @ownerId AND agent_id = @agentId)
                  OR r.id IN (SELECT run_id FROM run_set_asides
                    WHERE owner_id = @ownerId AND agent_id = @agentId))
           ), let_past AS (
             SELECT x.*, r.created_at,
                    COALESCE(said.content_ref, asked.payload_ref) AS brief_ref
               FROM run_set_asides aside
               JOIN runs r ON r.id = aside.run_id
               JOIN rounds x ON x.id = aside.run_id
               JOIN triggers asked ON asked.id = r.trigger_id
               LEFT JOIN thread_messages said
                 ON asked.source_type = 'user_message' AND said.id = asked.source_id
                AND said.owner_id = r.owner_id AND said.agent_id = r.agent_id
              WHERE aside.owner_id = @ownerId AND aside.agent_id = @agentId
                AND r.created_at < @until
                AND NOT EXISTS (SELECT 1 FROM subthreads s WHERE s.thread_id = r.thread_id)
                AND NOT EXISTS (SELECT 1 FROM run_retries again WHERE again.retry_of_run_id = r.id)
           )
           SELECT s.thread_id AS threadId, s.opened_by_run_id AS openedByRunId, s.title,
                  s.brief_ref AS briefRef, s.status, s.stuck_at IS NOT NULL AS stuck,
                  s.approval_run_id IS NOT NULL AS waitingApproval,
                  s.budget_hit_at IS NOT NULL AS overBudget,
                  max(CASE WHEN x.newest = 1 THEN x.status END) AS lastRunStatus,
                  max(CASE WHEN x.newest = 1 THEN x.id END) AS lastRunId,
                  count(x.id) AS runs, coalesce(sum(x.cut_off), 0) AS cutOffRuns,
                  coalesce(sum(x.ms), 0) AS workedMs, coalesce(sum(x.cost), 0) AS costMicros,
                  s.created_at AS createdAt
             FROM subthreads s LEFT JOIN rounds x ON x.thread_id = s.thread_id
            WHERE s.owner_id = @ownerId AND s.agent_id = @agentId AND s.created_at < @until
              AND (s.created_at >= @since OR s.status = 'open' OR s.thread_id IN (
                SELECT thread_id FROM subthreads
                 WHERE owner_id = @ownerId AND agent_id = @agentId
                 ORDER BY created_at DESC LIMIT @remembered))
            GROUP BY s.thread_id
           UNION ALL
           SELECT thread_id, id, NULL, brief_ref,
                  CASE status WHEN 'completed' THEN 'returned' WHEN 'cancelled' THEN 'stopped'
                    WHEN 'failed' THEN 'failed' ELSE 'open' END,
                  0, status = 'awaiting_approval', 0, status, id, 1, cut_off, ms,
                  coalesce(cost, 0), created_at
             FROM let_past
            WHERE created_at >= @since OR status NOT IN ('completed', 'cancelled', 'failed')
              OR id IN (SELECT id FROM let_past ORDER BY created_at DESC LIMIT @remembered)
            ORDER BY createdAt, threadId, openedByRunId`,
        )
        .all({ ...scope, cutOff: RUN_CUT_OFF, remembered: JOBS_REMEMBERED }) as (Omit<
        DeveloperUsageFacts["jobs"][number],
        "stuck" | "waitingApproval" | "overBudget"
      > & { stuck: number; waitingApproval: number; overBudget: number })[]
    ).map((job) => ({
      ...job,
      stuck: job.stuck === 1,
      waitingApproval: job.waitingApproval === 1,
      overBudget: job.overBudget === 1,
    }));
    const lastJob = this.database
      .prepare(
        `SELECT max(at) AS at FROM (
           SELECT max(created_at) AS at FROM subthreads
            WHERE owner_id = @ownerId AND agent_id = @agentId
           UNION ALL
           SELECT max(r.created_at) FROM run_set_asides aside JOIN runs r ON r.id = aside.run_id
            WHERE aside.owner_id = @ownerId AND aside.agent_id = @agentId)`,
      )
      .get(scope) as { at: string | null };
    const reconnects = this.database
      .prepare(
        `SELECT name, updated_at AS since FROM app_connections
          WHERE owner_id = @ownerId AND agent_id = @agentId AND status = 'needs_reconnect'
         UNION ALL
         SELECT source AS name, min(updated_at) AS since FROM proactive_connections
          WHERE owner_id = @ownerId AND agent_id = @agentId AND status = 'needs_reconnect'
          GROUP BY source
          ORDER BY since`,
      )
      .all(scope) as DeveloperUsageFacts["reconnects"][number][];
    const proposals = this.database
      .prepare(
        `SELECT json_extract(value_json, '$.runId') AS runId,
                json_extract(value_json, '$.createdAt') AS createdAt,
                json_extract(value_json, '$.outcome.kind') AS outcome
           FROM product_state_records
          WHERE owner_id = @ownerId AND agent_id = @agentId AND key GLOB 'proposal:p-*'
            AND coalesce(json_extract(value_json, '$.superseded'), 0) = 0
            AND json_extract(value_json, '$.createdAt') >= @since
            AND json_extract(value_json, '$.createdAt') < @until
          ORDER BY createdAt`,
      )
      .all(scope) as DeveloperUsageFacts["proposals"][number][];
    const skillTrials = this.database
      .prepare(
        `SELECT t.name, t.source, t.state, t.created_at AS createdAt,
                  t.run_id AS runId,
                  coalesce((SELECT sum(g.spent_micros) FROM skill_trial_grades g
                    WHERE g.trial_id = t.id), 0) AS spentMicros
             FROM skill_trials t
            WHERE t.owner_id = @ownerId AND t.agent_id = @agentId
              AND t.created_at >= @since AND t.created_at < @until
            ORDER BY t.created_at, t.id`,
      )
      .all(scope) as DeveloperUsageFacts["skillTrials"];
    return {
      wakes,
      stuckWakes,
      lastWakeAt: lastWake.at,
      nextReview: nextReview ?? null,
      missed,
      actions,
      lastActions,
      jobs,
      lastJobAt: lastJob.at,
      undoneMemoryBatches,
      reconnects,
      proposals,
      skillTrials,
    };
  }

  private spendFacts(
    scope: Readonly<Record<string, string>>,
    spendSince: string,
  ): DeveloperFacts["spend"] {
    return (
      this.database
        .prepare(
          `WITH prices AS (
             SELECT provider, model, pricing_input AS input, pricing_output AS output,
                    pricing_cache_read AS cacheRead, pricing_cache_write AS cacheWrite,
                    max(reserved_at) AS at
               FROM model_invocation_identities
              WHERE owner_id = @ownerId AND agent_id = @agentId
              GROUP BY provider, model
           )
           SELECT a.reserved_at AS at,
                coalesce(a.actual_cost_micros, a.estimated_cost_micros) AS costMicros,
                a.actual_cost_micros IS NOT NULL AS confirmed,
                t.source_type AS source, b.run_id AS runId, a.model_ref AS model,
                i.model AS pricedModel, i.pricing_input AS input, i.pricing_output AS output,
                i.pricing_cache_read AS cacheRead, i.pricing_cache_write AS cacheWrite
           FROM model_budget_allocations a
           LEFT JOIN model_budget_accounts b
             ON b.owner_id = a.owner_id AND b.agent_id = a.agent_id AND b.account_id = a.account_id
           LEFT JOIN runs r ON r.owner_id = b.owner_id AND r.agent_id = b.agent_id AND r.id = b.run_id
           LEFT JOIN triggers t ON t.id = r.trigger_id
           LEFT JOIN model_invocation_identities i
             ON i.owner_id = a.owner_id AND i.agent_id = a.agent_id
            AND i.invocation_id = substr(a.operation_key, length(@operationPrefix) + 1)
            AND i.budget_operation_key = a.operation_key
          WHERE a.owner_id = @ownerId AND a.agent_id = @agentId
            AND a.status IN ('settled', 'unknown', 'started')
            AND a.reserved_at >= @spendSince AND a.reserved_at < @until
          UNION ALL
          SELECT u.occurred_at,
                 CAST(ceil(u.cache_read_tokens * p.cacheRead
                   + coalesce(u.cache_write_1h_tokens, 0) * p.input * @oneHourWriteMultiplier
                   + (u.cache_write_tokens - coalesce(u.cache_write_1h_tokens, 0)) * p.cacheWrite
                   + (u.input_tokens - u.cache_read_tokens - u.cache_write_tokens) * p.input
                   + u.output_tokens * p.output) AS INTEGER),
                 1, u.purpose, NULL, u.model, NULL, NULL, NULL, NULL, NULL
            FROM model_usage_observations u
            JOIN prices p ON p.provider = u.provider AND p.model = u.model
           WHERE u.owner_id = @ownerId AND u.agent_id = @agentId
             AND u.purpose = @unbudgetedPurpose
             AND u.occurred_at >= @spendSince AND u.occurred_at < @until
          UNION ALL
          SELECT d.drawn_at, d.cost_micros, d.confirmed, @drawingPurpose, NULL, d.model,
                 NULL, NULL, NULL, NULL, NULL
            FROM picture_drawings d
           WHERE d.owner_id = @ownerId AND d.agent_id = @agentId
             AND d.drawn_at >= @spendSince AND d.drawn_at < @until
          ORDER BY 1`,
        )
        .all({
          ...scope,
          spendSince: spendSince,
          unbudgetedPurpose: CACHE_KEEPALIVE_SPEND,
          drawingPurpose: LOOK_DRAWING_SPEND,
          oneHourWriteMultiplier: ONE_HOUR_CACHE_WRITE_INPUT_MULTIPLIER,
          operationPrefix: MODEL_INVOCATION_OPERATION_PREFIX,
        }) as SpendRow[]
    ).map(({ pricedModel, input, output, cacheRead, cacheWrite, ...entry }) => ({
      ...entry,
      confirmed: entry.confirmed === 1,
      pricedAs:
        pricedModel === null ? null : { model: pricedModel, input, output, cacheRead, cacheWrite },
    }));
  }

  private readFacts(input: DeveloperFactsInput): DeveloperFacts {
    const scope = {
      ownerId: input.ownerId,
      agentId: input.agentId,
      since: input.since,
      until: input.until,
    };
    const runs = (
      this.database
        .prepare(
          `SELECT r.id, r.created_at AS createdAt, r.updated_at AS updatedAt, r.status,
                  t.source_type AS source, f.first_text_at AS firstTextAt,
                  start.started_at AS startedAt,
                  start.waited_for_run_id IS NOT NULL AS waitedForOthers,
                  (SELECT count(*) FROM tool_call_observations c
                    WHERE c.owner_id = r.owner_id AND c.agent_id = r.agent_id AND c.run_id = r.id) AS toolCalls,
                  (SELECT count(*) FROM tool_call_observations c
                    WHERE c.owner_id = r.owner_id AND c.agent_id = r.agent_id AND c.run_id = r.id
                      AND c.outcome = 'failed') AS toolFailures,
                  EXISTS (SELECT 1 FROM owner_run_stops s
                    WHERE s.owner_id = r.owner_id AND s.agent_id = r.agent_id AND s.run_id = r.id) AS stopped,
                  (SELECT count(*) FROM approval_requests a
                    WHERE a.owner_id = r.owner_id AND a.agent_id = r.agent_id AND a.run_id = r.id
                      AND a.status = 'denied') AS denied,
                  CASE WHEN r.status = 'failed' THEN k.diagnostic_code END AS failureCode,
                  COALESCE(m.content_ref, t.payload_ref) AS questionRef,
                  (SELECT COALESCE(s.title, s.matter) FROM subthreads s
                    WHERE s.thread_id = r.thread_id AND s.owner_id = r.owner_id
                      AND s.agent_id = r.agent_id) AS subthreadTitle,
                  CASE WHEN e.run_id IS NOT NULL THEN json_object(
                    'kind', e.ending, 'stepsSucceeded', e.steps_succeeded,
                    'stepsFailed', e.steps_failed, 'waiting', e.waiting, 'wentOn', e.went_on,
                    'wouldGoOn', json(CASE e.would_go_on WHEN 1 THEN 'true' ELSE 'false' END),
                    'firstGap', e.first_gap) END AS ending
             FROM runs r JOIN triggers t ON t.id = r.trigger_id
             LEFT JOIN run_starts start ON start.run_id = r.id
             LEFT JOIN run_first_text_observations f
               ON f.owner_id = r.owner_id AND f.agent_id = r.agent_id AND f.run_id = r.id
             LEFT JOIN run_coordination_checkpoints k
               ON k.owner_id = r.owner_id AND k.agent_id = r.agent_id AND k.run_id = r.id
             LEFT JOIN run_ending_observations e
               ON e.owner_id = r.owner_id AND e.agent_id = r.agent_id AND e.run_id = r.id
             LEFT JOIN thread_messages m
               ON t.source_type = 'user_message' AND m.id = t.source_id
              AND m.owner_id = r.owner_id AND m.agent_id = r.agent_id
            WHERE r.owner_id = @ownerId AND r.agent_id = @agentId
              AND r.created_at >= @since AND r.created_at < @until
            ORDER BY r.created_at`,
        )
        .all(scope) as (Omit<
        DeveloperFacts["runs"][number],
        "stopped" | "waitedForOthers" | "ending"
      > & {
        stopped: number;
        waitedForOthers: number;
        ending: string | null;
      })[]
    ).map((run) => ({
      ...run,
      stopped: run.stopped === 1,
      waitedForOthers: run.waitedForOthers === 1,
      ending:
        run.ending === null
          ? null
          : (JSON.parse(run.ending) as DeveloperFacts["runs"][number]["ending"]),
    }));
    const calls = (
      this.database
        .prepare(
          `SELECT u.run_id AS runId, u.invocation_id AS invocationId, u.occurred_at AS occurredAt,
                  u.purpose, u.provider, u.model, u.input_tokens AS inputTokens,
                  u.output_tokens AS outputTokens, u.cache_read_tokens AS cacheReadTokens,
                  u.cache_write_tokens AS cacheWriteTokens,
                  u.cache_write_5m_tokens AS cacheWrite5mTokens,
                  u.cache_write_1h_tokens AS cacheWrite1hTokens,
                  u.cache_reported AS cacheReported,
                  s.invocation_id IS NOT NULL AS shapeRecorded,
                  s.compared_invocation_id AS comparedInvocationId, s.miss_cause AS missCause,
                  s.missed_tokens AS missedTokens, i.pricing_input AS inputPrice,
                  i.pricing_cache_read AS cacheReadPrice,
                  i.pricing_cache_write AS cacheWritePrice
             FROM model_usage_observations u
             LEFT JOIN model_request_shapes s
               ON s.owner_id = u.owner_id AND s.agent_id = u.agent_id AND s.run_id = u.run_id
              AND s.invocation_id = u.invocation_id
             LEFT JOIN model_invocation_identities i
               ON i.owner_id = u.owner_id AND i.agent_id = u.agent_id AND i.run_id = u.run_id
              AND i.invocation_id = u.invocation_id
            WHERE u.owner_id = @ownerId AND u.agent_id = @agentId
              AND u.occurred_at >= strftime('%Y-%m-%dT%H:%M:%fZ', @since, '-1 hour')
              AND u.occurred_at < @until
            ORDER BY u.occurred_at`,
        )
        .all(scope) as (Omit<DeveloperFacts["calls"][number], "cacheReported" | "shapeRecorded"> & {
        cacheReported: number;
        shapeRecorded: number;
      })[]
    ).map((call) => ({
      ...call,
      cacheReported: call.cacheReported === 1,
      shapeRecorded: call.shapeRecorded === 1,
    }));
    const invocations = this.database
      .prepare(
        `SELECT i.run_id AS runId, i.invocation_id AS invocationId, i.started_at AS startedAt,
                coalesce(i.settled_at, i.observed_at, i.released_at) AS endedAt, i.status,
                i.reason_code AS reasonCode, p.first_chunk_at AS firstChunkAt
           FROM model_invocation_identities i
           LEFT JOIN model_request_parts p
             ON p.owner_id = i.owner_id AND p.agent_id = i.agent_id AND p.run_id = i.run_id
            AND p.invocation_id = i.invocation_id
          WHERE i.owner_id = @ownerId AND i.agent_id = @agentId AND i.started_at IS NOT NULL
            AND i.started_at >= @since AND i.started_at < @until
          ORDER BY i.started_at`,
      )
      .all(scope) as DeveloperFacts["invocations"][number][];
    const tools = this.database
      .prepare(
        `SELECT run_id AS runId, tool_call_id AS toolCallId, tool, outcome, error_code AS errorCode,
                duration_ms AS durationMs, occurred_at AS occurredAt
           FROM tool_call_observations
          WHERE owner_id = @ownerId AND agent_id = @agentId
            AND occurred_at >= @since AND occurred_at < @until
          ORDER BY occurred_at, run_id, tool_call_id`,
      )
      .all(scope) as DeveloperFacts["tools"][number][];
    const spend = this.spendFacts(scope, input.spendSince);
    const releases = this.database
      .prepare(
        `SELECT release, started_at AS startedAt FROM service_release_starts
          WHERE owner_id = @ownerId AND agent_id = @agentId
            AND started_at >= coalesce((SELECT max(started_at) FROM service_release_starts
                                         WHERE owner_id = @ownerId AND agent_id = @agentId
                                           AND started_at < @since), @since)
            AND started_at < @until
          ORDER BY started_at`,
      )
      .all(scope) as DeveloperFacts["releases"][number][];
    const appReports = this.database
      .prepare(
        `SELECT entry_id AS entryId, kind, occurred_at AS occurredAt, duration_ms AS durationMs,
                platform, app_version AS appVersion, app_build AS appBuild, call_stack AS callStack
           FROM app_reports
          WHERE owner_id = @ownerId AND agent_id = @agentId
            AND occurred_at >= @since AND occurred_at < @until
          ORDER BY occurred_at, entry_id`,
      )
      .all(scope) as DeveloperFacts["appReports"][number][];
    const appScrolls = this.database
      .prepare(
        `SELECT source, screen, period_start AS periodStart, period_end AS periodEnd,
                scroll_ms AS scrollMs, hitch_ms AS hitchMs,
                hitch_ratio_ms_per_s AS hitchRatioMsPerS, platform, app_version AS appVersion,
                app_build AS appBuild
           FROM app_scroll_hitches
          WHERE owner_id = @ownerId AND agent_id = @agentId
            AND period_end >= @since AND period_end < @until
          ORDER BY period_end, entry_id`,
      )
      .all(scope) as DeveloperFacts["appScrolls"][number][];
    const processes = this.database
      .prepare(
        `SELECT started_at AS startedAt, release, last_sample_at AS lastSampleAt,
                stopped_at AS stoppedAt
           FROM service_processes
          WHERE owner_id = @ownerId AND agent_id = @agentId AND started_at < @until
            AND coalesce(stopped_at, last_sample_at, started_at) >= @since
          ORDER BY started_at`,
      )
      .all(scope) as DeveloperFacts["processes"][number][];
    const memoryRuns = this.database
      .prepare(
        `WITH dreams AS (
           SELECT * FROM memory_change_batches
            WHERE owner_id = @ownerId AND agent_id = @agentId AND kind = 'dream' AND undone_at IS NULL
         ),
         shown AS (
           SELECT b.*,
                  (SELECT p.source_through_at || char(31) || p.source_through_message_id FROM dreams p
                    WHERE b.source_through_at IS NOT NULL AND p.source_through_at IS NOT NULL
                      AND (p.source_through_at < b.source_through_at
                        OR (p.source_through_at = b.source_through_at
                          AND p.source_through_message_id < b.source_through_message_id))
                    ORDER BY p.source_through_at DESC, p.source_through_message_id DESC LIMIT 1) AS previous
             FROM dreams b
            WHERE b.started_at < @until AND coalesce(b.finished_at, b.started_at) >= @since
            ORDER BY coalesce(b.finished_at, b.started_at) DESC, b.id ASC
            LIMIT ${MEMORY_RUNS_SHOWN}
         )
         SELECT s.id, s.status, s.attempts, s.charged_attempts AS chargedAttempts,
                s.error_code AS errorCode, s.started_at AS startedAt, s.finished_at AS finishedAt,
                substr(s.previous, 1, instr(s.previous, char(31)) - 1) AS fromAt,
                s.source_through_at AS throughAt,
                CASE WHEN s.source_through_at IS NULL THEN 0 ELSE (
                  SELECT count(*) FROM thread_messages m JOIN threads t ON t.id = m.thread_id
                   WHERE ${DREAM_SOURCE_MESSAGE}
                     AND (m.committed_at < s.source_through_at
                       OR (m.committed_at = s.source_through_at AND m.id <= s.source_through_message_id))
                     AND (s.previous IS NULL
                       OR m.committed_at || char(31) || m.id > s.previous)
                ) END AS messages
           FROM shown s
          ORDER BY coalesce(s.finished_at, s.started_at) DESC, s.id ASC`,
      )
      .all(scope) as (Omit<DeveloperFacts["memoryRuns"][number], "fromAt"> & {
      fromAt: string | null;
    })[];
    const skippedMessages = this.database
      .prepare(
        `SELECT b.id AS batchId, k.thread_id AS threadId, k.id AS messageId,
                k.committed_at AS sentAt, b.finished_at AS gaveUpAt,
                b.charged_attempts AS chargedAttempts, b.error_code AS errorCode
           FROM memory_change_batches b
           JOIN thread_messages k ON k.id = (
             SELECT m.id FROM thread_messages m JOIN threads t ON t.id = m.thread_id
              WHERE ${DREAM_SOURCE_MESSAGE} AND m.role = 'owner'
                AND (m.committed_at < b.source_through_at
                  OR (m.committed_at = b.source_through_at AND m.id <= b.source_through_message_id))
              ORDER BY m.committed_at DESC, m.id DESC LIMIT 1)
          WHERE b.owner_id = @ownerId AND b.agent_id = @agentId AND b.kind = 'dream'
            AND b.status = 'gave_up' AND b.undone_at IS NULL AND b.source_through_at IS NOT NULL
          ORDER BY k.committed_at DESC, k.id DESC
          LIMIT ${SKIPPED_MESSAGES_SHOWN}`,
      )
      .all({
        ownerId: input.ownerId,
        agentId: input.agentId,
      }) as DeveloperFacts["skippedMessages"][number][];
    const starts = new Map(
      (
        this.database
          .prepare("SELECT metric, started_at AS startedAt FROM developer_recording_starts")
          .all() as { metric: string; startedAt: string }[]
      ).map((start) => [start.metric, start.startedAt]),
    );
    return {
      usage: this.readUsage(scope, input.actionsSince),
      runs,
      calls,
      invocations,
      tools,
      spend,
      releases,
      appReports,
      appScrolls,
      processes,
      memoryRuns: memoryRuns.map((run) => ({ ...run, fromAt: run.fromAt || null })),
      skippedMessages,
      recordingStarts: {
        ownerStops: starts.get("owner_stops") ?? null,
        toolCalls: starts.get("tool_calls") ?? null,
      },
    };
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
          countOrNull(entry.durationMs) &&
          callStackFits(entry.kind, entry.callStack),
      )
    )
      this.fail("INVALID_INPUT", "An app report needs a scope, the app and valid entries");
    const insert = this.database.prepare(
      `INSERT INTO app_reports (
         owner_id, agent_id, entry_id, kind, occurred_at, duration_ms,
         platform, app_version, app_build, os_version, received_at, call_stack
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (owner_id, agent_id, entry_id) DO UPDATE SET call_stack = excluded.call_stack
       WHERE app_reports.call_stack IS NULL AND excluded.call_stack IS NOT NULL
         AND app_reports.kind = excluded.kind`,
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
          entry.callStack ?? null,
        ).changes;
      return added;
    })();
  }

  private recordAppScroll(input: AppScrollReport): number {
    const label = (value: unknown, limit: number) =>
      typeof value === "string" && value.trim().length > 0 && value.length <= limit;
    const time = (value: unknown) => typeof value === "string" && TIME.test(value);
    if (
      !scoped(input) ||
      !time(input.receivedAt) ||
      (input.platform !== "ios" && input.platform !== "macos") ||
      !label(input.appVersion, 40) ||
      !label(input.appBuild, 40) ||
      !label(input.osVersion, 40) ||
      !Array.isArray(input.entries) ||
      input.entries.length > APP_SCROLL_MAXIMUM_ENTRIES ||
      !input.entries.every(
        (entry) =>
          label(entry?.entryId, 200) &&
          APP_SCROLL_SOURCES.includes(entry.source) &&
          (entry.screen === null || label(entry.screen, 200)) &&
          time(entry.periodStart) &&
          time(entry.periodEnd) &&
          entry.periodEnd >= entry.periodStart &&
          countOrNull(entry.scrollMs) &&
          countOrNull(entry.hitchMs) &&
          typeof entry.hitchRatioMsPerS === "number" &&
          Number.isFinite(entry.hitchRatioMsPerS) &&
          entry.hitchRatioMsPerS >= 0 &&
          entry.hitchRatioMsPerS <= APP_SCROLL_MAXIMUM_HITCH_RATIO,
      )
    )
      this.fail("INVALID_INPUT", "A scroll report needs a scope, the app and valid entries");
    const insert = this.database.prepare(
      `INSERT OR IGNORE INTO app_scroll_hitches (
         owner_id, agent_id, entry_id, source, screen, period_start, period_end,
         scroll_ms, hitch_ms, hitch_ratio_ms_per_s,
         platform, app_version, app_build, os_version, received_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    return this.database.transaction(() => {
      let added = 0;
      for (const entry of input.entries)
        added += insert.run(
          input.ownerId,
          input.agentId,
          entry.entryId,
          entry.source,
          entry.screen,
          entry.periodStart,
          entry.periodEnd,
          entry.scrollMs,
          entry.hitchMs,
          entry.hitchRatioMsPerS,
          input.platform,
          input.appVersion,
          input.appBuild,
          input.osVersion,
          input.receivedAt,
        ).changes;
      return added;
    })();
  }

  private readStepDuration(input: RunStepDurationInput): RunStepDuration {
    const durations = (
      this.database
        .prepare(`WITH events AS (
          SELECT t.run_id, t.sequence, t.occurred_at, t.event_type
          FROM runs r JOIN trace_events t
            ON t.run_id = r.id AND t.owner_id = r.owner_id AND t.agent_id = r.agent_id
          WHERE r.owner_id = @ownerId AND r.agent_id = @agentId
            AND r.created_at >= @since AND r.created_at < @until
            AND t.event_type IN ('runtime.model_started', 'runtime.tool_intent', 'runtime.completed')
        ), starts AS (
          SELECT run_id, MIN(sequence) AS sequence, occurred_at
          FROM events WHERE event_type = 'runtime.model_started' GROUP BY run_id
        ), steps AS (
          SELECT run_id, occurred_at,
            LAG(occurred_at) OVER (PARTITION BY run_id ORDER BY sequence) AS previous_at
          FROM events WHERE event_type <> 'runtime.model_started'
        )
        SELECT CAST(ROUND((julianday(steps.occurred_at)
          - julianday(COALESCE(steps.previous_at, starts.occurred_at))) * 86400000) AS INTEGER) AS ms
        FROM steps LEFT JOIN starts ON starts.run_id = steps.run_id
        WHERE COALESCE(steps.previous_at, starts.occurred_at) IS NOT NULL
        ORDER BY ms`)
        .all(input) as { ms: number }[]
    ).map((row) => Math.max(0, row.ms));
    if (durations.length === 0) return { samples: 0, quantileMs: null };
    const index = Math.min(durations.length - 1, Math.ceil(input.quantile * durations.length) - 1);
    return { samples: durations.length, quantileMs: durations[index] ?? null };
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
}
