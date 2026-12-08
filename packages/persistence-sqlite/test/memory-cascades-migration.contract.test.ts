import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  applyMigrations,
  createVerifiedMigrationSnapshot,
  loadBundledMigrations,
  openQualifiedDatabase,
} from "../src/index.ts";
import { schemaCatalog } from "../src/schema-catalog.ts";

const directories: string[] = [];
const T0 = "2026-12-04T00:00:00.000Z";
const T1 = "2026-12-04T01:00:00.000Z";
const OWNER = "owner-cascade-migration";
const AGENT = "agent-cascade-migration";

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
});

async function migrated() {
  const directory = await mkdtemp(path.join(tmpdir(), "himawari-cascade-migration-"));
  directories.push(directory);
  const database = openQualifiedDatabase(path.join(directory, "product.sqlite"));
  applyMigrations(database, await loadBundledMigrations());
  database.prepare("INSERT INTO owners (id, revision) VALUES (?, 0)").run(OWNER);
  database
    .prepare("INSERT INTO agents (id, owner_id, revision) VALUES (?, ?, 0)")
    .run(AGENT, OWNER);
  database.pragma("foreign_keys = OFF");
  const record = database.prepare(
    `INSERT INTO memory_records (id, owner_id, agent_id, revision, status, content_ref,
      classification, inference, confidence_permille, policy_version, updated_at, category)
     VALUES (?, ?, ?, 2, 'active', ?, 'private', 0, 800, 'p', ?, ?)`,
  );
  record.run("m-fact", OWNER, AGENT, "payload-fact", T0, "identity");
  database
    .prepare(
      `INSERT INTO memory_records (id, owner_id, agent_id, revision, status, content_ref,
        classification, inference, confidence_permille, policy_version, updated_at, category)
       VALUES ('m-new', ?, ?, 0, 'active', ?, 'private', 0, 800, 'p', ?, 'other')`,
    )
    .run(OWNER, AGENT, "x".repeat(600), T0);
  record.run("m-rule", OWNER, AGENT, "payload-rule", T0, "rule");
  database.pragma("foreign_keys = ON");
  return database;
}

const requests = (database: ReturnType<typeof openQualifiedDatabase>) =>
  database
    .prepare(
      `SELECT memory_id AS memoryId, before_revision AS beforeRevision,
        before_content_ref AS beforeContentRef, after_revision AS afterRevision, trashed
       FROM memory_cascade_requests ORDER BY id`,
    )
    .all();

