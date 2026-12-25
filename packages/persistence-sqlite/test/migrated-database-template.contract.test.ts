import { copyFile, mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  applyMigrations,
  loadBundledMigrations,
  openQualifiedDatabase,
  type SqliteDatabase,
} from "../src/index.ts";
import {
  buildMigratedTemplate,
  migratedDatabaseTemplate,
  openMigratedDatabase,
} from "./support/migrated-database.ts";

function shape(database: SqliteDatabase) {
  return {
    schema: database
      .prepare("SELECT type, name, tbl_name, sql FROM sqlite_schema ORDER BY type, name")
      .all(),
    ledger: database
      .prepare(
        "SELECT sequence, name, phase, digest, migration_id FROM schema_migration_ledger ORDER BY sequence",
      )
      .all(),
    rows: (
      database
        .prepare(
          "SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
        )
        .pluck()
        .all() as string[]
    ).map((name) => [name, database.prepare(`SELECT count(*) FROM "${name}"`).pluck().get()]),
  };
}

describe("tests start from one copy of the migrated product database", () => {
  let directory: string;
  beforeEach(async () => {
    directory = await mkdtemp(path.join(tmpdir(), "himawari-template-"));
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(directory, { recursive: true, force: true });
  });

  it("holds exactly what running every migration on an empty file gives", async () => {
    const copied = await openMigratedDatabase(path.join(directory, "copied.sqlite"));
    const migrated = openQualifiedDatabase(path.join(directory, "migrated.sqlite"));
    try {
      applyMigrations(migrated, await loadBundledMigrations());
      expect(shape(copied)).toEqual(shape(migrated));
    } finally {
      copied.close();
      migrated.close();
    }
  }, 30_000);

  it("gives every test its own file", async () => {
    const first = await openMigratedDatabase(path.join(directory, "first.sqlite"));
    const second = await openMigratedDatabase(path.join(directory, "second.sqlite"));
    try {
      first.prepare("INSERT INTO owners (id, revision) VALUES ('owner', 0)").run();
      expect(second.prepare("SELECT count(*) FROM owners").pluck().get()).toBe(0);
    } finally {
      first.close();
      second.close();
    }
  });

  it("leaves one finished template when several test workers build it together", async () => {
    const template = path.join(directory, "template.sqlite");
    const firstTwo = (await loadBundledMigrations()).slice(0, 2);
    await Promise.all([1, 2, 3].map(() => buildMigratedTemplate(template, firstTwo)));
    expect(await readdir(directory)).toEqual(["template.sqlite"]);
    const database = openQualifiedDatabase(template);
    try {
      expect(shape(database).ledger).toHaveLength(2);
    } finally {
      database.close();
    }
  });

  it("refuses a template that lost a migration instead of testing on it", async () => {
    const template = await migratedDatabaseTemplate();
    const damagedTemplate = path.join(
      directory,
      path.basename(path.dirname(template)),
      path.basename(template),
    );
    await mkdir(path.dirname(damagedTemplate));
    await copyFile(template, damagedTemplate);
    const damaged = openQualifiedDatabase(damagedTemplate);
    damaged
      .prepare(
        "DELETE FROM schema_migration_ledger WHERE sequence = (SELECT max(sequence) FROM schema_migration_ledger)",
      )
      .run();
    damaged.pragma("wal_checkpoint(TRUNCATE)");
    damaged.close();
    vi.stubEnv("TMPDIR", directory);
    vi.resetModules();
    const worker = await import("./support/migrated-database.ts");
    await expect(
      worker.openMigratedDatabase(path.join(directory, "after.sqlite")),
    ).rejects.toMatchObject({ code: "SQLITE_MIGRATION_SNAPSHOT_REQUIRED" });
  });
});
