import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { openQualifiedDatabase, SqliteProductStateRepository } from "../src/index.ts";
import { schemaCatalog } from "../src/schema-catalog.ts";
import { copyMigratedDatabase } from "./support/migrated-database.ts";

const OWNER = "owner-model-jobs";
const AGENT = "agent-model-jobs";
const FIRST = "2026-12-26T01:00:00.000Z";
const LATER = "2026-12-27T01:00:00.000Z";
const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
});

describe("每种活换过谁、哪次交回来的不合格", () => {
  it("按发生的先后读回，拒收写错的，跟着 agent 一起删", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "himawari-model-jobs-"));
    directories.push(directory);
    const databasePath = path.join(directory, "product.sqlite");
    await copyMigratedDatabase(databasePath);
    const prepared = openQualifiedDatabase(databasePath);
    prepared.prepare("INSERT INTO owners (id, revision) VALUES (?, 0)").run(OWNER);
    prepared
      .prepare("INSERT INTO agents (id, owner_id, revision) VALUES (?, ?, 0)")
      .run(AGENT, OWNER);
    prepared.close();
    const repository = await SqliteProductStateRepository.open({
      stateRoot: directory,
      databasePath,
      minimumFreeBytes: 0,
      now: () => FIRST,
    });
    const events = repository.modelJobEvents();
    const scope = { ownerId: OWNER, agentId: AGENT };
    const assigned = {
      job: "thread-title",
      event: "assigned" as const,
      modelRef: "magpie:small",
      thinkingLevel: "low" as const,
      occurredAt: LATER,
    };
    const rejected = {
      ...assigned,
      event: "rejected" as const,
      thinkingLevel: null,
      occurredAt: FIRST,
    };
    try {
      expect(await events.list(scope)).toEqual([]);
      expect(await events.append({ ...scope, ...assigned })).toEqual(assigned);
      await events.append({ ...scope, ...rejected });
      expect(await events.list(scope)).toEqual([assigned, rejected]);
      expect(await events.list({ ...scope, agentId: "someone-else" })).toEqual([]);
      for (const wrong of [
        { ...assigned, event: "praised" as never },
        { ...assigned, job: "" },
        { ...assigned, modelRef: "m".repeat(201) },
        { ...assigned, thinkingLevel: "" as never },
        { ...assigned, occurredAt: "昨天" },
      ])
        await expect(events.append({ ...scope, ...wrong })).rejects.toMatchObject({
          code: "PORT_INVALID_OPERATION",
        });
    } finally {
      await repository.close();
    }
    const database = openQualifiedDatabase(databasePath);
    try {
      database.prepare("DELETE FROM agents WHERE id = ?").run(AGENT);
      expect(database.prepare("SELECT count(*) AS rows FROM model_job_events").get()).toEqual({
        rows: 0,
      });
    } finally {
      database.close();
    }
    expect(schemaCatalog.find(({ table }) => table === "model_job_events")).toMatchObject({
      productPort: "ModelJobEventStorePort",
      encryption: "metadata_only",
    });
  });
});
