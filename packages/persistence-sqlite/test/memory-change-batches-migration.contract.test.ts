import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { applyMigrations, loadBundledMigrations, openQualifiedDatabase } from "../src/index.ts";
import { schemaCatalog } from "../src/schema-catalog.ts";

const directories: string[] = [];
const T0 = "2026-12-03T00:00:00.000Z";
const OWNER = "owner-batch-migration";
const AGENT = "agent-batch-migration";

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
});

async function migrated() {
  const directory = await mkdtemp(path.join(tmpdir(), "himawari-batch-migration-"));
  directories.push(directory);
  const database = openQualifiedDatabase(path.join(directory, "product.sqlite"));
  applyMigrations(database, await loadBundledMigrations());
  database.prepare("INSERT INTO owners (id, revision) VALUES (?, 0)").run(OWNER);
  database
    .prepare("INSERT INTO agents (id, owner_id, revision) VALUES (?, ?, 0)")
    .run(AGENT, OWNER);
  database.pragma("foreign_keys = OFF");
  database
    .prepare(
      `INSERT INTO memory_records (id, owner_id, agent_id, revision, status, content_ref,
        classification, inference, confidence_permille, policy_version, updated_at)
       VALUES ('m-1', ?, ?, 2, 'active', 'payload-x', 'private', 0, 800, 'p', ?)`,
    )
    .run(OWNER, AGENT, T0);
  database.pragma("foreign_keys = ON");
  return database;
}

describe("memory change batches migration", () => {
  it("lists the new tables in the schema catalog with how they are deleted", () => {
    const tables = new Map(schemaCatalog.map((entry) => [entry.table, entry]));
    for (const table of [
      "memory_change_batch_kinds",
      "memory_change_batches",
      "memory_change_batch_items",
    ])
      expect(tables.get(table)?.productPort).toBe("MemoryChangeBatchStorePort");
  });

  it("knows the dream kind and refuses an unknown kind, a created item with a before version and an update without the old text", async () => {
    const database = await migrated();
    const batch = database.prepare(
      `INSERT INTO memory_change_batches (id, owner_id, agent_id, kind, status, attempts, started_at)
       VALUES (?, ?, ?, ?, 'completed', 1, ?)`,
    );
    batch.run("batch-1", OWNER, AGENT, "dream", T0);
    expect(() => batch.run("batch-2", OWNER, AGENT, "guess", T0)).toThrow(/FOREIGN KEY/u);
    const item = database.prepare(
      `INSERT INTO memory_change_batch_items (batch_id, ordinal, memory_id, action, before_revision,
        before_content_ref, after_revision) VALUES ('batch-1', ?, 'm-1', ?, ?, ?, 3)`,
    );
    item.run(0, "updated", 2, "payload-old");
    expect(() => item.run(1, "created", 2, null)).toThrow(/CHECK/u);
    expect(() => item.run(2, "updated", 2, null)).toThrow(/CHECK/u);
    database.prepare("DELETE FROM memory_records WHERE id = 'm-1'").run();
    expect(
      database.prepare("SELECT count(*) AS count FROM memory_change_batch_items").get(),
    ).toEqual({ count: 0 });
    database.close();
  });
});
