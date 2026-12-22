import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  applyMigrations,
  loadBundledMigrations,
  openQualifiedDatabase,
  SqliteProductStateRepository,
} from "../src/index.ts";
import { schemaCatalog } from "../src/schema-catalog.ts";

const OWNER = "owner-cache-keepalive";
const AGENT = "agent-cache-keepalive";
const NOW = "2026-12-17T00:00:00.000Z";
const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
});

async function store() {
  const directory = await mkdtemp(path.join(tmpdir(), "himawari-cache-keepalive-"));
  directories.push(directory);
  const databasePath = path.join(directory, "product.sqlite");
  const database = openQualifiedDatabase(databasePath);
  applyMigrations(database, await loadBundledMigrations());
  database.prepare("INSERT INTO owners (id, revision) VALUES (?, 0)").run(OWNER);
  database
    .prepare("INSERT INTO agents (id, owner_id, revision) VALUES (?, ?, 0)")
    .run(AGENT, OWNER);
  for (const thread of ["thread-main", "thread-other"])
    database
      .prepare(
        `INSERT INTO threads (id, owner_id, agent_id, revision, status, created_at, updated_at)
         VALUES (?, ?, ?, 0, 'open', ?, ?)`,
      )
      .run(thread, OWNER, AGENT, NOW, NOW);
  database.close();
  const repository = await SqliteProductStateRepository.open({
    stateRoot: directory,
    databasePath,
    minimumFreeBytes: 0,
    now: () => NOW,
  });
  return { repository, databasePath };
}

const scope = { ownerId: OWNER, agentId: AGENT };

function payload(ref: string) {
  return {
    ref,
    dataClassification: "private" as const,
    contentType: "application/json",
    ciphertext: new Uint8Array([1, 2, 3]),
    encryption: { algorithm: "test-sealed", keyRef: "key-1" },
    contentDigest: `sha256:${ref}`,
    createdAt: NOW,
  };
}

function payloadRows(databasePath: string): string[] {
  const database = openQualifiedDatabase(databasePath);
  try {
    return database
      .prepare("SELECT ref FROM payloads WHERE ref LIKE 'payload-%' ORDER BY ref")
      .pluck()
      .all() as string[];
  } finally {
    database.close();
  }
}

const facts = {
  ...scope,
  threadId: "thread-main",
  modelRef: "magpie:claude-2/claude-sonnet-5-5",
  provider: "magpie",
  model: "claude-2/claude-sonnet-5-5",
  retentionMs: 3_600_000,
  promptTokens: 60_000,
  sentAt: NOW,
  nextAt: "2026-12-17T00:54:00.000Z",
  rewriteCostMicros: 198_000,
};
const start = { ...facts, payload: payload("payload-1") };

describe("[ADR-0339-D3] the keepalive record of a thread's last request", () => {
  it("keeps one row per thread, counts warm-ups only for the payload it holds and stops once", async () => {
    const { repository, databasePath } = await store();
    const keepalive = repository.cacheKeepalive();
    try {
      expect(await keepalive.active(scope)).toEqual([]);
      await keepalive.remember(start);
      expect(
        await keepalive.warmed({
          ...scope,
          threadId: "thread-main",
          payloadRef: "payload-1",
          sentAt: "2026-12-17T00:54:00.000Z",
          nextAt: "2026-12-17T01:48:00.000Z",
          costMicros: 18_000,
        }),
      ).toBe(true);
      expect(
        await keepalive.warmed({
          ...scope,
          threadId: "thread-main",
          payloadRef: "payload-old",
          sentAt: "2026-12-17T00:55:00.000Z",
          nextAt: "2026-12-17T01:49:00.000Z",
          costMicros: 18_000,
        }),
      ).toBe(false);
      expect(await keepalive.active(scope)).toEqual([
        {
          ...facts,
          payloadRef: "payload-1",
          sentAt: "2026-12-17T00:54:00.000Z",
          nextAt: "2026-12-17T01:48:00.000Z",
          spentMicros: 18_000,
          warmCount: 1,
          stoppedAt: null,
          stopReason: null,
        },
      ]);
      const stop = {
        ...scope,
        threadId: "thread-main",
        payloadRef: "payload-1",
        at: "2026-12-17T01:00:00.000Z",
        reason: "not_read_from_cache" as const,
      };
      expect(await keepalive.stop(stop)).toBe(true);
      expect(await keepalive.stop(stop)).toBe(false);
      expect(await keepalive.active(scope)).toEqual([]);
      expect(payloadRows(databasePath)).toEqual([]);
      await keepalive.remember({ ...start, payload: payload("payload-2") });
      expect(await keepalive.active(scope)).toMatchObject([
        { payloadRef: "payload-2", spentMicros: 0, warmCount: 0, stopReason: null },
      ]);
      await keepalive.remember({ ...start, payload: payload("payload-3") });
      expect(payloadRows(databasePath)).toEqual(["payload-3"]);
      await keepalive.remember({
        ...start,
        threadId: "thread-other",
        payload: payload("payload-4"),
      });
      expect(await keepalive.active(scope)).toMatchObject([
        { threadId: "thread-other", payloadRef: "payload-4" },
      ]);
      expect(payloadRows(databasePath)).toEqual(["payload-4"]);
      expect(
        await keepalive.stop({
          ...scope,
          threadId: "thread-other",
          payloadRef: "payload-4",
          at: NOW,
          reason: "model_changed",
        }),
      ).toBe(true);
    } finally {
      await repository.close();
    }
    const database = openQualifiedDatabase(databasePath);
    try {
      database.prepare("DELETE FROM agents WHERE id = ?").run(AGENT);
      expect(database.prepare("SELECT count(*) AS rows FROM cache_keepalive_states").get()).toEqual(
        { rows: 0 },
      );
    } finally {
      database.close();
    }
    expect(schemaCatalog.find(({ table }) => table === "cache_keepalive_states")).toMatchObject({
      productPort: "CacheKeepaliveStorePort",
    });
  });

  it("refuses rows that could not be replayed or timed", async () => {
    const { repository } = await store();
    const keepalive = repository.cacheKeepalive();
    try {
      await expect(keepalive.remember({ ...start, retentionMs: 0 })).rejects.toMatchObject({
        code: "PORT_INVALID_OPERATION",
      });
      await expect(keepalive.remember({ ...start, nextAt: "soon" })).rejects.toMatchObject({
        code: "PORT_INVALID_OPERATION",
      });
      await expect(keepalive.remember({ ...start, threadId: " " })).rejects.toMatchObject({
        code: "PORT_INVALID_OPERATION",
      });
      await expect(
        keepalive.stop({
          ...scope,
          threadId: "thread-main",
          payloadRef: "payload-1",
          at: NOW,
          reason: "bored" as never,
        }),
      ).rejects.toMatchObject({ code: "PORT_INVALID_OPERATION" });
      expect(await keepalive.active(scope)).toEqual([]);
    } finally {
      await repository.close();
    }
  });
});
