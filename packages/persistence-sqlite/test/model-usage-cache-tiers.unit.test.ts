import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openQualifiedDatabase, SqliteProductStateRepository } from "../src/index.ts";
import { copyMigratedDatabase } from "./support/migrated-database.ts";

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function opened() {
  const stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-cache-tiers-"));
  directories.push(stateRoot);
  const databasePath = path.join(stateRoot, "product.sqlite");
  await copyMigratedDatabase(databasePath);
  const repository = await SqliteProductStateRepository.open({ stateRoot, minimumFreeBytes: 0 });
  const database = openQualifiedDatabase(databasePath);
  database.pragma("foreign_keys = OFF");
  try {
    database.prepare("INSERT INTO owners (id, revision) VALUES ('o', 0)").run();
    database.prepare("INSERT INTO agents (id, owner_id, revision) VALUES ('a', 'o', 0)").run();
  } finally {
    database.close();
  }
  return { repository, databasePath };
}

const observation = (invocationId: string, extra: Record<string, unknown>) => ({
  ownerId: "o" as never,
  agentId: "a" as never,
  runId: "r" as never,
  invocationId,
  purpose: "chat" as const,
  source: "agent-stream" as const,
  provider: "magpie",
  model: "claude-2/claude-sonnet-5-5",
  inputTokens: 50_000,
  outputTokens: 10,
  cacheReadTokens: 41_250,
  cacheWriteTokens: 8_000,
  cacheReported: true,
  occurredAt: "2026-12-16T15:00:00.000Z",
  ...extra,
});

describe("[ADR-0339-D2] the usage table keeps which cache tier each write went to", () => {
  it("stores the five-minute and one-hour writes, leaves both empty when the receipt did not split them, and takes keepalive calls", async () => {
    const { repository, databasePath } = await opened();
    try {
      await repository
        .modelUsage()
        .record(
          observation("split", { cacheWriteTiers: { fiveMinuteTokens: 0, oneHourTokens: 8_000 } }),
        );
      await repository.modelUsage().record(observation("unsplit", {}));
      await repository
        .modelUsage()
        .record(observation("warm", { purpose: "cache-keepalive", outputTokens: 1 }));
      const database = openQualifiedDatabase(databasePath);
      try {
        expect(
          database
            .prepare(
              `SELECT invocation_id, purpose, cache_write_5m_tokens, cache_write_1h_tokens
                 FROM model_usage_observations ORDER BY invocation_id`,
            )
            .all(),
        ).toEqual([
          {
            invocation_id: "split",
            purpose: "chat",
            cache_write_5m_tokens: 0,
            cache_write_1h_tokens: 8_000,
          },
          {
            invocation_id: "unsplit",
            purpose: "chat",
            cache_write_5m_tokens: null,
            cache_write_1h_tokens: null,
          },
          {
            invocation_id: "warm",
            purpose: "cache-keepalive",
            cache_write_5m_tokens: null,
            cache_write_1h_tokens: null,
          },
        ]);
      } finally {
        database.close();
      }
    } finally {
      await repository.close();
    }
  });

  it("refuses tiers that add up to more than the input not read from cache, or that are not counts", async () => {
    const { repository } = await opened();
    try {
      for (const tiers of [
        { fiveMinuteTokens: 5_000, oneHourTokens: 5_000 },
        { fiveMinuteTokens: -1, oneHourTokens: 0 },
        { fiveMinuteTokens: 1.5, oneHourTokens: 0 },
      ]) {
        await expect(
          repository.modelUsage().record(observation("bad", { cacheWriteTiers: tiers })),
        ).rejects.toThrow();
      }
    } finally {
      await repository.close();
    }
  });
});
