import {
  cacheMiss,
  MODEL_REQUEST_PART_SECTIONS,
  MODEL_USAGE_PURPOSES,
  type ModelRequestParts,
  type ModelRequestShape,
  type ModelToolLoading,
  type ModelUsageObservation,
  type ModelUsageStorePort,
  type ToolAppendCall,
  type ToolAppendOutcomes,
  type ToolUsageStats,
  toolAppendOutcomes,
} from "@himawari-agent/application/model-usage";
import type Database from "better-sqlite3";
import type { SqliteApplicationFailure } from "./sqlite-durable-operations.js";

type RecordInput = Parameters<ModelUsageStorePort["record"]>[0];
type ToolAppendQuery = Parameters<NonNullable<ModelUsageStorePort["toolAppendOutcomes"]>>[0];

function count(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function validTime(value: string): boolean {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
}

const DIGEST = /^[0-9a-f]{16}$/u;

function validShape(shape: ModelRequestShape): boolean {
  return (
    DIGEST.test(shape.system) &&
    DIGEST.test(shape.tools) &&
    DIGEST.test(shape.settings) &&
    Array.isArray(shape.messages) &&
    shape.messages.every((message) => typeof message === "string" && DIGEST.test(message)) &&
    (shape.compactionSummaryAt === null ||
      (Number.isSafeInteger(shape.compactionSummaryAt) &&
        shape.compactionSummaryAt >= 0 &&
        shape.compactionSummaryAt < shape.messages.length))
  );
}

const PART_DIGEST = /^[0-9a-f]{32}$/u;
const PART_LABEL_MAXIMUM = 160;

function label(value: unknown): boolean {
  return typeof value === "string" && value.trim().length > 0 && value.length <= PART_LABEL_MAXIMUM;
}

function validParts(parts: ModelRequestParts): boolean {
  return (
    Array.isArray(parts) &&
    parts.every(
      (part) =>
        (MODEL_REQUEST_PART_SECTIONS as readonly string[]).includes(part.section) &&
        label(part.kind) &&
        label(part.name) &&
        count(part.weight) &&
        PART_DIGEST.test(part.digest),
    )
  );
}

function validToolLoading(loading: ModelToolLoading): boolean {
  return (
    Array.isArray(loading.opening) &&
    loading.opening.every(label) &&
    Array.isArray(loading.deferred) &&
    loading.deferred.every((tool) => label(tool.name) && count(tool.weight)) &&
    typeof loading.appended === "boolean" &&
    count(loading.reloads)
  );
}

function valid(input: ModelUsageObservation): boolean {
  return (
    (MODEL_USAGE_PURPOSES as readonly string[]).includes(input.purpose) &&
    (input.source === "model-port" || input.source === "agent-stream") &&
    input.invocationId.trim().length > 0 &&
    input.provider.trim().length > 0 &&
    input.model.trim().length > 0 &&
    count(input.inputTokens) &&
    count(input.outputTokens) &&
    count(input.cacheReadTokens) &&
    count(input.cacheWriteTokens) &&
    input.cacheReadTokens <= input.inputTokens &&
    input.cacheWriteTokens <= input.inputTokens - input.cacheReadTokens &&
    (input.cacheReported || (input.cacheReadTokens === 0 && input.cacheWriteTokens === 0)) &&
    (input.cacheWriteTiers === undefined ||
      (count(input.cacheWriteTiers.fiveMinuteTokens) &&
        count(input.cacheWriteTiers.oneHourTokens) &&
        input.cacheWriteTiers.fiveMinuteTokens + input.cacheWriteTiers.oneHourTokens <=
          input.inputTokens - input.cacheReadTokens)) &&
    validTime(input.occurredAt) &&
    (input.requestShape === undefined || validShape(input.requestShape)) &&
    (input.firstChunkAt === undefined || validTime(input.firstChunkAt)) &&
    (input.requestParts === undefined || validParts(input.requestParts)) &&
    (input.toolLoading === undefined || validToolLoading(input.toolLoading))
  );
}

export class SqliteModelUsageOperations {
  private readonly database: Database.Database;
  private readonly fail: SqliteApplicationFailure;
  private readonly assertDiskHeadroom: () => void;

  constructor(
    database: Database.Database,
    fail: SqliteApplicationFailure,
    assertDiskHeadroom: () => void,
  ) {
    this.database = database;
    this.fail = fail;
    this.assertDiskHeadroom = assertDiskHeadroom;
  }

  execute(operation: string, payload: unknown): unknown {
    switch (operation) {
      case "modelUsage.record":
        return this.record(payload as RecordInput);
      case "modelUsage.toolUsageStats":
        return this.toolUsageStats(payload as { ownerId: string; agentId: string; since: string });
      case "modelUsage.toolAppendOutcomes":
        return this.toolAppendOutcomes(payload as ToolAppendQuery);
      case "modelUsage.toolsCalledSinceEarlierCompaction":
        return this.toolsCalledSinceEarlierCompaction(
          payload as { ownerId: string; agentId: string; threadId: string },
        );
      case "modelUsage.isFollowUpTurn":
        return this.isFollowUpTurn(payload as { ownerId: string; agentId: string; runId: string });
      default:
        return this.fail("PORT_INVALID_OPERATION", `Unknown model usage operation ${operation}`);
    }
  }

  private toolUsageStats(input: {
    ownerId: string;
    agentId: string;
    since: string;
  }): ToolUsageStats {
    if (!validTime(input.since))
      this.fail("PORT_INVALID_OPERATION", "Tool usage window is invalid");
    const scope = [input.ownerId, input.agentId, input.since] as const;
    const chat = this.database
      .prepare(
        `SELECT count(DISTINCT run_id) AS runs, count(*) AS modelCalls,
                coalesce(sum(input_tokens), 0) AS inputTokens
           FROM model_usage_observations
          WHERE owner_id = ? AND agent_id = ? AND occurred_at >= ? AND purpose = 'chat'`,
      )
      .get(...scope) as { runs: number; modelCalls: number; inputTokens: number };
    const compaction = this.database
      .prepare(
        `SELECT count(*) AS compactions, coalesce(sum(input_tokens), 0) AS compactionInputTokens,
                coalesce(sum(output_tokens), 0) AS compactionOutputTokens
           FROM model_usage_observations
          WHERE owner_id = ? AND agent_id = ? AND occurred_at >= ? AND purpose = 'compaction'`,
      )
      .get(...scope) as {
      compactions: number;
      compactionInputTokens: number;
      compactionOutputTokens: number;
    };
    const tools = this.database
      .prepare(
        `SELECT c.tool AS tool, count(DISTINCT c.run_id) AS runs
           FROM tool_call_observations c
          WHERE c.owner_id = ? AND c.agent_id = ? AND c.occurred_at >= ?
            AND EXISTS (
              SELECT 1 FROM model_usage_observations u
               WHERE u.owner_id = c.owner_id AND u.agent_id = c.agent_id
                 AND u.run_id = c.run_id AND u.purpose = 'chat'
            )
          GROUP BY c.tool ORDER BY c.tool`,
      )
      .all(...scope) as { tool: string; runs: number }[];
    return {
      ...chat,
      ...compaction,
      toolRuns: Object.fromEntries(tools.map(({ tool, runs }) => [tool, runs])),
    };
  }

  private toolAppendOutcomes(input: ToolAppendQuery): ToolAppendOutcomes {
    if (!validTime(input.since))
      this.fail("PORT_INVALID_OPERATION", "Tool append window is invalid");
    const calls = this.database
      .prepare(
        `SELECT u.run_id AS runId, u.input_tokens AS inputTokens,
                u.cache_read_tokens AS cacheReadTokens, u.cache_reported AS cacheReported,
                u.occurred_at AS occurredAt, p.parts AS parts
           FROM (SELECT DISTINCT run_id FROM tool_call_observations
                  WHERE owner_id = ? AND agent_id = ? AND occurred_at >= ?
                    AND (tool = ? OR outcome = 'not_dispatched')) loading
           JOIN model_usage_observations u
             ON u.owner_id = ? AND u.agent_id = ? AND u.run_id = loading.run_id
           JOIN model_request_parts p
             ON p.owner_id = u.owner_id AND p.agent_id = u.agent_id
            AND p.run_id = u.run_id AND p.invocation_id = u.invocation_id
          WHERE u.purpose = 'chat' AND u.provider = ? AND u.model = ? AND p.parts IS NOT NULL
          ORDER BY u.run_id, u.occurred_at`,
      )
      .all(
        input.ownerId,
        input.agentId,
        input.since,
        input.searchTool,
        input.ownerId,
        input.agentId,
        input.provider,
        input.model,
      ) as {
      runId: string;
      inputTokens: number;
      cacheReadTokens: number;
      cacheReported: number;
      occurredAt: string;
      parts: string;
    }[];
    const runs = new Map<string, ToolAppendCall[]>();
    for (const { runId, cacheReported, parts, ...call } of calls)
      runs.set(runId, [
        ...(runs.get(runId) ?? []),
        {
          ...call,
          cacheReported: cacheReported === 1,
          appendedTools: (JSON.parse(parts) as [string, string][]).filter(
            ([section, kind]) => section !== "tools" && kind === "tool",
          ).length,
        },
      ]);
    return [...runs.values()]
      .map(toolAppendOutcomes)
      .reduce((total, { kept, lost }) => ({ kept: total.kept + kept, lost: total.lost + lost }), {
        kept: 0,
        lost: 0,
      });
  }

  private toolsCalledSinceEarlierCompaction(input: {
    ownerId: string;
    agentId: string;
    threadId: string;
  }): readonly string[] {
    const compactions = this.database
      .prepare(
        `SELECT u.run_id AS runId, max(u.occurred_at) AS compactedAt
           FROM runs r JOIN model_usage_observations u
             ON u.owner_id = r.owner_id AND u.agent_id = r.agent_id AND u.run_id = r.id
          WHERE r.owner_id = ? AND r.agent_id = ? AND r.thread_id = ? AND u.purpose = 'compaction'
          GROUP BY u.run_id ORDER BY compactedAt DESC LIMIT 2`,
      )
      .all(input.ownerId, input.agentId, input.threadId) as { compactedAt: string }[];
    const tools = this.database
      .prepare(
        `SELECT DISTINCT c.tool AS tool
           FROM runs r JOIN tool_call_observations c
             ON c.owner_id = r.owner_id AND c.agent_id = r.agent_id AND c.run_id = r.id
          WHERE r.owner_id = ? AND r.agent_id = ? AND r.thread_id = ?
            AND c.outcome <> 'not_dispatched' AND c.occurred_at > ?
          ORDER BY c.tool`,
      )
      .all(input.ownerId, input.agentId, input.threadId, compactions[1]?.compactedAt ?? "") as {
      tool: string;
    }[];
    return tools.map(({ tool }) => tool);
  }

  private isFollowUpTurn(input: { ownerId: string; agentId: string; runId: string }): boolean {
    return (
      this.database
        .prepare(
          `SELECT 1 FROM runs r JOIN runs earlier
             ON earlier.owner_id = r.owner_id AND earlier.agent_id = r.agent_id
            AND earlier.thread_id = r.thread_id AND earlier.id <> r.id
            AND earlier.created_at < r.created_at
           WHERE r.owner_id = ? AND r.agent_id = ? AND r.id = ? LIMIT 1`,
        )
        .get(input.ownerId, input.agentId, input.runId) !== undefined
    );
  }

  private record(input: RecordInput): void {
    if (!valid(input)) {
      this.fail("PORT_INVALID_OPERATION", "Model usage observation is invalid");
    }
    this.assertDiskHeadroom();
    this.database
      .prepare(
        `INSERT OR IGNORE INTO model_usage_observations (
          owner_id, agent_id, run_id, invocation_id, purpose, source, provider, model,
          input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cache_reported,
          occurred_at, cache_write_5m_tokens, cache_write_1h_tokens
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.ownerId,
        input.agentId,
        input.runId,
        input.invocationId,
        input.purpose,
        input.source,
        input.provider,
        input.model,
        input.inputTokens,
        input.outputTokens,
        input.cacheReadTokens,
        input.cacheWriteTokens,
        input.cacheReported ? 1 : 0,
        input.occurredAt,
        input.cacheWriteTiers?.fiveMinuteTokens ?? null,
        input.cacheWriteTiers?.oneHourTokens ?? null,
      );
    if (input.requestShape !== undefined) this.recordShape(input, input.requestShape);
    if (input.toolLoading !== undefined)
      this.database
        .prepare(
          `INSERT OR IGNORE INTO model_request_tool_loading (
            owner_id, agent_id, run_id, invocation_id, opening, deferred, appended, reloads
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          input.ownerId,
          input.agentId,
          input.runId,
          input.invocationId,
          JSON.stringify(input.toolLoading.opening),
          JSON.stringify(input.toolLoading.deferred.map(({ name, weight }) => [name, weight])),
          input.toolLoading.appended ? 1 : 0,
          input.toolLoading.reloads,
        );
    if (input.firstChunkAt !== undefined || input.requestParts !== undefined)
      this.database
        .prepare(
          `INSERT OR IGNORE INTO model_request_parts (
            owner_id, agent_id, run_id, invocation_id, first_chunk_at, parts
          ) VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(
          input.ownerId,
          input.agentId,
          input.runId,
          input.invocationId,
          input.firstChunkAt ?? null,
          input.requestParts === undefined
            ? null
            : JSON.stringify(
                input.requestParts.map((part) => [
                  part.section,
                  part.kind,
                  part.name,
                  part.weight,
                  part.digest,
                ]),
              ),
        );
  }

  private recordShape(input: RecordInput, shape: ModelRequestShape): void {
    const run = this.database
      .prepare(
        "SELECT thread_id AS threadId FROM runs WHERE owner_id = ? AND agent_id = ? AND id = ?",
      )
      .get(input.ownerId, input.agentId, input.runId) as { threadId: string | null } | undefined;
    const threadId = run?.threadId ?? null;
    const previous =
      threadId === null
        ? undefined
        : (this.database
            .prepare(
              `SELECT s.invocation_id AS invocationId, s.shape AS shape, o.provider AS provider,
                      o.model AS model, o.input_tokens AS inputTokens
                 FROM model_request_shapes s
                 JOIN model_usage_observations o
                   ON o.owner_id = s.owner_id AND o.agent_id = s.agent_id
                  AND o.run_id = s.run_id AND o.invocation_id = s.invocation_id
                WHERE s.owner_id = ? AND s.agent_id = ? AND s.thread_id = ? AND s.purpose = ?
                  AND s.occurred_at <= ? AND s.invocation_id <> ?
                ORDER BY s.occurred_at DESC LIMIT 1`,
            )
            .get(
              input.ownerId,
              input.agentId,
              threadId,
              input.purpose,
              input.occurredAt,
              input.invocationId,
            ) as
            | {
                invocationId: string;
                shape: string;
                provider: string;
                model: string;
                inputTokens: number;
              }
            | undefined);
    const miss =
      previous === undefined
        ? null
        : cacheMiss(
            {
              provider: previous.provider,
              model: previous.model,
              inputTokens: previous.inputTokens,
              cacheReadTokens: 0,
              cacheReported: true,
              shape: JSON.parse(previous.shape) as ModelRequestShape,
            },
            {
              provider: input.provider,
              model: input.model,
              inputTokens: input.inputTokens,
              cacheReadTokens: input.cacheReadTokens,
              cacheReported: input.cacheReported,
              shape,
            },
          );
    this.database
      .prepare(
        `INSERT OR IGNORE INTO model_request_shapes (
          owner_id, agent_id, run_id, invocation_id, thread_id, purpose, shape,
          compared_invocation_id, miss_cause, missed_tokens, occurred_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.ownerId,
        input.agentId,
        input.runId,
        input.invocationId,
        threadId,
        input.purpose,
        JSON.stringify({
          system: shape.system,
          tools: shape.tools,
          settings: shape.settings,
          messages: shape.messages,
          compactionSummaryAt: shape.compactionSummaryAt,
        }),
        previous?.invocationId ?? null,
        miss?.cause ?? null,
        miss?.missedTokens ?? null,
        input.occurredAt,
      );
  }
}
