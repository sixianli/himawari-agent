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

const OWNER = "owner-model-availability";
const AGENT = "agent-model-availability";
const FOUND = "2026-12-19T01:36:00.000Z";
const CHECKED = "2026-12-19T02:00:00.000Z";
const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
});

async function store() {
  const directory = await mkdtemp(path.join(tmpdir(), "himawari-model-availability-"));
  directories.push(directory);
  const databasePath = path.join(directory, "product.sqlite");
  const database = openQualifiedDatabase(databasePath);
  applyMigrations(database, await loadBundledMigrations());
  database.prepare("INSERT INTO owners (id, revision) VALUES (?, 0)").run(OWNER);
  database
    .prepare("INSERT INTO agents (id, owner_id, revision) VALUES (?, ?, 0)")
    .run(AGENT, OWNER);
  database.close();
  const repository = await SqliteProductStateRepository.open({
    stateRoot: directory,
    databasePath,
    minimumFreeBytes: 0,
    now: () => FOUND,
  });
  return { repository, databasePath };
}

describe("the record of models a provider refused", () => {
  it("keeps the first sighting, updates the last check, clears on success and goes with the agent", async () => {
    const { repository, databasePath } = await store();
    const availability = repository.modelAvailability();
    const scope = { ownerId: OWNER, agentId: AGENT };
    const refused = {
      ...scope,
      modelRef: "magpie:opencode-go/deepseek-v4.1-flash",
      provider: "opencode-go",
      reason: "refused" as const,
      httpStatus: 403,
      detail: "The OpenCode Go subscription for this API key's workspace has ended.",
    };
    try {
      expect(await availability.list(scope)).toEqual([]);
      await availability.record({ ...refused, at: FOUND });
      const again = await availability.record({
        ...refused,
        reason: "quota_exceeded",
        httpStatus: 400,
        at: CHECKED,
      });
      expect(again).toEqual({
        modelRef: refused.modelRef,
        provider: "opencode-go",
        reason: "quota_exceeded",
        httpStatus: 400,
        detail: refused.detail,
        foundAt: FOUND,
        checkedAt: CHECKED,
      });
      expect(await availability.list(scope)).toEqual([again]);
      await expect(
        availability.record({ ...refused, httpStatus: 503, at: FOUND }),
      ).rejects.toMatchObject({ code: "PORT_INVALID_OPERATION" });
      await expect(
        availability.record({ ...refused, reason: "busy" as never, at: FOUND }),
      ).rejects.toMatchObject({ code: "PORT_INVALID_OPERATION" });
      await expect(
        availability.record({ ...refused, detail: "x".repeat(401), at: FOUND }),
      ).rejects.toMatchObject({ code: "PORT_INVALID_OPERATION" });
      expect(await availability.clear({ ...scope, modelRef: refused.modelRef })).toBe(true);
      expect(await availability.clear({ ...scope, modelRef: refused.modelRef })).toBe(false);
      expect(await availability.list(scope)).toEqual([]);
      await availability.record({ ...refused, at: FOUND });
    } finally {
      await repository.close();
    }
    const database = openQualifiedDatabase(databasePath);
    try {
      database.prepare("DELETE FROM agents WHERE id = ?").run(AGENT);
      expect(database.prepare("SELECT count(*) AS rows FROM model_unavailability").get()).toEqual({
        rows: 0,
      });
    } finally {
      database.close();
    }
    expect(schemaCatalog.find(({ table }) => table === "model_unavailability")).toMatchObject({
      productPort: "ModelAvailabilityStorePort",
      encryption: "metadata_only",
    });
  });
});
