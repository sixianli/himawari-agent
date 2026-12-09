import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ModelUsageObservation } from "@himawari-agent/application";
import type { ModelRequestShape } from "@himawari-agent/application/model-usage";
import { createAgentId, createOwnerId, createRunId } from "@himawari-agent/domain";
import {
  applyMigrations,
  loadBundledMigrations,
  openQualifiedDatabase,
  SqliteProductStateRepository,
  schemaCatalog,
} from "@himawari-agent/persistence-sqlite";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import {
  MINIMUM_CACHEABLE_INPUT_TOKENS,
  MINIMUM_REPORTED_REQUESTS,
  renderTable,
  summarize,
} from "../../scripts/operations/cache-hit-report.mjs";
import { useSqliteContractExecution } from "./sqlite-contract-execution.fixture.ts";

const OWNER_ID = createOwnerId("owner-model-usage");
const AGENT_ID = createAgentId("agent-model-usage");
const scope = { ownerId: OWNER_ID, agentId: AGENT_ID };
const T0 = "2026-10-30T01:00:00.000Z";

function observation(
  invocationId: string,
  overrides: Partial<ModelUsageObservation> = {},
): ModelUsageObservation {
  return {
    ...scope,
    runId: createRunId(`run-${invocationId}`),
    invocationId,
    purpose: "chat",
    source: "agent-stream",
    provider: "magpie",
    model: "himawari-main",
    inputTokens: 4000,
    outputTokens: 100,
    cacheReadTokens: 3000,
    cacheWriteTokens: 0,
    cacheReported: true,
    occurredAt: T0,
    ...overrides,
  };
}

