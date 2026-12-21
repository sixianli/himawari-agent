import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  openQualifiedDatabase,
  SqliteProductStateRepository,
} from "@himawari-agent/persistence-sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { seedToolUsage, toolUsageFor } from "../fixtures/tool-loading.ts";

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function seeded(loading: "production" | "all-resident") {
  const stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-tool-usage-seed-"));
  directories.push(stateRoot);
  const repository = await SqliteProductStateRepository.open({ stateRoot, minimumFreeBytes: 0 });
  const database = openQualifiedDatabase(path.join(stateRoot, "product.sqlite"));
  try {
    database.prepare("INSERT INTO owners (id, revision) VALUES ('o', 0)").run();
    database.prepare("INSERT INTO agents (id, owner_id, revision) VALUES ('a', 'o', 0)").run();
    seedToolUsage(
      database,
      { ownerId: "o", agentId: "a" },
      toolUsageFor(loading),
      "2026-12-20T00:00:00.000Z",
    );
  } finally {
    database.close();
  }
  return repository.modelUsage().toolUsageStats?.({
    ownerId: "o" as never,
    agentId: "a" as never,
    since: "2026-12-01T00:00:00.000Z",
  });
}

describe("[ADR-0360] 评测往干净安装里放的工具用量，产品读出来就是记下的那份", () => {
  it("生产用量逐项读回一致", async () => {
    expect(await seeded("production")).toEqual(toolUsageFor("production"));
  });

  it("REVERSE: 全部常驻那一边什么用量都没有", async () => {
    expect(await seeded("all-resident")).toMatchObject({ runs: 0, modelCalls: 0, toolRuns: {} });
  });
});