describe("memory cascades migration", () => {
  it("lists the new tables in the schema catalog under the change batch port", () => {
    const tables = new Map(schemaCatalog.map((entry) => [entry.table, entry]));
    for (const table of [
      "memory_cascade_requests",
      "memory_change_flag_kinds",
      "memory_change_batch_flags",
    ])
      expect(tables.get(table)?.productPort).toBe("MemoryChangeBatchStorePort");
  });

  it("asks for a cascade when a memory's words change or it is trashed, and not for rules, status-only changes or the same revision", async () => {
    const database = await migrated();
    database.pragma("foreign_keys = OFF");
    const update = database.prepare(
      "UPDATE memory_records SET revision = ?, content_ref = ?, status = ?, updated_at = ? WHERE id = ?",
    );
    update.run(3, "payload-fact-2", "active", T1, "m-fact");
    update.run(4, "payload-fact-2", "active", T1, "m-fact");
    update.run(5, "payload-fact-2", "trashed", T1, "m-fact");
    update.run(6, "payload-fact-2", "active", T1, "m-fact");
    update.run(3, "payload-rule-2", "active", T1, "m-rule");
    database.pragma("foreign_keys = ON");
    expect(requests(database)).toEqual([
      {
        memoryId: "m-fact",
        beforeRevision: 2,
        beforeContentRef: "payload-fact",
        afterRevision: 3,
        trashed: 0,
      },
      {
        memoryId: "m-fact",
        beforeRevision: 4,
        beforeContentRef: "payload-fact-2",
        afterRevision: 5,
        trashed: 1,
      },
    ]);
    database.close();
  });

  it("never blocks a write the memory table itself allows, such as the first revision or a long content reference", async () => {
    const database = await migrated();
    database.pragma("foreign_keys = OFF");
    database
      .prepare(
        "UPDATE memory_records SET revision = 1, content_ref = 'payload-new' WHERE id = 'm-new'",
      )
      .run();
    database.pragma("foreign_keys = ON");
    expect(requests(database)).toEqual([
      {
        memoryId: "m-new",
        beforeRevision: 0,
        beforeContentRef: "x".repeat(600),
        afterRevision: 1,
        trashed: 0,
      },
    ]);
    database.close();
  });

  it("knows the cascade kind and the two flags, refuses an unknown flag, and drops flags with their memory", async () => {
    const database = await migrated();
    database
      .prepare(
        `INSERT INTO memory_change_batches (id, owner_id, agent_id, kind, status, attempts, started_at)
         VALUES ('cascade:1', ?, ?, 'cascade', 'completed', 1, ?)`,
      )
      .run(OWNER, AGENT, T0);
    const flag = database.prepare(
      `INSERT INTO memory_change_batch_flags (batch_id, memory_id, flag, flagged_at)
       VALUES ('cascade:1', ?, ?, ?)`,
    );
    expect(() => flag.run("m-fact", "maybe", T0)).toThrow(/FOREIGN KEY/u);
    flag.run("m-fact", "stale", T0);
    flag.run("m-rule", "unsure", T0);
    database.prepare("DELETE FROM memory_records WHERE id = 'm-fact'").run();
    expect(
      database.prepare("SELECT memory_id AS memoryId FROM memory_change_batch_flags").all(),
    ).toEqual([{ memoryId: "m-rule" }]);
    database.close();
  });

  it("[ADR-0318-import] keeps every waiting request through the rebuild and still asks for a cascade afterwards", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "himawari-cascade-import-migration-"));
    directories.push(directory);
    const database = openQualifiedDatabase(path.join(directory, "product.sqlite"));
    const migrations = await loadBundledMigrations();
    const index = migrations.findIndex(
      ({ name }) => name === "memory_cascade_requests_for_imports",
    );
    expect(index).toBeGreaterThan(0);
    applyMigrations(database, migrations.slice(0, index));
    database.prepare("INSERT INTO owners (id, revision) VALUES (?, 0)").run(OWNER);
    database
      .prepare("INSERT INTO agents (id, owner_id, revision) VALUES (?, ?, 0)")
      .run(AGENT, OWNER);
    database.pragma("foreign_keys = OFF");
    database
      .prepare(
        `INSERT INTO memory_records (id, owner_id, agent_id, revision, status, content_ref,
          classification, inference, confidence_permille, policy_version, updated_at, category)
         VALUES ('m-fact', ?, ?, 2, 'active', 'payload-fact', 'private', 0, 800, 'p', ?, 'identity')`,
      )
      .run(OWNER, AGENT, T0);
    database
      .prepare(
        "UPDATE memory_records SET revision = 3, content_ref = 'payload-fact-2', updated_at = ? WHERE id = 'm-fact'",
      )
      .run(T1);
    database.pragma("foreign_keys = ON");
    const snapshot = await createVerifiedMigrationSnapshot(
      database,
      path.join(directory, "pre-migration.sqlite"),
    );
    applyMigrations(database, migrations, { snapshot });
    database.pragma("foreign_keys = OFF");
    database
      .prepare(
        "UPDATE memory_records SET revision = 4, content_ref = 'payload-fact-3', updated_at = ? WHERE id = 'm-fact'",
      )
      .run(T1);
    database.pragma("foreign_keys = ON");
    expect(requests(database)).toEqual([
      {
        memoryId: "m-fact",
        beforeRevision: 2,
        beforeContentRef: "payload-fact",
        afterRevision: 3,
        trashed: 0,
      },
      {
        memoryId: "m-fact",
        beforeRevision: 3,
        beforeContentRef: "payload-fact-2",
        afterRevision: 4,
        trashed: 0,
      },
    ]);
    expect(
      database
        .prepare(
          "SELECT name FROM sqlite_schema WHERE tbl_name = 'memory_cascade_requests' AND type = 'index' AND name NOT LIKE 'sqlite_%'",
        )
        .all(),
    ).toEqual([{ name: "memory_cascade_requests_pending_index" }]);
    database.close();
  });

  it("[ADR-0318-import] takes a request for a newly imported memory with no before, and refuses half a before or a trashed import", async () => {
    const database = await migrated();
    const insert = database.prepare(
      `INSERT INTO memory_cascade_requests (owner_id, agent_id, memory_id, before_revision,
        before_content_ref, after_revision, trashed, requested_at)
       VALUES (?, ?, 'm-fact', ?, ?, ?, ?, ?)`,
    );
    insert.run(OWNER, AGENT, null, null, 2, 0, T0);
    expect(() => insert.run(OWNER, AGENT, 1, null, 3, 0, T0)).toThrow(/CHECK/u);
    expect(() => insert.run(OWNER, AGENT, null, "payload-fact", 3, 0, T0)).toThrow(/CHECK/u);
    expect(() => insert.run(OWNER, AGENT, null, null, 3, 1, T0)).toThrow(/CHECK/u);
    expect(() => insert.run(OWNER, AGENT, null, null, 0, 0, T0)).toThrow(/CHECK/u);
    expect(requests(database)).toEqual([
      {
        memoryId: "m-fact",
        beforeRevision: null,
        beforeContentRef: null,
        afterRevision: 2,
        trashed: 0,
      },
    ]);
    database.close();
  });
});
