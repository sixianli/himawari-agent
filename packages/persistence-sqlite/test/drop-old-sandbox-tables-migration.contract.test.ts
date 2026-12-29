import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";

import {
  applyMigrations,
  createVerifiedMigrationSnapshot,
  loadBundledMigrations,
  openQualifiedDatabase,
  schemaCatalog,
} from "../src/index.ts";

const directories: string[] = [];
const OWNER = "owner-sandbox-drop";
const AGENT = "agent-sandbox-drop";
const AT = "2026-12-01T00:00:00.000Z";

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
});

type Database = ReturnType<typeof openQualifiedDatabase>;

function objects(database: Database): readonly { type: string; name: string; tbl_name: string }[] {
  return database
    .prepare(
      "SELECT type, name, tbl_name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name",
    )
    .all() as { type: string; name: string; tbl_name: string }[];
}

it("[ADR 0411] drops the old sandbox tables and keeps every reservation, its index and its revision triggers", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "himawari-sandbox-drop-"));
  directories.push(directory);
  const database = openQualifiedDatabase(path.join(directory, "product.sqlite"));
  const migrations = await loadBundledMigrations();
  const position = migrations.findIndex(({ name }) => name === "drop_old_sandbox_tables");
  const migration = migrations[position];
  if (!migration) throw new Error("migration missing");
  const dropped = (migration.retires ?? []).filter((name) => !name.includes("."));
  expect(dropped).toHaveLength(22);

  applyMigrations(database, migrations.slice(0, position));
  database.prepare("INSERT INTO owners (id, revision) VALUES (?, 0)").run(OWNER);
  database
    .prepare("INSERT INTO agents (id, owner_id, revision) VALUES (?, ?, 0)")
    .run(AGENT, OWNER);
  database
    .prepare(
      `INSERT INTO payloads
         (ref, owner_id, agent_id, classification, storage_kind, ciphertext, content_digest,
          encryption_algorithm, key_ref, lifecycle_state, created_at)
       VALUES ('payload:old', ?, ?, 'private', 'sqlite_blob', X'00', 'sha256:old', 'fixture',
         'fixture-key', 'active', ?)`,
    )
    .run(OWNER, AGENT, AT);
  database
    .prepare(
      `INSERT INTO capability_declarations
         (id, owner_id, agent_id, revision, version, integrity, status, declaration_ref, record_json)
       VALUES ('capability:old', ?, ?, 1, '1.0.0', 'sha256:old', 'active', 'payload:old', '{}')`,
    )
    .run(OWNER, AGENT);
  database
    .prepare(
      `INSERT INTO grants
         (id, owner_id, agent_id, revision, status, scope_ref, authorization_ref, expires_at)
       VALUES ('grant:kept', ?, ?, 0, 'active', 'scope:kept', 'authorization:kept', ?)`,
    )
    .run(OWNER, AGENT, AT);
  const insert = database.prepare(
    `INSERT INTO authorization_reservations (id, grant_id, status, cost_micros, expires_at, record_json)
     VALUES (?, 'grant:kept', ?, ?, ?, ?)`,
  );
  insert.run("reservation:open", "reserved", 5, AT, '{"step":1}');
  insert.run("reservation:used", "committed", 7, AT, '{"step":2}');
  const kept = () =>
    database
      .prepare(
        "SELECT id, grant_id, status, cost_micros, expires_at, record_json FROM authorization_reservations ORDER BY id",
      )
      .all();
  const revision = () =>
    database.prepare("SELECT value FROM authority_revision WHERE id = 1").pluck().get() as number;
  const rowsBefore = kept();
  const revisionBefore = revision();
  const objectsBefore = objects(database);
  expect(rowsBefore).toHaveLength(2);

  const snapshot = await createVerifiedMigrationSnapshot(
    database,
    path.join(directory, "pre-migration.sqlite"),
  );
  applyMigrations(database, migrations.slice(0, position + 1), { snapshot });

  expect(kept()).toEqual(rowsBefore);
  expect(revision()).toBe(revisionBefore);
  expect(objects(database)).toEqual(
    objectsBefore.filter(({ tbl_name }) => !dropped.includes(tbl_name)),
  );
  expect(database.pragma("table_info(authorization_reservations)")).not.toEqual(
    expect.arrayContaining([expect.objectContaining({ name: "handle_ref" })]),
  );
  expect(database.pragma("foreign_key_check")).toEqual([]);
  database
    .prepare("UPDATE authorization_reservations SET status = 'released' WHERE id = ?")
    .run("reservation:open");
  expect(revision()).toBe(revisionBefore + 1);
  const cataloged = schemaCatalog.map(({ table }) => table);
  expect(dropped.filter((table) => cataloged.includes(table))).toEqual([]);
  database.close();
}, 60_000);
