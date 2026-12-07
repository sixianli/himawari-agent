import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openQualifiedDatabase, SqliteProductStateRepository } from "../src/index.ts";
import { schemaCatalog } from "../src/schema-catalog.ts";

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

const SINCE = "2026-12-01T00:00:00.000Z";
const UNTIL = "2026-12-08T00:00:00.000Z";

function seed(databasePath: string): void {
  const database = openQualifiedDatabase(databasePath);
  try {
    for (const [owner, agent] of [
      ["o", "a"],
      ["o2", "a2"],
    ]) {
      database.prepare("INSERT INTO owners (id, revision) VALUES (?, 0)").run(owner);
      database
        .prepare("INSERT INTO agents (id, owner_id, revision) VALUES (?, ?, 0)")
        .run(agent, owner);
      database
        .prepare(
          `INSERT INTO payloads (ref, owner_id, agent_id, classification, storage_kind, ciphertext,
             content_digest, encryption_algorithm, key_ref, lifecycle_state, created_at, content_type)
           VALUES (?, ?, ?, 'private', 'sqlite_blob', X'00', ?, 'fixture', 'fixture-key', 'active',
             ?, 'text/plain')`,
        )
        .run(`p-${owner}`, owner, agent, `sha256:${owner}`, SINCE);
    }
    const run = (
      id: string,
      owner: string,
      source: string,
      status: string,
      createdAt: string,
      updatedAt: string,
    ) => {
      const agent = owner === "o" ? "a" : "a2";
      database
        .prepare(
          `INSERT INTO triggers (id, owner_id, agent_id, thread_id, idempotency_key, source_type,
             source_id, payload_ref, source_proof_ref, occurred_at)
           VALUES (?, ?, ?, NULL, ?, ?, 'source', ?, 'proof', ?)`,
        )
        .run(`t-${id}`, owner, agent, `key-${id}`, source, `p-${owner}`, createdAt);
      database
        .prepare(
          `INSERT INTO runs (id, owner_id, agent_id, thread_id, session_id, trigger_id, revision,
             status, created_at, updated_at)
           VALUES (?, ?, ?, NULL, 'session', ?, 0, ?, ?, ?)`,
        )
        .run(id, owner, agent, `t-${id}`, status, createdAt, updatedAt);
    };
    run("r-first", "o", "user_message", "completed", SINCE, "2026-12-01T00:00:04.000Z");
    run(
      "r-failed",
      "o",
      "user_message",
      "failed",
      "2026-12-03T10:00:00.000Z",
      "2026-12-03T10:00:30.000Z",
    );
    run(
      "r-open",
      "o",
      "schedule",
      "running",
      "2026-12-04T10:00:00.000Z",
      "2026-12-04T10:05:00.000Z",
    );
    run(
      "r-before",
      "o",
      "user_message",
      "completed",
      "2026-11-30T23:59:59.999Z",
      "2026-12-01T00:00:01.000Z",
    );
    run("r-at-until", "o", "user_message", "completed", UNTIL, "2026-12-08T00:00:01.000Z");
    run(
      "r-other-owner",
      "o2",
      "user_message",
      "completed",
      "2026-12-02T00:00:00.000Z",
      "2026-12-02T00:00:01.000Z",
    );
    const approval = (id: string, status: string, requestedAt: string, decidedAt: string | null) =>
      database
        .prepare(
          `INSERT INTO approval_requests (id, owner_id, agent_id, run_id, revision, status, risk,
             intent_ref, semantic_snapshot_hash, requested_at, decided_at)
           VALUES (?, 'o', 'a', 'r-failed', 0, ?, 'medium', 'p-o', 'hash', ?, ?)`,
        )
        .run(id, status, requestedAt, decidedAt);
    approval("ap-yes", "approved", "2026-12-03T10:00:00.000Z", "2026-12-03T10:00:05.000Z");
    approval("ap-wait", "pending", "2026-12-03T11:00:00.000Z", null);
    const usage = (
      owner: string,
      invocation: string,
      input: number,
      cacheRead: number,
      cacheReported: number,
    ) =>
      database
        .prepare(
          `INSERT INTO model_usage_observations (owner_id, agent_id, run_id, invocation_id, purpose,
             source, provider, model, input_tokens, output_tokens, cache_read_tokens,
             cache_write_tokens, cache_reported, occurred_at)
           VALUES (?, ?, 'r-first', ?, 'chat', 'agent-stream', 'magpie', 'group/himawari-main',
             ?, 100, ?, 0, ?, '2026-12-01T00:00:02.000Z')`,
        )
        .run(owner, owner === "o" ? "a" : "a2", invocation, input, cacheRead, cacheReported);
    usage("o", "call-1", 2000, 1500, 1);
    usage("o", "call-2", 1000, 0, 0);
    usage("o2", "call-other", 9000, 9000, 1);
    database
      .prepare(
        `INSERT INTO action_ledger (id, owner_id, agent_id, run_id, tool_call_id, thread_id, tool,
           capability_ref, detail, undo, state, basis, created_at, started_at, settled_at)
         VALUES ('act-1', 'o', 'a', 'r-first', 'tool-call-1', 'thread-1', 'gmail.send', 'cap',
           '{"zh":"发","en":"send","ja":"送"}', 'program', 'done', 'approved',
           '2026-12-02T00:00:00.000Z', '2026-12-02T00:00:00.000Z', '2026-12-02T00:00:01.000Z')`,
      )
      .run();
    const memory = (id: string, owner: string, status: string) =>
      database
        .prepare(
          `INSERT INTO memory_records (id, owner_id, agent_id, revision, status, content_ref,
             classification, inference, confidence_permille, policy_version, updated_at)
           VALUES (?, ?, ?, 1, ?, ?, 'private', 0, 900, 'v1', ?)`,
        )
        .run(id, owner, owner === "o" ? "a" : "a2", status, `p-${owner}`, SINCE);
    memory("m-1", "o", "active");
    memory("m-2", "o", "active");
    memory("m-3", "o", "trashed");
    memory("m-other", "o2", "active");
    const history = (memoryId: string, kind: string, occurredAt: string) =>
      database
        .prepare(
          `INSERT INTO memory_history_events (memory_id, kind, content_ref, occurred_at)
           VALUES (?, ?, ?, ?)`,
        )
        .run(memoryId, kind, memoryId === "m-other" ? "p-o2" : "p-o", occurredAt);
    history("m-1", "created", "2026-12-02T00:00:00.000Z");
    history("m-2", "created", "2026-12-02T00:00:00.000Z");
    history("m-1", "edited", "2026-12-03T00:00:00.000Z");
    history("m-2", "updated", "2026-11-30T00:00:00.000Z");
    history("m-other", "created", "2026-12-02T00:00:00.000Z");
  } finally {
    database.close();
  }
}

