import path from "node:path";
import { expect, it } from "vitest";

import {
  applyMigrations,
  createVerifiedMigrationSnapshot,
  loadBundledMigrations,
  type openQualifiedDatabase,
} from "../src/index.ts";
import { databaseBuiltOnce } from "./support/database-built-once.ts";

const AT = "2027-01-01T00:00:00.000Z";
const DROPPED = [
  "gateway_read_model_metadata",
  "gateway_run_snapshots",
  "gateway_stream_events",
  "gateway_thread_snapshots",
  "thread_fork_lineage",
];

type Database = ReturnType<typeof openQualifiedDatabase>;

const openBeforeDrop = databaseBuiltOnce("first-gateway-drop", async ({ database }) => {
  const migrations = await loadBundledMigrations();
  const position = migrations.findIndex(
    ({ name }) => name === "drop_first_gateway_and_fork_tables",
  );
  expect(position).toBeGreaterThan(0);
  applyMigrations(database, migrations.slice(0, position));
  database.prepare("INSERT INTO owners (id, revision) VALUES ('owner', 0)").run();
  database
    .prepare("INSERT INTO agents (id, owner_id, revision) VALUES ('agent', 'owner', 0)")
    .run();
  for (const id of ["kept", "deleted"])
    database
      .prepare(
        `INSERT INTO threads (id, owner_id, agent_id, revision, status, created_at, updated_at)
         VALUES (?, 'owner', 'agent', 0, 'open', ?, ?)`,
      )
      .run(id, AT, AT);
  return migrations.slice(0, position + 1);
});

const objects = (database: Database) =>
  database
    .prepare(
      "SELECT type, name, tbl_name FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name",
    )
    .all() as { type: string; name: string; tbl_name: string }[];

const snapshotOf = async (database: Database, directory: string) =>
  await createVerifiedMigrationSnapshot(database, path.join(directory, "pre-migration.sqlite"));

it("drops the first gateway's tables and the copied-chat table, keeps the chats, and a chat can still be deleted", async () => {
  const { database, directory, built } = await openBeforeDrop();
  const before = objects(database);
  const chats = database.prepare("SELECT * FROM threads ORDER BY id").all();

  applyMigrations(database, built, { snapshot: await snapshotOf(database, directory) });

  expect(database.prepare("SELECT * FROM threads ORDER BY id").all()).toEqual(chats);
  expect(objects(database)).toEqual(
    before.filter(
      ({ name, tbl_name }) => !DROPPED.includes(tbl_name) && name !== "thread_fork_source_deleted",
    ),
  );
  expect(database.pragma("foreign_key_check")).toEqual([]);
  database.prepare("DELETE FROM threads WHERE id = 'deleted'").run();
  expect(database.prepare("SELECT id FROM threads").pluck().all()).toEqual(["kept"]);
  database.close();
});

it.each(DROPPED)("stops and drops nothing when %s still holds a row", async (table) => {
  const { database, directory, built } = await openBeforeDrop();
  const columns = (database.pragma(`table_info(${table})`) as { name: string }[]).map(
    ({ name }) => name,
  );
  database.pragma("foreign_keys = OFF");
  database
    .prepare(`INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "1")})`)
    .run();
  database.pragma("foreign_keys = ON");
  const before = objects(database);
  const snapshot = await snapshotOf(database, directory);

  expect(() => applyMigrations(database, built, { snapshot })).toThrow("dropped_tables_are_empty");

  expect(objects(database)).toEqual(before);
  expect(database.prepare(`SELECT COUNT(*) FROM ${table}`).pluck().get()).toBe(1);
  database.close();
});
