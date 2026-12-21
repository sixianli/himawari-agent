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

async function opened() {
  const stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-tool-usage-"));
  directories.push(stateRoot);
  const repository = await SqliteProductStateRepository.open({ stateRoot, minimumFreeBytes: 0 });
  const databasePath = path.join(stateRoot, "product.sqlite");
  const database = openQualifiedDatabase(databasePath);
  database.pragma("foreign_keys = OFF");
  try {
    database.prepare("INSERT INTO owners (id, revision) VALUES ('o', 0)").run();
    database.prepare("INSERT INTO agents (id, owner_id, revision) VALUES ('a', 'o', 0)").run();
    const call = database.prepare(
      `INSERT INTO tool_call_observations (owner_id, agent_id, run_id, tool_call_id, tool, outcome, duration_ms, occurred_at)
       VALUES ('o', 'a', ?, ?, ?, 'succeeded', 10, ?)`,
    );
    call.run("r1", "c1", "web_search", "2026-12-17T00:00:01.000Z");
    call.run("r1", "c2", "web_search", "2026-12-17T00:00:02.000Z");
    call.run("r2", "c3", "web_search", "2026-12-17T01:00:01.000Z");
    call.run("r2", "c4", "calendar_read", "2026-12-17T01:00:02.000Z");
    call.run("old", "c5", "calendar_read", "2026-11-01T00:00:00.000Z");
    call.run("memory", "c6", "memory_save", "2026-12-17T02:00:00.000Z");
  } finally {
    database.close();
  }
  return { repository, databasePath };
}

const observation = (runId: string, invocationId: string, extra: Record<string, unknown> = {}) => ({
  ownerId: "o" as never,
  agentId: "a" as never,
  runId: runId as never,
  invocationId,
  purpose: "chat" as const,
  source: "agent-stream" as const,
  provider: "magpie",
  model: "claude-2/claude-sonnet-5-5",
  inputTokens: 100_000,
  outputTokens: 10,
  cacheReadTokens: 90_000,
  cacheWriteTokens: 0,
  cacheReported: true,
  occurredAt: "2026-12-17T00:00:00.000Z",
  ...extra,
});

describe("[ADR-0360-D1] tool usage over the last 30 days, for choosing which tools stay resident", () => {
  it("counts main-conversation turns, their model calls, compactions and the turns each tool was used in", async () => {
    const { repository } = await opened();
    const usage = repository.modelUsage();
    await usage.record(observation("r1", "i1"));
    await usage.record(observation("r1", "i2", { inputTokens: 120_000 }));
    await usage.record(observation("r2", "i3"));
    await usage.record(
      observation("r2", "i4", { purpose: "compaction", inputTokens: 150_000, outputTokens: 3_000 }),
    );
    await usage.record(observation("old", "i5", { occurredAt: "2026-11-01T00:00:00.000Z" }));
    await usage.record(
      observation("memory", "i6", { purpose: "memory-capture", source: "model-port" }),
    );
    expect(
      await usage.toolUsageStats?.({
        ownerId: "o" as never,
        agentId: "a" as never,
        since: "2026-11-18T00:00:00.000Z",
      }),
    ).toEqual({
      runs: 2,
      modelCalls: 3,
      inputTokens: 320_000,
      compactions: 1,
      compactionInputTokens: 150_000,
      compactionOutputTokens: 3_000,
      toolRuns: { web_search: 2, calendar_read: 1 },
    });
  });

  it("keeps what was recorded about each call's tools, and refuses a record that does not make sense", async () => {
    const { repository, databasePath } = await opened();
    const usage = repository.modelUsage();
    const toolLoading = {
      opening: ["web_search", "tool_search"],
      deferred: [{ name: "calendar_read", weight: 300 }],
      appended: true,
      reloads: 0,
    };
    await usage.record(observation("r1", "i1", { toolLoading }));
    await usage.record(observation("r1", "i2"));
    for (const wrong of [
      { reloads: -1 },
      { opening: [""] },
      { deferred: [{ name: "calendar_read", weight: 1.5 }] },
      { appended: 1 },
    ])
      await expect(
        usage.record(observation("r2", "bad", { toolLoading: { ...toolLoading, ...wrong } })),
      ).rejects.toThrow();
    const database = openQualifiedDatabase(databasePath);
    try {
      expect(database.prepare("SELECT * FROM model_request_tool_loading").all()).toEqual([
        {
          owner_id: "o",
          agent_id: "a",
          run_id: "r1",
          invocation_id: "i1",
          opening: '["web_search","tool_search"]',
          deferred: '[["calendar_read",300]]',
          appended: 1,
          reloads: 0,
        },
      ]);
    } finally {
      database.close();
    }
  });

  it("REVERSE: reports nothing for an owner with no records", async () => {
    const { repository } = await opened();
    expect(
      await repository.modelUsage().toolUsageStats?.({
        ownerId: "o" as never,
        agentId: "a" as never,
        since: "2026-11-18T00:00:00.000Z",
      }),
    ).toEqual({
      runs: 0,
      modelCalls: 0,
      inputTokens: 0,
      compactions: 0,
      compactionInputTokens: 0,
      compactionOutputTokens: 0,
      toolRuns: {},
    });
  });

  it("describes the reference list of request purposes in the schema catalog", () => {
    expect(schemaCatalog.find(({ table }) => table === "model_usage_purposes")).toMatchObject({
      productPort: "ModelUsageStorePort",
      encryption: "metadata_only",
    });
  });
});
