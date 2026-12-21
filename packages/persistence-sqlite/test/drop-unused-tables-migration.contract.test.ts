import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  applyMigrations,
  createVerifiedMigrationSnapshot,
  loadBundledMigrations,
  openQualifiedDatabase,
  schemaCatalog,
} from "../src/index.ts";

const directories: string[] = [];
const OWNER = "owner-unused-tables";
const RETIRED = [
  "built_in_accounts",
  "built_in_challenges",
  "built_in_session_credentials",
  "github_coverage_gaps",
  "github_history_policy_operations",
  "github_installations",
  "github_repository_monitors",
  "github_webhook_receipts",
  "owner_identity_bindings",
  "thread_derivative_candidates",
  "thread_derivative_provenance",
  "thread_summaries",
];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
});

describe("drop unused tables migration", () => {
  it("drops all twelve tables while the owner that still has a binding row stays", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "himawari-unused-tables-"));
    directories.push(directory);
    const database = openQualifiedDatabase(path.join(directory, "product.sqlite"));
    const migrations = await loadBundledMigrations();
    const index = migrations.findIndex(({ name }) => name === "drop_unused_tables");
    expect(index).toBeGreaterThan(0);
    applyMigrations(database, migrations.slice(0, index));
    const tables = () =>
      database.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").pluck().all();
    expect(tables()).toEqual(expect.arrayContaining(RETIRED));
    database.exec(`
      INSERT INTO owners (id, revision) VALUES ('${OWNER}', 0);
      INSERT INTO owner_identity_bindings (owner_id, external_subject_ref, bound_at, status)
        VALUES ('${OWNER}', 'subject', '2026-11-01T00:00:00.000Z', 'active');
    `);
    const snapshot = await createVerifiedMigrationSnapshot(
      database,
      path.join(directory, "snapshot.sqlite"),
    );
    applyMigrations(database, migrations.slice(0, index + 1), { snapshot });

    expect(tables().filter((name) => RETIRED.includes(String(name)))).toEqual([]);
    expect(database.prepare("SELECT id FROM owners").pluck().all()).toEqual([OWNER]);
    expect(database.pragma("foreign_key_check")).toEqual([]);
    expect(schemaCatalog.filter(({ table }) => RETIRED.includes(table))).toEqual([]);
    database.close();
  });
});