describe("[MU-1] model usage observations", () => {
  useSqliteContractExecution("direct");
  const directories: string[] = [];
  afterEach(async () => {
    await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
  });

  async function open() {
    const stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-model-usage-"));
    directories.push(stateRoot);
    const databasePath = path.join(stateRoot, "product.sqlite");
    const database = openQualifiedDatabase(databasePath);
    applyMigrations(database, await loadBundledMigrations());
    database.prepare("INSERT INTO owners (id, revision) VALUES (?, 0)").run(OWNER_ID);
    database
      .prepare("INSERT INTO agents (id, owner_id, revision) VALUES (?, ?, 0)")
      .run(AGENT_ID, OWNER_ID);
    database.close();
    const repository = await SqliteProductStateRepository.open({
      stateRoot,
      minimumFreeBytes: 0,
      now: () => T0,
    });
    return { databasePath, repository, store: repository.modelUsage() };
  }

  function report(databasePath: string, options?: Parameters<typeof summarize>[1]) {
    const database = new Database(databasePath, { readonly: true });
    try {
      return summarize(database, options);
    } finally {
      database.close();
    }
  }

  it("[MU-1] computes the hit rate from reported requests only and keeps unreported ones out of it", async () => {
    const { databasePath, repository, store } = await open();
    try {
      for (let index = 0; index < MINIMUM_REPORTED_REQUESTS; index += 1)
        await store.record(observation(`reported-${index}`));
      await store.record(
        observation("unreported", {
          cacheReported: false,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
        }),
      );
      await store.record(observation("reported-zero", { cacheReadTokens: 0 }));
      await repository.close();
      const [row] = report(databasePath);
      expect(row).toMatchObject({
        group: "chat",
        requests: 7,
        reported: 6,
        unreported: 1,
        measured: 6,
      });
      expect(row?.hitRate).toBeCloseTo(15000 / 24000, 10);
    } finally {
      await repository.close().catch(() => undefined);
    }
  });

  it("[MU-2] tells a follow-up turn from the first turn of a thread by the thread's earlier runs", async () => {
    const stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-model-usage-turns-"));
    directories.push(stateRoot);
    const database = openQualifiedDatabase(path.join(stateRoot, "product.sqlite"));
    applyMigrations(database, await loadBundledMigrations());
    database.prepare("INSERT INTO owners (id, revision) VALUES (?, 0)").run(OWNER_ID);
    database
      .prepare("INSERT INTO agents (id, owner_id, revision) VALUES (?, ?, 0)")
      .run(AGENT_ID, OWNER_ID);
    database.pragma("foreign_keys = OFF");
    const insertRun = database.prepare(
      `INSERT INTO runs (id, owner_id, agent_id, thread_id, session_id, trigger_id, revision, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'session', ?, 0, 'completed', ?, ?)`,
    );
    insertRun.run("run-a1", OWNER_ID, AGENT_ID, "thread-a", "trigger-a1", T0, T0);
    insertRun.run(
      "run-a2",
      OWNER_ID,
      AGENT_ID,
      "thread-a",
      "trigger-a2",
      "2026-10-30T01:05:00.000Z",
      T0,
    );
    insertRun.run(
      "run-b1",
      OWNER_ID,
      AGENT_ID,
      "thread-b",
      "trigger-b1",
      "2026-10-30T01:06:00.000Z",
      T0,
    );
    database.pragma("foreign_keys = ON");
    database.close();
    const repository = await SqliteProductStateRepository.open({
      stateRoot,
      minimumFreeBytes: 0,
      now: () => T0,
    });
    try {
      const store = repository.modelUsage();
      const ask = (runId: string) =>
        store.isFollowUpTurn?.({ ...scope, runId: createRunId(runId) });
      await expect(ask("run-a1")).resolves.toBe(false);
      await expect(ask("run-a2")).resolves.toBe(true);
      await expect(ask("run-b1")).resolves.toBe(false);
      await expect(ask("run-missing")).resolves.toBe(false);
      await store.record(
        observation("a1-first", { runId: createRunId("run-a1"), cacheReadTokens: 0 }),
      );
      await store.record(
        observation("a2-first", {
          runId: createRunId("run-a2"),
          occurredAt: "2026-10-30T01:05:01.000Z",
        }),
      );
      await store.record(
        observation("a2-second", {
          runId: createRunId("run-a2"),
          occurredAt: "2026-10-30T01:05:02.000Z",
        }),
      );
      await repository.close();
      const reader = new Database(path.join(stateRoot, "product.sqlite"), { readonly: true });
      try {
        const groups = summarize(reader, { grouping: "turn" }).map((row) => [
          row.group,
          row.measured,
        ]);
        expect(groups).toEqual([
          ["第1轮·首次请求", 1],
          ["第2轮及以后·同轮后续", 1],
          ["第2轮及以后·首次请求", 1],
        ]);
      } finally {
        reader.close();
      }
    } finally {
      await repository.close().catch(() => undefined);
    }
  });

  it("[MU-1] shows no percentage below the sample threshold and counts too-short requests separately", async () => {
    const { databasePath, repository, store } = await open();
    try {
      for (let index = 0; index < MINIMUM_REPORTED_REQUESTS - 1; index += 1)
        await store.record(observation(`few-${index}`));
      await store.record(
        observation("short", {
          inputTokens: MINIMUM_CACHEABLE_INPUT_TOKENS - 1,
          cacheReadTokens: 0,
        }),
      );
      await repository.close();
      const [row] = report(databasePath);
      expect(row).toMatchObject({ requests: 5, measured: 4, tooShort: 1, hitRate: null });
      expect(renderTable(row === undefined ? [] : [row])).toContain("样本不足(4)");
    } finally {
      await repository.close().catch(() => undefined);
    }
  });

  it("[MU-1] separates follow-up requests inside one run and groups by purpose, model and Tokyo day", async () => {
    const { databasePath, repository, store } = await open();
    try {
      const run = createRunId("run-shared");
      for (let index = 0; index < MINIMUM_REPORTED_REQUESTS + 1; index += 1)
        await store.record(
          observation(`step-${index}`, {
            runId: run,
            cacheReadTokens: index === 0 ? 0 : 3500,
            occurredAt: `2026-10-30T01:00:0${index}.000Z`,
          }),
        );
      await store.record(
        observation("title", {
          purpose: "thread-title",
          source: "model-port",
          model: "title-model",
          occurredAt: "2026-10-30T16:30:00.000Z",
        }),
      );
      await repository.close();
      const byPurpose = report(databasePath);
      expect(byPurpose.map((row) => row.group)).toEqual(["chat", "thread-title"]);
      const chat = byPurpose[0];
      expect(chat?.followUps).toBe(MINIMUM_REPORTED_REQUESTS);
      expect(chat?.followUpHitRate).toBeCloseTo(3500 / 4000, 10);
      expect(chat?.hitRate).toBeCloseTo((3500 * MINIMUM_REPORTED_REQUESTS) / (4000 * 6), 10);
      expect(report(databasePath, { grouping: "model" }).map((row) => row.group)).toEqual([
        "himawari-main",
        "title-model",
      ]);
      expect(report(databasePath, { grouping: "day" }).map((row) => row.group)).toEqual([
        "2026-10-30",
        "2026-10-31",
      ]);
      expect(report(databasePath, { since: "2026-10-30T16:00:00.000Z" })).toHaveLength(1);
    } finally {
      await repository.close().catch(() => undefined);
    }
  });

  it("[MU-1] records one row per invocation and refuses observations that contradict themselves", async () => {
    const { databasePath, repository, store } = await open();
    try {
      await store.record(observation("once"));
      await store.record(observation("once", { cacheReadTokens: 1 }));
      await expect(
        store.record(observation("too-many", { cacheReadTokens: 4001 })),
      ).rejects.toThrow();
      await expect(
        store.record(observation("fabricated", { cacheReported: false, cacheReadTokens: 10 })),
      ).rejects.toThrow();
      await expect(
        store.record(observation("bad-purpose", { purpose: "guess" as never })),
      ).rejects.toThrow();
      await expect(
        store.record(observation("bad-time", { occurredAt: "yesterday" })),
      ).rejects.toThrow();
      await repository.close();
      const [row] = report(databasePath);
      expect(row).toMatchObject({ requests: 1, reported: 1 });
    } finally {
      await repository.close().catch(() => undefined);
    }
  });

  it("[MU-4] keeps when the answer's first chunk arrived and each request part in send order, and refuses a malformed part", async () => {
    const { databasePath, repository, store } = await open();
    const digest = "0123456789abcdef0123456789abcdef";
    try {
      await store.record(
        observation("with-parts", {
          firstChunkAt: "2026-10-30T00:59:58.500Z",
          requestParts: [
            { section: "tools", kind: "tool", name: "read", weight: 120, digest },
            { section: "history", kind: "tool_result", name: "bash", weight: 3400, digest },
            { section: "message", kind: "owner", name: "owner-message", weight: 12, digest },
          ],
        }),
      );
      await store.record(observation("without-parts"));
      await expect(
        store.record(
          observation("bad-part", {
            requestParts: [
              { section: "elsewhere" as never, kind: "tool", name: "read", weight: 1, digest },
            ],
          }),
        ),
      ).rejects.toThrow();
      await expect(
        store.record(observation("bad-chunk", { firstChunkAt: "soon" })),
      ).rejects.toThrow();
      await repository.close();
      const database = new Database(databasePath, { readonly: true });
      const rows = database
        .prepare("SELECT invocation_id, first_chunk_at, parts FROM model_request_parts")
        .all();
      database.close();
      expect(rows).toEqual([
        {
          invocation_id: "with-parts",
          first_chunk_at: "2026-10-30T00:59:58.500Z",
          parts: JSON.stringify([
            ["tools", "tool", "read", 120, digest],
            ["history", "tool_result", "bash", 3400, digest],
            ["message", "owner", "owner-message", 12, digest],
          ]),
        },
      ]);
      expect(schemaCatalog.find((entry) => entry.table === "model_request_parts")).toMatchObject({
        productPort: "ModelUsageStorePort",
        encryption: "metadata_only",
      });
    } finally {
      await repository.close().catch(() => undefined);
    }
  });

  it("[MU-3] compares each request with the thread's previous one, names why the cache missed and counts it under the running release", async () => {
    const stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-model-usage-shapes-"));
    directories.push(stateRoot);
    const database = openQualifiedDatabase(path.join(stateRoot, "product.sqlite"));
    applyMigrations(database, await loadBundledMigrations());
    database.prepare("INSERT INTO owners (id, revision) VALUES (?, 0)").run(OWNER_ID);
    database
      .prepare("INSERT INTO agents (id, owner_id, revision) VALUES (?, ?, 0)")
      .run(AGENT_ID, OWNER_ID);
    database.pragma("foreign_keys = OFF");
    const insertRun = database.prepare(
      `INSERT INTO runs (id, owner_id, agent_id, thread_id, session_id, trigger_id, revision, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'session', ?, 0, 'completed', ?, ?)`,
    );
    insertRun.run("run-s1", OWNER_ID, AGENT_ID, "thread-s", "trigger-s1", T0, T0);
    insertRun.run("run-s2", OWNER_ID, AGENT_ID, "thread-s", "trigger-s2", T0, T0);
    insertRun.run("run-o1", OWNER_ID, AGENT_ID, "thread-o", "trigger-o1", T0, T0);
    database.pragma("foreign_keys = ON");
    database.close();
    const repository = await SqliteProductStateRepository.open({
      stateRoot,
      minimumFreeBytes: 0,
      now: () => T0,
    });
    const hash = (seed: string) => createHash("sha256").update(seed).digest("hex").slice(0, 16);
    const shape = (messages: string[], overrides: Partial<ModelRequestShape> = {}) => ({
      system: hash("a"),
      tools: hash("b"),
      settings: hash("c"),
      messages: messages.map(hash),
      compactionSummaryAt: null,
      ...overrides,
    });
    const at = (minute: number) => `2026-10-30T01:${String(minute).padStart(2, "0")}:00.000Z`;
    try {
      const metrics = repository.developerMetrics();
      await metrics.recordReleaseStart({
        ...scope,
        release: "2026-10-29-aaa111",
        startedAt: at(0),
      });
      await metrics.recordReleaseStart({
        ...scope,
        release: "2026-10-29-aaa111",
        startedAt: at(1),
      });
      const store = repository.modelUsage();
      const call = (
        id: string,
        run: string,
        minute: number,
        overrides: Partial<ModelUsageObservation>,
      ) =>
        store.record(
          observation(id, { runId: createRunId(run), occurredAt: at(minute), ...overrides }),
        );
      await call("s1-a", "run-s1", 2, { cacheReadTokens: 0, requestShape: shape(["1"]) });
      await call("s1-b", "run-s1", 3, { cacheReadTokens: 3900, requestShape: shape(["1", "2"]) });
      await call("o1-a", "run-o1", 4, { cacheReadTokens: 0, requestShape: shape(["9"]) });
      await call("s1-c", "run-s1", 5, {
        cacheReadTokens: 100,
        requestShape: shape(["1", "2", "3"], { tools: hash("d") }),
      });
      await metrics.recordReleaseStart({
        ...scope,
        release: "2026-10-30-bbb222",
        startedAt: at(10),
      });
      await call("s2-a", "run-s2", 11, {
        cacheReadTokens: 0,
        requestShape: shape(["1", "2", "3", "4"], { tools: hash("d") }),
      });
      await call("s2-b", "run-s2", 12, {
        cacheReadTokens: 0,
        requestShape: shape(["1", "x", "3", "4", "5"], { tools: hash("d") }),
      });
      await call("s2-c", "run-s2", 13, {
        model: "other-model",
        cacheReadTokens: 0,
        requestShape: shape(["1", "x", "3", "4", "5", "6"], { tools: hash("d") }),
      });
      await call("s2-d", "run-s2", 14, {
        model: "other-model",
        cacheReadTokens: 0,
        requestShape: shape(["s", "7"], { tools: hash("d"), compactionSummaryAt: 0 }),
      });
      await call("s2-e", "run-s2", 15, {
        model: "other-model",
        cacheReported: false,
        cacheReadTokens: 0,
      });
      await expect(
        call("bad-shape", "run-s2", 16, {
          requestShape: { ...shape([]), messages: ["not a digest"] },
        }),
      ).rejects.toThrow();
      expect(
        schemaCatalog
          .filter((entry) =>
            ["model_request_shapes", "service_release_starts"].includes(entry.table),
          )
          .map((entry) => [entry.table, entry.productPort]),
      ).toEqual([
        ["model_request_shapes", "ModelUsageStorePort"],
        ["service_release_starts", "DeveloperMetricsPort"],
      ]);
      const sample = await metrics.read({
        ...scope,
        since: "2026-10-30T00:00:00.000Z",
        until: "2026-10-30T02:00:00.000Z",
        stuckBefore: "2026-10-30T00:00:00.000Z",
      });
      expect(sample.releases).toEqual([
        { release: "2026-10-29-aaa111", startedAt: at(0) },
        { release: "2026-10-30-bbb222", startedAt: at(10) },
      ]);
      expect(sample.cacheMisses).toEqual([
        { release: "2026-10-29-aaa111", cause: "tools_changed", count: 1, missedTokens: 3900 },
        { release: "2026-10-30-bbb222", cause: "compacted", count: 1, missedTokens: 4000 },
        { release: "2026-10-30-bbb222", cause: "expired_or_short", count: 1, missedTokens: 4000 },
        { release: "2026-10-30-bbb222", cause: "messages_changed", count: 1, missedTokens: 4000 },
        { release: "2026-10-30-bbb222", cause: "model_changed", count: 1, missedTokens: 4000 },
      ]);
      expect(sample.cacheUnreportedCalls).toBe(1);
      expect(sample.cacheByRelease).toEqual(
        expect.arrayContaining([
          { release: "2026-10-29-aaa111", calls: 4, inputTokens: 16000, cacheReadTokens: 4000 },
          { release: "2026-10-30-bbb222", calls: 4, inputTokens: 16000, cacheReadTokens: 0 },
        ]),
      );
      expect(sample.cacheHours).toEqual([
        {
          hour: "2026-10-30T01:00:00.000Z",
          provider: "magpie",
          model: "himawari-main",
          calls: 6,
          inputTokens: 24000,
          cacheReadTokens: 4000,
        },
        {
          hour: "2026-10-30T01:00:00.000Z",
          provider: "magpie",
          model: "other-model",
          calls: 2,
          inputTokens: 8000,
          cacheReadTokens: 0,
        },
      ]);
    } finally {
      await repository.close();
    }
  });
});
