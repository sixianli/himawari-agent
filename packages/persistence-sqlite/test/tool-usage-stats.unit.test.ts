import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openQualifiedDatabase, SqliteProductStateRepository } from "../src/index.ts";
import { schemaCatalog } from "../src/schema-catalog.ts";
import { copyMigratedDatabase } from "./support/migrated-database.ts";

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function opened() {
  const stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-tool-usage-"));
  directories.push(stateRoot);
  const databasePath = path.join(stateRoot, "product.sqlite");
  await copyMigratedDatabase(databasePath);
  const repository = await SqliteProductStateRepository.open({ stateRoot, minimumFreeBytes: 0 });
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
      database.prepare("DELETE FROM model_usage_observations WHERE invocation_id = 'i1'").run();
      expect(database.prepare("SELECT * FROM model_request_tool_loading").all()).toEqual([]);
    } finally {
      database.close();
    }
    expect(schemaCatalog.find(({ table }) => table === "model_request_tool_loading")).toMatchObject(
      {
        productPort: "ModelUsageStorePort",
        encryption: "metadata_only",
        deletion: "cascade with its model usage observation",
      },
    );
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

  const day = (time: string) => `2026-12-23T${time}.000Z`;

  async function mainThreadEvening(
    compactions: readonly { readonly run: string; readonly at: string }[],
  ) {
    const { repository, databasePath } = await opened();
    const database = openQualifiedDatabase(databasePath);
    database.pragma("foreign_keys = OFF");
    try {
      const run = database.prepare(
        `INSERT INTO runs (id, owner_id, agent_id, thread_id, session_id, trigger_id, revision,
           status, created_at, updated_at)
         VALUES (?, 'o', 'a', ?, 'session', ?, 0, 'completed', ?, ?)`,
      );
      for (const [id, thread, at] of [
        ["morning", "main", day("01:00:00")],
        ["before", "main", day("14:10:22")],
        ["remember", "main", day("14:21:06")],
        ["rebuilt", "main", day("14:22:53")],
        ["elsewhere", "other", day("14:22:00")],
      ] as const)
        run.run(id, thread, `t-${id}`, at, at);
      const call = database.prepare(
        `INSERT INTO tool_call_observations (owner_id, agent_id, run_id, tool_call_id, tool, outcome, duration_ms, occurred_at)
         VALUES ('o', 'a', ?, ?, ?, ?, 10, ?)`,
      );
      call.run("morning", "m1", "calendar_read", "succeeded", day("01:00:05"));
      call.run("remember", "m2", "memory_update", "succeeded", day("14:21:20"));
      call.run("remember", "m3", "memory_create", "failed", day("14:21:25"));
      call.run("remember", "m4", "mail_read", "not_dispatched", day("14:21:30"));
      call.run("elsewhere", "m5", "browser", "succeeded", day("14:22:01"));
    } finally {
      database.close();
    }
    const usage = repository.modelUsage();
    for (const [index, { run, at }] of compactions.entries())
      await usage.record(
        observation(run, `compaction-${index}`, { purpose: "compaction", occurredAt: at }),
      );
    return () =>
      usage.toolsCalledSinceEarlierCompaction?.({
        ownerId: "o" as never,
        agentId: "a" as never,
        threadId: "main" as never,
      });
  }

  it("[I-261223-cpcw] the tools a conversation called between its last two compactions are kept, even when one compaction took two model calls and the round it happened in called nothing", async () => {
    const tools = await mainThreadEvening([
      { run: "before", at: day("14:10:52") },
      { run: "rebuilt", at: day("14:23:16") },
      { run: "rebuilt", at: day("14:23:42") },
    ]);
    expect(await tools()).toEqual(["memory_create", "memory_update"]);
  });

  it("[I-261223-cpcw] REVERSE: a tool not called again for a whole stretch is let go, and other conversations' tools are never kept", async () => {
    const tools = await mainThreadEvening([
      { run: "before", at: day("14:10:52") },
      { run: "remember", at: day("14:22:30") },
      { run: "rebuilt", at: day("14:23:42") },
    ]);
    expect(await tools()).toEqual([]);
  });

  it("[I-261223-cpcw] before a conversation's second compaction, everything it has called so far is kept", async () => {
    const tools = await mainThreadEvening([{ run: "rebuilt", at: day("14:23:42") }]);
    expect(await tools()).toEqual(["calendar_read", "memory_create", "memory_update"]);
  });

  const appendedTool = (name: string) => ({
    section: "steps" as const,
    kind: "tool" as const,
    name,
    weight: 300,
    digest: "0123456789abcdef".repeat(2),
  });
  const listedTool = { ...appendedTool("tool_search"), section: "tools" as const };

  async function appendOutcomes(
    calls: readonly {
      readonly at: string;
      readonly input: number;
      readonly read: number;
      readonly appended?: readonly string[];
      readonly extra?: Record<string, unknown>;
    }[],
    loadedBy = { tool: "tool_search", outcome: "succeeded" },
  ) {
    const { repository, databasePath } = await opened();
    const database = openQualifiedDatabase(databasePath);
    database.pragma("foreign_keys = OFF");
    try {
      database
        .prepare(
          `INSERT INTO tool_call_observations (owner_id, agent_id, run_id, tool_call_id, tool, outcome, duration_ms, occurred_at)
           VALUES ('o', 'a', 'loading', 'search', ?, ?, 10, ?)`,
        )
        .run(loadedBy.tool, loadedBy.outcome, day("08:59:00"));
    } finally {
      database.close();
    }
    const usage = repository.modelUsage();
    for (const [index, { at, input, read, appended = [], extra = {} }] of calls.entries())
      await usage.record(
        observation("loading", `loading-${index}`, {
          model: "opencode-go/deepseek-v4.1-flash",
          inputTokens: input,
          cacheReadTokens: read,
          occurredAt: day(at),
          requestParts: [listedTool, ...appended.map(appendedTool)],
          ...extra,
        }),
      );
    return usage.toolAppendOutcomes?.({
      ownerId: "o" as never,
      agentId: "a" as never,
      since: "2026-11-24T00:00:00.000Z",
      provider: "magpie",
      model: "opencode-go/deepseek-v4.1-flash",
      searchTool: "tool_search",
    });
  }

  it("[ADR-0360] tells a model that loses its cache when a tool is appended, as DeepSeek did in production, from one that keeps it", async () => {
    expect(
      await appendOutcomes([
        { at: "08:59:00", input: 223_000, read: 222_000 },
        { at: "08:59:20", input: 223_627, read: 8_192, appended: ["calendar_read"] },
        { at: "08:59:40", input: 224_000, read: 223_600, appended: ["calendar_read"] },
      ]),
    ).toEqual({ kept: 0, lost: 1 });
    expect(
      await appendOutcomes([
        { at: "08:59:00", input: 223_000, read: 222_000 },
        { at: "08:59:20", input: 223_627, read: 222_900, appended: ["calendar_read"] },
      ]),
    ).toEqual({ kept: 1, lost: 0 });
    expect(
      await appendOutcomes(
        [
          { at: "08:59:00", input: 223_000, read: 222_000 },
          { at: "08:59:20", input: 223_627, read: 8_192, appended: ["calendar_read"] },
        ],
        { tool: "calendar_read", outcome: "not_dispatched" },
      ),
    ).toEqual({ kept: 0, lost: 1 });
  });

  it("[ADR-0360] REVERSE: a cache lost for another reason is not blamed on an appended tool", async () => {
    const before = { at: "08:59:00", input: 223_000, read: 222_000 };
    const loaded = { at: "08:59:20", input: 223_627, read: 8_192, appended: ["calendar_read"] };
    const none = { kept: 0, lost: 0 };
    expect(await appendOutcomes([before, { ...loaded, appended: [] }])).toEqual(none);
    expect(await appendOutcomes([before, { ...loaded, at: "09:30:00" }])).toEqual(none);
    expect(await appendOutcomes([before, { ...loaded, input: 90_000 }])).toEqual(none);
    expect(
      await appendOutcomes([before, { ...loaded, read: 0, extra: { cacheReported: false } }]),
    ).toEqual(none);
    expect(await appendOutcomes([before, { ...loaded, extra: { model: "other" } }])).toEqual(none);
    expect(await appendOutcomes([loaded])).toEqual(none);
  });

  it("describes the reference list of request purposes in the schema catalog", () => {
    expect(schemaCatalog.find(({ table }) => table === "model_usage_purposes")).toMatchObject({
      productPort: "ModelUsageStorePort",
      encryption: "metadata_only",
    });
  });
});
