import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openQualifiedDatabase, SqliteProductStateRepository } from "../src/index.ts";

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
});
