import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";

import {
  applyMigrations,
  createVerifiedMigrationSnapshot,
  loadBundledMigrations,
  openQualifiedDatabase,
} from "../src/index.ts";

const MIGRATION = "20261222033955";
const T0 = "2026-12-20T09:00:00.000Z";
const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
});

it("[ADR-0379] counts background work opened before the upgrade as the owner's, so its result still gets an answer", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "himawari-started-by-migration-"));
  directories.push(directory);
  const database = openQualifiedDatabase(path.join(directory, "product.sqlite"));
  try {
    const migrations = await loadBundledMigrations();
    const target = migrations.find(({ id }) => id === MIGRATION);
    if (!target) throw new Error("MIGRATION_MISSING");
    applyMigrations(
      database,
      migrations.filter((migration) => migration.sequence < target.sequence),
    );
    database.pragma("foreign_keys = OFF");
    database
      .prepare(
        `INSERT INTO subthreads (thread_id, owner_id, agent_id, parent_thread_id, matter, open_key,
           opened_by_run_id, brief_ref, classification, status, created_at, updated_at)
         VALUES ('thread:subthread:old', 'owner-a', 'agent-a', 'thread-main', '看牙', 'key-old',
           'run-old', 'brief-old', 'private', 'open', ?, ?)`,
      )
      .run(T0, T0);
    const snapshot = await createVerifiedMigrationSnapshot(
      database,
      path.join(directory, "pre-migration.sqlite"),
    );
    applyMigrations(database, migrations, { snapshot });
    expect(
      database.prepare("SELECT matter, status, started_by, basis_ref FROM subthreads").all(),
    ).toEqual([{ matter: "看牙", status: "open", started_by: "owner", basis_ref: null }]);
  } finally {
    database.close();
  }
}, 30_000);
