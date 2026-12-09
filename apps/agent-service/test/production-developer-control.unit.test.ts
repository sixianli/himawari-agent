import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ConfiguredModelDescriptor } from "@himawari-agent/application";
import { gatewayV2MessageSchema } from "@himawari-agent/gateway-contracts";
import {
  openQualifiedDatabase,
  SqliteProductStateRepository,
} from "@himawari-agent/persistence-sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { ProductionDeveloperControl } from "../src/production-developer-control.js";
import { recordingOwnerStops } from "../src/production-owner-stops.js";

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

const NOW = "2026-12-08T00:00:00.000Z";

const PRIMARY = {
  ref: "model-primary",
  role: "primary",
  provider: "magpie",
  model: "group/himawari-main",
  version: "v1",
  disclosure: "local_only",
  secretRef: null,
  capabilities: ["text"],
  cost: { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 1.25 },
  priority: 1,
  name: "primary",
  api: "openai-completions",
  reasoning: false,
  input: ["text"],
  contextWindow: 8192,
  maxTokens: 1024,
} as const satisfies ConfiguredModelDescriptor;

function seed(databasePath: string): void {
  const database = openQualifiedDatabase(databasePath);
  try {
    database.prepare("INSERT INTO owners (id, revision) VALUES ('o', 0)").run();
    database.prepare("INSERT INTO agents (id, owner_id, revision) VALUES ('a', 'o', 0)").run();
    database
      .prepare(
        `INSERT INTO payloads (ref, owner_id, agent_id, classification, storage_kind, ciphertext,
           content_digest, encryption_algorithm, key_ref, lifecycle_state, created_at, content_type)
         VALUES ('p', 'o', 'a', 'private', 'sqlite_blob', X'00', 'sha256:p', 'fixture',
           'fixture-key', 'active', ?, 'text/plain')`,
      )
      .run(NOW);
    const run = (id: string, source: string, status: string, createdAt: string, ms: number) => {
      const updatedAt = new Date(Date.parse(createdAt) + ms).toISOString();
      database
        .prepare(
          `INSERT INTO triggers (id, owner_id, agent_id, thread_id, idempotency_key, source_type,
             source_id, payload_ref, source_proof_ref, occurred_at)
           VALUES (?, 'o', 'a', NULL, ?, ?, 'source', 'p', 'proof', ?)`,
        )
        .run(`t-${id}`, `key-${id}`, source, createdAt);
      database
        .prepare(
          `INSERT INTO runs (id, owner_id, agent_id, thread_id, session_id, trigger_id, revision,
             status, created_at, updated_at)
           VALUES (?, 'o', 'a', NULL, 'session', ?, 0, ?, ?, ?)`,
        )
        .run(id, `t-${id}`, status, createdAt, updatedAt);
    };
    run("late-tokyo-day-one", "user_message", "completed", "2026-12-01T14:59:00.000Z", 1000);
    run("early-tokyo-day-two", "user_message", "completed", "2026-12-01T15:01:00.000Z", 3000);
    run("failed", "schedule", "failed", "2026-12-05T00:00:00.000Z", 9000);
    run("waiting", "external_event", "awaiting_approval", "2026-12-06T00:00:00.000Z", 1000);
    run("previous", "user_message", "failed", "2026-11-28T00:00:00.000Z", 1000);
    const usage = (invocation: string, input: number, cacheRead: number, reported: number) =>
      database
        .prepare(
          `INSERT INTO model_usage_observations (owner_id, agent_id, run_id, invocation_id, purpose,
             source, provider, model, input_tokens, output_tokens, cache_read_tokens,
             cache_write_tokens, cache_reported, occurred_at)
           VALUES ('o', 'a', 'failed', ?, 'chat', 'agent-stream', 'magpie', 'group/himawari-main',
             ?, 100, ?, 0, ?, '2026-12-05T00:00:01.000Z')`,
        )
        .run(invocation, input, cacheRead, reported);
    usage("reported", 2000, 1500, 1);
    usage("unreported", 1000, 0, 0);
    database
      .prepare(
        `INSERT INTO model_usage_observations (owner_id, agent_id, run_id, invocation_id, purpose,
           source, provider, model, input_tokens, output_tokens, cache_read_tokens,
           cache_write_tokens, cache_reported, occurred_at)
         VALUES ('o', 'a', 'failed', 'unpriced', 'memory-capture', 'model-port', 'other',
           'not-configured', 500, 10, 0, 0, 0, '2026-12-05T00:00:02.000Z')`,
      )
      .run();
    const release = (name: string, at: string) =>
      database
        .prepare(
          `INSERT INTO service_release_starts (owner_id, agent_id, release, started_at)
           VALUES ('o', 'a', ?, ?)`,
        )
        .run(name, at);
    release("2026-11-20-old000", "2026-11-20T00:00:00.000Z");
    release("2026-11-30-aaa111", "2026-11-30T00:00:00.000Z");
    release("2026-12-04-bbb222", "2026-12-04T20:00:00.000Z");
    database
      .prepare(
        `INSERT INTO model_request_shapes (owner_id, agent_id, run_id, invocation_id, thread_id,
           purpose, shape, compared_invocation_id, miss_cause, missed_tokens, occurred_at)
         VALUES ('o', 'a', 'failed', 'reported', NULL, 'chat', '{}', 'earlier', 'tools_changed',
           400, '2026-12-05T00:00:01.000Z')`,
      )
      .run();
    const firstText = (runId: string, at: string) =>
      database
        .prepare(
          `INSERT INTO run_first_text_observations (owner_id, agent_id, run_id, first_text_at)
           VALUES ('o', 'a', ?, ?)`,
        )
        .run(runId, at);
    firstText("late-tokyo-day-one", "2026-12-01T14:59:00.500Z");
    firstText("early-tokyo-day-two", "2026-12-01T15:01:01.500Z");
    firstText("failed", "2026-12-05T00:00:00.100Z");
    firstText("previous", "2026-11-28T00:00:04.000Z");
    const toolCall = (id: string, tool: string, outcome: string, ms: number | null) =>
      database
        .prepare(
          `INSERT INTO tool_call_observations (owner_id, agent_id, run_id, tool_call_id, tool,
             outcome, duration_ms, occurred_at)
           VALUES ('o', 'a', 'failed', ?, ?, ?, ?, '2026-12-05T00:00:01.000Z')`,
        )
        .run(id, tool, outcome, ms);
    toolCall("c1", "web_fetch", "succeeded", 100);
    toolCall("c2", "web_search", "succeeded", 200);
    toolCall("c3", "web_search", "failed", 400);
    toolCall("c4", "web_search", "unresolved", null);
    toolCall("c5", "gmail_send", "not_dispatched", null);
    database
      .prepare(
        `INSERT INTO developer_recording_starts (metric, started_at)
             VALUES ('tool_calls', '2026-11-01T00:00:00.000Z'), ('owner_stops', '2026-11-01T00:00:00.000Z')`,
      )
      .run();
    database
      .prepare(
        `INSERT INTO owner_run_stops (owner_id, agent_id, run_id, stopped_at)
         VALUES ('o', 'a', 'failed', '2026-12-05T00:00:05.000Z')`,
      )
      .run();
  } finally {
    database.close();
  }
}

