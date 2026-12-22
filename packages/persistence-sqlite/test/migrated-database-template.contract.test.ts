import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  applyMigrations,
  loadBundledMigrations,
  openQualifiedDatabase,
  type SqliteDatabase,
} from "../src/index.ts";
import { openMigratedDatabase } from "./support/migrated-database.ts";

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

  const freshWorker = async () => {
    vi.stubEnv("TMPDIR", directory);
    vi.resetModules();
    return import("./support/migrated-database.ts");
  };
  const templates = async () => {
    const [root] = (await readdir(directory)).filter((name) =>
      name.startsWith("himawari-sqlite-templates-"),
    );
    if (!root) throw new Error("no template directory");
    return (await readdir(path.join(directory, root))).map((name) => path.join(root, name));
  };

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
  });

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

  it("leaves one finished template when several test workers start together", async () => {
    const workers = [await freshWorker(), await freshWorker(), await freshWorker()];
    await Promise.all(
      workers.map(({ copyMigratedDatabase }, index) =>
        copyMigratedDatabase(path.join(directory, `${index}.sqlite`)),
      ),
    );
    expect(await templates()).toHaveLength(1);
  });

  it("refuses a template that lost a migration instead of testing on it", async () => {
    const before = await freshWorker();
    (await before.openMigratedDatabase(path.join(directory, "before.sqlite"))).close();
    const [template] = await templates();
    const damaged = openQualifiedDatabase(path.join(directory, template as string));
    damaged
      .prepare(
        "DELETE FROM schema_migration_ledger WHERE sequence = (SELECT max(sequence) FROM schema_migration_ledger)",
      )
      .run();
    damaged.pragma("wal_checkpoint(TRUNCATE)");
    damaged.close();
    const after = await freshWorker();
    await expect(
      after.openMigratedDatabase(path.join(directory, "after.sqlite")),
    ).rejects.toMatchObject({ code: "SQLITE_MIGRATION_SNAPSHOT_REQUIRED" });
  });
});
