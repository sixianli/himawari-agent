import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  openQualifiedDatabase,
  SqliteProductStateRepository,
} from "@himawari-agent/persistence-sqlite";
import { copyMigratedDatabase } from "@himawari-agent/persistence-sqlite/test-support";
import { afterEach, describe, expect, it } from "vitest";
import { recordReleaseStart } from "../src/production-release-start.js";

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe("[ADR-0327] the release the service starts on", () => {
  it("records the release directory once per change and nothing when the service runs outside a release", async () => {
    const stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-release-start-"));
    directories.push(stateRoot);
    const databasePath = path.join(stateRoot, "product.sqlite");
    await copyMigratedDatabase(databasePath);
    const repository = await SqliteProductStateRepository.open({ stateRoot, minimumFreeBytes: 0 });
    const seed = openQualifiedDatabase(databasePath);
    seed.prepare("INSERT INTO owners (id, revision) VALUES ('o', 0)").run();
    seed.prepare("INSERT INTO agents (id, owner_id, revision) VALUES ('a', 'o', 0)").run();
    seed.close();
    const failures: unknown[] = [];
    const start = (file: string, startedAt: string) =>
      recordReleaseStart({
        metrics: repository.developerMetrics(),
        ownerId: "o",
        agentId: "a",
        startedAt,
        onFailure: (error) => failures.push(error),
        file,
      });
    try {
      const inRelease = (name: string) =>
        path.join("/srv/himawari/releases", name, "apps/agent-service/dist/service-main.js");
      await start(inRelease("2026-12-06-abc1234"), "2026-12-06T01:00:00.000Z");
      await start(inRelease("2026-12-06-abc1234"), "2026-12-06T02:00:00.000Z");
      await start(
        "/home/user/checkout/apps/agent-service/src/service-main.ts",
        "2026-12-06T03:00:00.000Z",
      );
      await start(inRelease("2026-12-07-def5678"), "2026-12-07T01:00:00.000Z");
      await start(inRelease("2026-12-06-abc1234"), "2026-12-07T02:00:00.000Z");
      const sample = await repository.developerMetrics().readFacts({
        ownerId: "o",
        agentId: "a",
        since: "2026-12-01T00:00:00.000Z",
        until: "2026-12-08T00:00:00.000Z",
        spendSince: "2026-12-01T00:00:00.000Z",
        actionsSince: "2026-12-01T00:00:00.000Z",
      });
      expect(sample.releases).toEqual([
        { release: "2026-12-06-abc1234", startedAt: "2026-12-06T01:00:00.000Z" },
        { release: "2026-12-07-def5678", startedAt: "2026-12-07T01:00:00.000Z" },
        { release: "2026-12-06-abc1234", startedAt: "2026-12-07T02:00:00.000Z" },
      ]);
      expect(failures).toEqual([]);
    } finally {
      await repository.close();
    }
  });
});