describe("[ADR-0327] developer overview", () => {
  it("turns stored runs and model calls into the numbers the overview page shows", async () => {
    const stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-developer-overview-"));
    directories.push(stateRoot);
    const repository = await SqliteProductStateRepository.open({ stateRoot, minimumFreeBytes: 0 });
    try {
      seed(path.join(stateRoot, "product.sqlite"));
      const control = new ProductionDeveloperControl({
        ownerId: "o",
        agentId: "a",
        timeZone: "Asia/Tokyo",
        runDeadlineMs: 86_400_000,
        modelDescriptors: [PRIMARY],
        metrics: repository.developerMetrics(),
        clock: { now: () => NOW },
      });
      const snapshot = gatewayV2MessageSchema.parse(
        JSON.parse(
          JSON.stringify(
            await control.query({
              schemaVersion: "gateway.v2",
              kind: "query",
              type: "developer.overview.read",
              scope: { ownerId: "o", agentId: "a" },
              authority: { deploymentId: "d", authorityEpoch: 1, fencingToken: 1 },
              actor: { actorType: "owner", actorId: "o" },
              dataClassification: "private",
              risk: "medium",
              authorizationRef: null,
              correlationId: "c",
              causationId: null,
              messageId: "m",
              payload: { periodDays: 7 },
            } as never),
          ),
        ),
      );
      if (snapshot.type !== "developer.overview.snapshot") throw new Error(snapshot.type);
      const overview = snapshot.payload;
      expect(overview.since).toBe("2026-12-01T00:00:00.000Z");
      expect(overview.periodChoices).toEqual([1, 7, 30]);
      expect(overview.tasks.total).toEqual({
        finished: 3,
        completed: 2,
        failed: 1,
        cancelled: 0,
        open: 1,
      });
      expect(overview.tasks.successRate).toBeCloseTo(2 / 3);
      expect(overview.tasks.stuck).toBe(1);
      expect(overview.activeOwnerCount).toBe(1);
      expect(overview.previousActiveOwnerCount).toBe(1);
      expect(overview.tasks.previousTotal).toEqual({
        finished: 1,
        completed: 0,
        failed: 1,
        cancelled: 0,
        open: 0,
      });
      expect(overview.tasks.previousSuccessRate).toBe(0);
      expect(
        overview.tasks.daily.map(({ date, finished, open }) => [date, finished, open]),
      ).toEqual([
        ["2026-12-01", 1, 0],
        ["2026-12-02", 1, 0],
        ["2026-12-05", 1, 0],
        ["2026-12-06", 0, 1],
      ]);
      expect(overview.tasks.completedDurationMs).toEqual({ count: 2, median: 1000, p95: 3000 });
      expect(overview.tasks.bySource.map(({ source }) => source).sort()).toEqual([
        "external_event",
        "schedule",
        "user_message",
      ]);
      expect(overview.models).toEqual([
        {
          provider: "magpie",
          model: "group/himawari-main",
          calls: 2,
          inputTokens: 3000,
          outputTokens: 200,
          cacheReadTokens: 1500,
          cacheHitRate: 0.75,
          estimatedCostUsd: (1500 * 1 + 1500 * 0.1 + 200 * 2) / 1_000_000,
          byPurpose: [{ purpose: "chat", calls: 2 }],
        },
        {
          provider: "other",
          model: "not-configured",
          calls: 1,
          inputTokens: 500,
          outputTokens: 10,
          cacheReadTokens: 0,
          cacheHitRate: null,
          estimatedCostUsd: null,
          byPurpose: [{ purpose: "memory-capture", calls: 1 }],
        },
      ]);
      expect(overview.quality).toEqual({
        costPerCompletedTaskUsd: null,
        previousCostPerCompletedTaskUsd: null,
        toolCallsPerTask: { count: 3, median: 0, p95: 5 },
        ownerStops: { finished: 3, stopped: 1, rate: 1 / 3 },
        memoryUndo: { batches: 0, undone: 0, rate: null },
      });
      expect(overview.speed).toEqual({
        firstText: { count: 2, median: 500, p95: 1500 },
        previousFirstText: { count: 1, median: 4000, p95: 4000 },
      });
      expect(overview.tools).toEqual([
        {
          tool: "web_search",
          calls: 3,
          failed: 1,
          notDispatched: 0,
          unresolved: 1,
          duration: { count: 2, median: 200, p95: 400 },
        },
        {
          tool: "gmail_send",
          calls: 1,
          failed: 0,
          notDispatched: 1,
          unresolved: 0,
          duration: null,
        },
        {
          tool: "web_fetch",
          calls: 1,
          failed: 0,
          notDispatched: 0,
          unresolved: 0,
          duration: { count: 1, median: 100, p95: 100 },
        },
      ]);
      expect(overview.memory.changes).toEqual([]);
      expect(overview.memory.retired).toBe(0);
      expect(overview.cache).toEqual({
        floor: 0.85,
        drop: 0.05,
        hitRate: 0.75,
        previousHitRate: null,
        unreportedCalls: 2,
        daily: [
          {
            date: "2026-12-05",
            provider: "magpie",
            model: "group/himawari-main",
            calls: 1,
            inputTokens: 2000,
            cacheReadTokens: 1500,
            hitRate: 0.75,
          },
        ],
        releases: [
          {
            release: "2026-11-30-aaa111",
            startedAt: "2026-11-30T00:00:00.000Z",
            date: "2026-11-30",
          },
          {
            release: "2026-12-04-bbb222",
            startedAt: "2026-12-04T20:00:00.000Z",
            date: "2026-12-05",
          },
        ],
        byRelease: [
          {
            release: "2026-12-04-bbb222",
            calls: 1,
            inputTokens: 2000,
            cacheReadTokens: 1500,
            hitRate: 0.75,
            dropped: false,
            misses: [{ cause: "tools_changed", count: 1, missedTokens: 400 }],
          },
        ],
        misses: [{ cause: "tools_changed", count: 1, missedTokens: 400 }],
      });
    } finally {
      await repository.close();
    }
  });

  it("prices each completed task and counts the tasks the owner stopped from the app", async () => {
    const stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-developer-quality-"));
    directories.push(stateRoot);
    const repository = await SqliteProductStateRepository.open({ stateRoot, minimumFreeBytes: 0 });
    try {
      const database = openQualifiedDatabase(path.join(stateRoot, "product.sqlite"));
      try {
        database.prepare("INSERT INTO owners (id, revision) VALUES ('o', 0)").run();
        database.prepare("INSERT INTO agents (id, owner_id, revision) VALUES ('a', 'o', 0)").run();
        database
          .prepare(
            `INSERT INTO payloads (ref, owner_id, agent_id, classification, storage_kind, ciphertext,
               content_digest, encryption_algorithm, key_ref, lifecycle_state, created_at, content_type)
             VALUES ('p', 'o', 'a', 'private', 'sqlite_blob', X'00', 'sha256:p', 'fixture',
               'fixture-key', 'active', ?, 'text/plain')`,
          )
          .run(NOW);
        for (const [id, status] of [
          ["done", "completed"],
          ["stopped", "cancelled"],
          ["refused", "cancelled"],
        ] as const) {
          database
            .prepare(
              `INSERT INTO triggers (id, owner_id, agent_id, thread_id, idempotency_key, source_type,
                 source_id, payload_ref, source_proof_ref, occurred_at)
               VALUES (?, 'o', 'a', NULL, ?, 'user_message', 'source', 'p', 'proof',
                 '2026-12-06T00:00:00.000Z')`,
            )
            .run(`t-${id}`, `key-${id}`);
          database
            .prepare(
              `INSERT INTO runs (id, owner_id, agent_id, thread_id, session_id, trigger_id, revision,
                 status, created_at, updated_at)
               VALUES (?, 'o', 'a', NULL, 'session', ?, 0, ?, '2026-12-06T00:00:00.000Z',
                 '2026-12-06T00:00:05.000Z')`,
            )
            .run(id, `t-${id}`, status);
        }
        database
          .prepare(
            `INSERT INTO model_usage_observations (owner_id, agent_id, run_id, invocation_id, purpose,
               source, provider, model, input_tokens, output_tokens, cache_read_tokens,
               cache_write_tokens, cache_reported, occurred_at)
             VALUES ('o', 'a', 'done', 'call', 'chat', 'agent-stream', 'magpie',
               'group/himawari-main', 1000, 100, 0, 0, 1, '2026-12-06T00:00:01.000Z')`,
          )
          .run();
        database
          .prepare(
            `INSERT INTO model_usage_observations (owner_id, agent_id, run_id, invocation_id, purpose,
               source, provider, model, input_tokens, output_tokens, cache_read_tokens,
               cache_write_tokens, cache_reported, occurred_at)
             VALUES ('o', 'a', 'done', 'earlier', 'chat', 'agent-stream', 'magpie',
               'group/himawari-main', 1000, 0, 900, 0, 1, '2026-12-05T12:00:00.000Z')`,
          )
          .run();
        for (const [release, at] of [
          ["2026-12-05-good111", "2026-12-05T00:00:00.000Z"],
          ["2026-12-06-bad2222", "2026-12-06T00:00:00.000Z"],
        ])
          database
            .prepare(
              `INSERT INTO service_release_starts (owner_id, agent_id, release, started_at)
               VALUES ('o', 'a', ?, ?)`,
            )
            .run(release, at);
        database
          .prepare(
            `INSERT INTO developer_recording_starts (metric, started_at)
             VALUES ('tool_calls', '2026-12-01T00:00:00.000Z'), ('owner_stops', '2026-12-01T00:00:00.000Z')`,
          )
          .run();
      } finally {
        database.close();
      }
      const cancelled: string[] = [];
      const failures: unknown[] = [];
      const cancelRun = recordingOwnerStops({
        cancelRun: async (input) => {
          if (input.runId === "refused") throw new Error("RUN_REVISION_CONFLICT");
          cancelled.push(input.runId);
        },
        metrics: repository.developerMetrics(),
        ownerId: "o",
        agentId: "a",
        clock: () => "2026-12-06T00:00:02.000Z",
        onFailure: (error) => failures.push(error),
      });
      const command = { idempotencyKey: "k", commandFingerprint: "f", payloadRef: "p" } as never;
      await cancelRun({ runId: "stopped" as never, command });
      await expect(cancelRun({ runId: "refused" as never, command })).rejects.toThrow(
        "RUN_REVISION_CONFLICT",
      );
      expect(cancelled).toEqual(["stopped"]);
      expect(failures).toEqual([]);
      const control = new ProductionDeveloperControl({
        ownerId: "o",
        agentId: "a",
        timeZone: "Asia/Tokyo",
        runDeadlineMs: 86_400_000,
        modelDescriptors: [PRIMARY],
        metrics: repository.developerMetrics(),
        clock: { now: () => NOW },
        cacheAlert: { floorPermille: 700, dropPermille: 100 },
      });
      const snapshot = gatewayV2MessageSchema.parse(
        JSON.parse(
          JSON.stringify(
            await control.query({
              schemaVersion: "gateway.v2",
              kind: "query",
              type: "developer.overview.read",
              scope: { ownerId: "o", agentId: "a" },
              authority: { deploymentId: "d", authorityEpoch: 1, fencingToken: 1 },
              actor: { actorType: "owner", actorId: "o" },
              dataClassification: "private",
              risk: "medium",
              authorizationRef: null,
              correlationId: "c",
              causationId: null,
              messageId: "m",
              payload: { periodDays: 7 },
            } as never),
          ),
        ),
      ) as unknown as {
        payload: {
          quality: unknown;
          cache: {
            floor: number;
            drop: number;
            byRelease: { release: string; hitRate: number | null; dropped: boolean }[];
          };
        };
      };
      expect(snapshot.payload.cache.floor).toBe(0.7);
      expect(snapshot.payload.cache.drop).toBe(0.1);
      expect(
        snapshot.payload.cache.byRelease.map(({ release, hitRate, dropped }) => ({
          release,
          hitRate,
          dropped,
        })),
      ).toEqual([
        { release: "2026-12-06-bad2222", hitRate: 0, dropped: true },
        { release: "2026-12-05-good111", hitRate: 0.9, dropped: false },
      ]);
      expect(snapshot.payload.quality).toEqual({
        costPerCompletedTaskUsd: 0.00139,
        previousCostPerCompletedTaskUsd: null,
        toolCallsPerTask: { count: 3, median: 0, p95: 0 },
        ownerStops: { finished: 3, stopped: 1, rate: 1 / 3 },
        memoryUndo: { batches: 0, undone: 0, rate: null },
      });
    } finally {
      await repository.close();
    }
  });
});