describe("[ADR-0327] developer metrics read from the product database", () => {
  it("counts only this owner's rows inside the window and reports how many owners exist", async () => {
    const stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-developer-metrics-"));
    directories.push(stateRoot);
    const repository = await SqliteProductStateRepository.open({ stateRoot, minimumFreeBytes: 0 });
    try {
      seed(path.join(stateRoot, "product.sqlite"));
      const sample = await repository.developerMetrics().read({
        ownerId: "o",
        agentId: "a",
        since: SINCE,
        until: UNTIL,
        stuckBefore: "2026-12-04T12:00:00.000Z",
      });
      expect(sample.ownerCount).toBe(2);
      expect(sample.activeOwnerCount).toBe(2);
      expect(sample.stuckRuns).toBe(1);
      expect(sample.runsTruncated).toBe(false);
      expect(sample.runs).toEqual([
        {
          source: "user_message",
          status: "completed",
          createdAt: SINCE,
          durationMs: 4000,
        },
        {
          source: "user_message",
          status: "failed",
          createdAt: "2026-12-03T10:00:00.000Z",
          durationMs: 30000,
        },
        {
          source: "schedule",
          status: "running",
          createdAt: "2026-12-04T10:00:00.000Z",
          durationMs: null,
        },
      ]);
      expect(sample.approvals).toEqual([
        { status: "approved", count: 1, responseMs: [5000] },
        { status: "pending", count: 1, responseMs: [] },
      ]);
      expect(sample.modelUsage).toEqual([
        {
          provider: "magpie",
          model: "group/himawari-main",
          purpose: "chat",
          calls: 2,
          inputTokens: 3000,
          outputTokens: 200,
          cacheReadTokens: 1500,
          cacheWriteTokens: 0,
          cacheReportedCalls: 1,
          cacheReportedInputTokens: 2000,
        },
      ]);
      expect(sample.actions).toEqual([
        { tool: "gmail.send", state: "done", undo: "program", count: 1 },
      ]);
      expect(sample.activeMemories).toBe(2);
      expect(sample.proposals).toEqual([]);
      expect(sample.conditionTasks).toEqual([]);
      expect(sample.memoryBatches).toEqual([]);
      expect(sample.memoryChanges).toEqual([
        { kind: "created", count: 2 },
        { kind: "edited", count: 1 },
      ]);
      expect(sample.retiredMemories).toBe(1);
      expect(sample.toolCalls).toEqual([]);
      expect(sample.firstTextMs).toEqual([]);
    } finally {
      await repository.close();
    }
  });

  it("returns empty counts for a window with nothing in it and refuses a reversed window", async () => {
    const stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-developer-metrics-"));
    directories.push(stateRoot);
    const repository = await SqliteProductStateRepository.open({ stateRoot, minimumFreeBytes: 0 });
    try {
      seed(path.join(stateRoot, "product.sqlite"));
      const empty = await repository.developerMetrics().read({
        ownerId: "o",
        agentId: "a",
        since: "2026-10-01T00:00:00.000Z",
        until: "2026-10-08T00:00:00.000Z",
        stuckBefore: "2026-10-01T00:00:00.000Z",
      });
      expect(empty.activeOwnerCount).toBe(0);
      expect(empty.stuckRuns).toBe(0);
      expect(empty.runs).toEqual([]);
      expect(empty.approvals).toEqual([]);
      expect(empty.modelUsage).toEqual([]);
      expect(empty.actions).toEqual([]);
      await expect(
        repository
          .developerMetrics()
          .read({ ownerId: "o", agentId: "a", since: UNTIL, until: SINCE, stuckBefore: SINCE }),
      ).rejects.toThrow();
    } finally {
      await repository.close();
    }
  });

  it("keeps tool calls and the first answer text through the observation store and reads them back", async () => {
    const stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-developer-metrics-"));
    directories.push(stateRoot);
    const repository = await SqliteProductStateRepository.open({ stateRoot, minimumFreeBytes: 0 });
    try {
      seed(path.join(stateRoot, "product.sqlite"));
      const observations = repository.runObservations();
      const toolCall = (
        ownerId: string,
        toolCallId: string,
        tool: string,
        outcome: "succeeded" | "failed" | "not_dispatched" | "unresolved",
        durationMs: number | null,
        occurredAt: string,
      ) =>
        observations.recordToolCall({
          ownerId: ownerId as never,
          agentId: (ownerId === "o" ? "a" : "a2") as never,
          runId: "r-first" as never,
          toolCallId,
          tool,
          outcome,
          durationMs,
          occurredAt,
        });
      await toolCall("o", "c1", "web_search", "succeeded", 800, "2026-12-01T00:00:01.000Z");
      await toolCall("o", "c2", "web_search", "succeeded", 1200, "2026-12-01T00:00:02.000Z");
      await toolCall("o", "c3", "web_search", "failed", 300, "2026-12-01T00:00:03.000Z");
      await toolCall("o", "c3", "web_search", "succeeded", 1, "2026-12-01T00:00:03.500Z");
      await toolCall("o", "c4", "gmail_send", "not_dispatched", null, "2026-12-02T00:00:00.000Z");
      await toolCall("o", "c5", "web_fetch", "succeeded", 10, "2026-11-30T00:00:00.000Z");
      await toolCall("o2", "c6", "web_search", "failed", 5, "2026-12-02T00:00:00.000Z");
      const firstText = (ownerId: string, runId: string, firstTextAt: string) =>
        observations.recordFirstText({
          ownerId: ownerId as never,
          agentId: (ownerId === "o" ? "a" : "a2") as never,
          runId: runId as never,
          firstTextAt,
        });
      await firstText("o", "r-first", "2026-12-01T00:00:01.500Z");
      await firstText("o", "r-first", "2026-12-01T00:00:03.000Z");
      await firstText("o", "r-failed", "2026-12-03T10:00:02.000Z");
      await firstText("o", "r-open", "2026-12-04T10:00:09.000Z");
      await firstText("o", "r-before", "2026-12-01T00:00:00.500Z");
      await firstText("o2", "r-other-owner", "2026-12-02T00:00:00.100Z");
      await expect(
        toolCall("o", "c7", "", "succeeded", 1, "2026-12-01T00:00:01.000Z"),
      ).rejects.toThrow();
      await expect(firstText("o", "r-first", "2026-12-01 00:00:01")).rejects.toThrow();
      const sample = await repository.developerMetrics().read({
        ownerId: "o",
        agentId: "a",
        since: SINCE,
        until: UNTIL,
        stuckBefore: SINCE,
      });
      expect(
        sample.toolCalls.map((row) => ({
          ...row,
          durationsMs: [...row.durationsMs].sort((left, right) => left - right),
        })),
      ).toEqual([
        { tool: "gmail_send", outcome: "not_dispatched", count: 1, durationsMs: [] },
        { tool: "web_search", outcome: "failed", count: 1, durationsMs: [300] },
        { tool: "web_search", outcome: "succeeded", count: 2, durationsMs: [800, 1200] },
      ]);
      expect(sample.firstTextMs).toEqual([1500, 2000]);
      expect(schemaCatalog.map((entry) => entry.table)).toEqual(
        expect.arrayContaining(["tool_call_observations", "run_first_text_observations"]),
      );
    } finally {
      await repository.close();
    }
  });

  it("counts tool calls per finished task and owner stops only for tasks started after recording began", async () => {
    const stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-developer-metrics-"));
    directories.push(stateRoot);
    const repository = await SqliteProductStateRepository.open({ stateRoot, minimumFreeBytes: 0 });
    try {
      const databasePath = path.join(stateRoot, "product.sqlite");
      seed(databasePath);
      const database = openQualifiedDatabase(databasePath);
      try {
        database
          .prepare(
            `INSERT INTO triggers (id, owner_id, agent_id, thread_id, idempotency_key, source_type,
               source_id, payload_ref, source_proof_ref, occurred_at)
             VALUES ('t-r-stopped', 'o', 'a', NULL, 'key-r-stopped', 'user_message', 'source', 'p-o',
               'proof', '2026-12-05T00:00:00.000Z')`,
          )
          .run();
        database
          .prepare(
            `INSERT INTO runs (id, owner_id, agent_id, thread_id, session_id, trigger_id, revision,
               status, created_at, updated_at)
             VALUES ('r-stopped', 'o', 'a', NULL, 'session', 't-r-stopped', 0, 'cancelled',
               '2026-12-05T00:00:00.000Z', '2026-12-05T00:00:03.000Z')`,
          )
          .run();
      } finally {
        database.close();
      }
      const metrics = repository.developerMetrics();
      const observations = repository.runObservations();
      await observations.recordFirstText({
        ownerId: "o" as never,
        agentId: "a" as never,
        runId: "r-failed" as never,
        firstTextAt: "2026-12-02T00:00:00.000Z",
      });
      const recordingStarts = () => {
        const reader = openQualifiedDatabase(databasePath);
        try {
          return reader
            .prepare(
              "SELECT metric, started_at AS startedAt FROM developer_recording_starts ORDER BY metric",
            )
            .all();
        } finally {
          reader.close();
        }
      };
      expect(recordingStarts()).toEqual([]);
      await metrics.recordReleaseStart({
        ownerId: "o",
        agentId: "a",
        release: "2026-12-02-first01",
        startedAt: "2026-12-02T00:00:00.000Z",
      });
      await metrics.recordReleaseStart({
        ownerId: "o",
        agentId: "a",
        release: "2026-12-09-later02",
        startedAt: "2026-12-09T00:00:00.000Z",
      });
      expect(recordingStarts()).toEqual([
        { metric: "owner_stops", startedAt: "2026-12-02T00:00:00.000Z" },
        { metric: "tool_calls", startedAt: "2026-12-02T00:00:00.000Z" },
      ]);
      for (const [runId, toolCallId] of [
        ["r-failed", "f1"],
        ["r-failed", "f2"],
        ["r-first", "x1"],
      ] as const)
        await observations.recordToolCall({
          ownerId: "o" as never,
          agentId: "a" as never,
          runId: runId as never,
          toolCallId,
          tool: "web_search",
          outcome: "succeeded",
          durationMs: 10,
          occurredAt: "2026-12-03T10:00:01.000Z",
        });
      const stop = (ownerId: string, agentId: string, runId: string) =>
        metrics.recordOwnerStop({ ownerId, agentId, runId, stoppedAt: "2026-12-05T00:00:01.000Z" });
      await stop("o", "a", "r-stopped");
      await stop("o", "a", "r-stopped");
      await stop("o", "a", "r-first");
      await stop("o", "a", "r-other-owner");
      await stop("o", "a", "r-missing");
      await expect(
        metrics.recordOwnerStop({
          ownerId: "o",
          agentId: "a",
          runId: "r-stopped",
          stoppedAt: "2026-12-05 00:00:01",
        }),
      ).rejects.toThrow();
      const sample = await metrics.read({
        ownerId: "o",
        agentId: "a",
        since: SINCE,
        until: UNTIL,
        stuckBefore: SINCE,
      });
      expect(sample.toolCallsPerFinishedRun).toEqual([0, 2]);
      expect(sample.ownerStops).toEqual({ finishedRuns: 2, stopped: 1 });
      const other = await metrics.read({
        ownerId: "o2",
        agentId: "a2",
        since: SINCE,
        until: UNTIL,
        stuckBefore: SINCE,
      });
      expect(other.ownerStops).toEqual({ finishedRuns: 1, stopped: 0 });
      expect(schemaCatalog.map((entry) => entry.table)).toEqual(
        expect.arrayContaining(["owner_run_stops", "developer_recording_starts"]),
      );
    } finally {
      await repository.close();
    }
  });
});
