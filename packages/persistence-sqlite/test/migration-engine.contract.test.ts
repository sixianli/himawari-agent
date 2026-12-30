import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  applyMigrations,
  assertWritableSchema,
  createVerifiedMigrationSnapshot,
  LATEST_MIGRATION_SEQUENCE,
  loadBundledMigrations,
  MIGRATION_PHASES,
  openQualifiedDatabase,
  readMigrationLedger,
  readSqliteRuntimeStatus,
  SQLITE_MIGRATION_ERROR_CODES,
  SqliteMigrationError,
  schemaCatalog,
} from "../src/index.ts";
import { databaseBuiltOnce, migratedDatabaseBuiltOnce } from "./support/database-built-once.ts";
import { openMigratedDatabase } from "./support/migrated-database.ts";

const temporaryDirectories: string[] = [];
const CURRENT_SCHEMA_SEQUENCE = LATEST_MIGRATION_SEQUENCE;

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true })),
  );
});

async function temporaryDatabase() {
  const directory = await mkdtemp(path.join(tmpdir(), "himawari-sqlite-migration-"));
  temporaryDirectories.push(directory);
  return {
    directory,
    databasePath: path.join(directory, "product.sqlite"),
    snapshotPath: path.join(directory, "pre-migration.sqlite"),
  };
}

function expectMigrationCode(action: () => unknown, code: string) {
  try {
    action();
    throw new Error("Expected a SqliteMigrationError");
  } catch (error) {
    expect(error).toBeInstanceOf(SqliteMigrationError);
    expect((error as SqliteMigrationError).code).toBe(code);
  }
}

const openCurrent = migratedDatabaseBuiltOnce("current-schema", () => loadBundledMigrations());

describe("immutable SQLite migration engine", () => {
  it("reads the bundled migrations once and hands every caller the same frozen list", async () => {
    const first = await loadBundledMigrations();
    expect(await loadBundledMigrations()).toBe(first);
    expect(Object.isFrozen(first)).toBe(true);
    expect(first.every((migration) => Object.isFrozen(migration))).toBe(true);
  });

  it("creates the complete normalized schema with qualified pragmas and catalog coverage", async () => {
    const { databasePath } = await temporaryDatabase();
    const database = openQualifiedDatabase(databasePath);
    const migrations = await loadBundledMigrations();

    expect(applyMigrations(database, migrations)).toEqual({
      appliedSequences: Array.from({ length: CURRENT_SCHEMA_SEQUENCE }, (_, index) => index + 1),
      currentSequence: CURRENT_SCHEMA_SEQUENCE,
    });
    expect(readSqliteRuntimeStatus(database)).toMatchObject({
      foreignKeys: true,
      journalMode: "wal",
      synchronous: "full",
      quickCheck: "ok",
    });
    expect(readMigrationLedger(database)).toHaveLength(CURRENT_SCHEMA_SEQUENCE);

    const tables = database
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
      .all()
      .map((row) => (row as { name: string }).name)
      .sort();
    expect(tables).toEqual(schemaCatalog.map(({ table }) => table).sort());
    expect(database.pragma("foreign_key_check")).toEqual([]);
    expect(() =>
      database
        .prepare("INSERT INTO agents (id, owner_id, revision) VALUES (?, ?, 0)")
        .run("agent-orphan", "owner-missing"),
    ).toThrow();

    database.close();
  }, 30_000);

  it("requires and verifies a same-host snapshot before upgrading an existing schema", async () => {
    const { databasePath, snapshotPath } = await temporaryDatabase();
    const database = openQualifiedDatabase(databasePath);
    const migrations = await loadBundledMigrations();
    applyMigrations(database, migrations.slice(0, 1));
    database.prepare("INSERT INTO owners (id, revision) VALUES (?, 0)").run("owner-01");

    expectMigrationCode(
      () => applyMigrations(database, migrations),
      SQLITE_MIGRATION_ERROR_CODES.SNAPSHOT_REQUIRED,
    );
    const snapshot = await createVerifiedMigrationSnapshot(database, snapshotPath);
    expect(applyMigrations(database, migrations, { snapshot })).toEqual({
      appliedSequences: Array.from(
        { length: CURRENT_SCHEMA_SEQUENCE - 1 },
        (_, index) => index + 2,
      ),
      currentSequence: CURRENT_SCHEMA_SEQUENCE,
    });
    expect(database.prepare("SELECT id FROM owners").pluck().all()).toEqual(["owner-01"]);
    expect(database.prepare("SELECT COUNT(*) FROM storage_health_samples").pluck().get()).toBe(0);

    database.close();
  }, 30_000);

  it("[I-261211-ba0u] digests the pre-migration snapshot a piece at a time, so a database over 2 GiB can still be migrated", async () => {
    const { databasePath, snapshotPath } = await temporaryDatabase();
    const database = openQualifiedDatabase(databasePath);
    try {
      const migrations = await loadBundledMigrations();
      applyMigrations(database, migrations.slice(0, 1));
      database.exec("CREATE TABLE size_filler (id INTEGER PRIMARY KEY, body BLOB NOT NULL)");
      const insert = database.prepare("INSERT INTO size_filler (body) VALUES (zeroblob(1048576))");
      database.transaction(() => {
        for (let index = 0; index < 96; index += 1) insert.run();
      })();
      const beforeSnapshot = process.memoryUsage().arrayBuffers;
      const snapshot = await createVerifiedMigrationSnapshot(database, snapshotPath);
      expect(process.memoryUsage().arrayBuffers - beforeSnapshot).toBeLessThan(48 * 1024 * 1024);
      expect(applyMigrations(database, migrations.slice(0, 2), { snapshot }).currentSequence).toBe(
        2,
      );
    } finally {
      database.close();
    }
  }, 60_000);

  it("upgrades the previous schema by appending only the execution resource migration", async () => {
    const { databasePath, snapshotPath } = await temporaryDatabase();
    const database = openQualifiedDatabase(databasePath);
    try {
      const migrations = await loadBundledMigrations();
      applyMigrations(database, migrations.slice(0, 27));
      database.prepare("INSERT INTO owners (id, revision) VALUES ('preserved-owner', 7)").run();
      const before = readMigrationLedger(database);
      const snapshot = await createVerifiedMigrationSnapshot(database, snapshotPath);
      expect(applyMigrations(database, migrations.slice(0, 28), { snapshot })).toEqual({
        appliedSequences: [28],
        currentSequence: 28,
      });
      expect(readMigrationLedger(database).slice(0, 27)).toEqual(before);
      expect(
        database.prepare("SELECT revision FROM owners WHERE id = 'preserved-owner'").pluck().get(),
      ).toBe(7);
      expect(database.prepare("SELECT count(*) FROM sandbox_jobs").pluck().get()).toBe(0);
      expect(database.pragma("foreign_key_check")).toEqual([]);
    } finally {
      database.close();
    }
  });

  it("appends preparation state without rewriting existing migration history", async () => {
    const { databasePath, snapshotPath } = await temporaryDatabase();
    const database = openQualifiedDatabase(databasePath);
    try {
      const migrations = await loadBundledMigrations();
      applyMigrations(database, migrations.slice(0, 28));
      const before = readMigrationLedger(database);
      const snapshot = await createVerifiedMigrationSnapshot(database, snapshotPath);
      expect(applyMigrations(database, migrations.slice(0, 29), { snapshot })).toEqual({
        appliedSequences: [29],
        currentSequence: 29,
      });
      expect(readMigrationLedger(database).slice(0, 28)).toEqual(before);
      expect(database.pragma("foreign_key_check")).toEqual([]);
      expect(
        database
          .prepare(
            "SELECT dflt_value FROM pragma_table_info('sandbox_execution_records') WHERE name='preparation_state'",
          )
          .pluck()
          .get(),
      ).toBe("'legacy_bound'");
    } finally {
      database.close();
    }
  });

  it("is idempotent after the schema is current", async () => {
    const { database, built: migrations } = await openCurrent();

    expect(applyMigrations(database, migrations)).toEqual({
      appliedSequences: [],
      currentSequence: CURRENT_SCHEMA_SEQUENCE,
    });

    database.close();
  });

  it("rejects definition gaps and modified historical SQL", async () => {
    const { database, built: migrations } = await openCurrent();
    const secondMigration = migrations[1];
    if (!secondMigration) throw new Error("Expected a second bundled migration");

    expectMigrationCode(
      () => applyMigrations(database, [secondMigration]),
      SQLITE_MIGRATION_ERROR_CODES.DEFINITION_GAP,
    );
    const modified = migrations.map((migration, index) =>
      index === 0 ? { ...migration, sql: `${migration.sql}\n-- modified` } : migration,
    );
    expectMigrationCode(
      () => applyMigrations(database, modified),
      SQLITE_MIGRATION_ERROR_CODES.DIGEST_MISMATCH,
    );
    expect(MIGRATION_PHASES).toEqual(["expand", "backfill", "verify", "contract"]);
    const invalidPhaseOrder = migrations.map((migration, index) => ({
      ...migration,
      changeSet: "same-change-set",
      phase: index === 0 ? ("backfill" as const) : ("expand" as const),
    }));
    expectMigrationCode(
      () => applyMigrations(database, invalidPhaseOrder),
      SQLITE_MIGRATION_ERROR_CODES.DEFINITION_INVALID,
    );

    database.close();
  });

  it("rejects corrupted ledger rows, unknown newer schema and an old writer", async () => {
    const { database, built: migrations } = await openCurrent();
    const firstMigration = migrations[0];
    if (!firstMigration) throw new Error("Expected a first bundled migration");

    database
      .prepare("UPDATE schema_migration_ledger SET digest = ? WHERE sequence = 1")
      .run("sha256-corrupted");
    expectMigrationCode(
      () => applyMigrations(database, migrations),
      SQLITE_MIGRATION_ERROR_CODES.DIGEST_MISMATCH,
    );
    database
      .prepare("UPDATE schema_migration_ledger SET digest = ? WHERE sequence = 1")
      .run(firstMigration.digest);
    expectMigrationCode(
      () => assertWritableSchema(database, 1),
      SQLITE_MIGRATION_ERROR_CODES.WRITER_TOO_OLD,
    );
    database
      .prepare(
        "INSERT INTO schema_migration_ledger (sequence, name, phase, digest, applied_at) VALUES (?, 'future', 'expand', 'sha256-future', ?)",
      )
      .run(CURRENT_SCHEMA_SEQUENCE + 1, "2026-08-26T00:00:00.000Z");
    database
      .prepare("UPDATE schema_metadata SET value = ? WHERE key = 'minimum_writer_sequence'")
      .run(String(CURRENT_SCHEMA_SEQUENCE + 1));
    expectMigrationCode(
      () => applyMigrations(database, migrations),
      SQLITE_MIGRATION_ERROR_CODES.UNKNOWN_APPLIED_MIGRATION,
    );

    database.close();
  });

  it("[I-261224-2kai] leaves an existing database untouched when it is only opened, so a writer half way through its work is not refused", async () => {
    const { databasePath } = await temporaryDatabase();
    const writer = openQualifiedDatabase(databasePath);
    try {
      writer.exec(
        "CREATE TABLE counters (value INTEGER NOT NULL); INSERT INTO counters VALUES (1)",
      );
      const openAndClose = () => {
        const other = openQualifiedDatabase(databasePath);
        expect(other.pragma("auto_vacuum", { simple: true })).toBe(2);
        other.close();
      };
      const before = writer.pragma("data_version", { simple: true });
      openAndClose();
      expect(writer.pragma("data_version", { simple: true })).toBe(before);
      writer.transaction(() => {
        const value = writer.prepare("SELECT value FROM counters").pluck().get() as number;
        openAndClose();
        writer.prepare("UPDATE counters SET value = ?").run(value + 1);
      })();
      expect(writer.prepare("SELECT value FROM counters").pluck().get()).toBe(2);
    } finally {
      writer.close();
    }
  });

  it("bounds concurrent startup contention without leaving partial schema", async () => {
    const { databasePath } = await temporaryDatabase();
    const first = openQualifiedDatabase(databasePath);
    const second = openQualifiedDatabase(databasePath);
    const migrations = (await loadBundledMigrations()).slice(0, 2);

    first.exec("BEGIN IMMEDIATE");
    second.pragma("busy_timeout = 1");
    expect(() => applyMigrations(second, migrations)).toThrow();
    first.exec("ROLLBACK");

    expect(readMigrationLedger(first)).toEqual([]);
    expect(applyMigrations(second, migrations).currentSequence).toBe(2);
    expect(second.pragma("foreign_key_check")).toEqual([]);
    expect(readMigrationLedger(second)).toHaveLength(2);

    first.close();
    second.close();
  });
});

const openSchema39 = databaseBuiltOnce("schema-39", async ({ database }) => {
  applyMigrations(database, (await loadBundledMigrations()).slice(0, 39));
});
const openSchema39UpgradedToLatest = databaseBuiltOnce(
  "schema-39-upgraded-to-latest",
  async ({ database, directory }) => {
    const migrations = await loadBundledMigrations();
    applyMigrations(database, migrations.slice(0, 39));
    const snapshot = await createVerifiedMigrationSnapshot(
      database,
      path.join(directory, "before-latest.sqlite"),
    );
    applyMigrations(database, migrations, { snapshot });
  },
);

async function upgradeOneMigrationFrom(sequence: number) {
  const migrations = await loadBundledMigrations();
  const { database, directory } = await openSchema39();
  const upgradeTo = async (target: number) => {
    const snapshot = await createVerifiedMigrationSnapshot(
      database,
      path.join(directory, `before-${target}.sqlite`),
    );
    return applyMigrations(database, migrations.slice(0, target), { snapshot });
  };
  await upgradeTo(sequence);
  const history = readMigrationLedger(database);
  assertWritableSchema(database, sequence);
  const newer = sequence + 1;
  expect(await upgradeTo(newer)).toEqual({ appliedSequences: [newer], currentSequence: newer });
  expect(readMigrationLedger(database).slice(0, sequence)).toEqual(history);
  expect(
    database
      .prepare("SELECT value FROM schema_metadata WHERE key = 'current_sequence'")
      .pluck()
      .get(),
  ).toBe(String(newer));
  assertWritableSchema(database, newer);
  expect(database.pragma("foreign_key_check")).toEqual([]);
  const { database: latest } = await openSchema39UpgradedToLatest();
  try {
    expectMigrationCode(
      () => assertWritableSchema(latest, sequence),
      SQLITE_MIGRATION_ERROR_CODES.WRITER_TOO_OLD,
    );
    assertWritableSchema(latest, CURRENT_SCHEMA_SEQUENCE);
  } finally {
    latest.close();
  }
  return database;
}

describe("schemas 39 to 49 upgrade one migration at a time", () => {
  it("migrates schema 39 without fabricating reservation stops and refuses the older writer", async () => {
    const database = await upgradeOneMigrationFrom(39);
    try {
      expect(
        database
          .prepare(
            "SELECT dflt_value FROM pragma_table_info('sandbox_execution_records') WHERE name='reservation_stopped_at'",
          )
          .pluck()
          .get(),
      ).toBeNull();
    } finally {
      database.close();
    }
  });

  it("migrates schema 40 without fabricating release receipts and refuses its writer", async () => {
    const database = await upgradeOneMigrationFrom(40);
    try {
      expect(
        database.prepare("SELECT count(*) FROM sandbox_reservation_release_receipts").pluck().get(),
      ).toBe(0);
    } finally {
      database.close();
    }
  });

  it("preserves schema 43 history and bars writers that cannot read queue authority bindings", async () => {
    const database = await upgradeOneMigrationFrom(43);
    try {
      expect(
        database.prepare("SELECT count(*) FROM sandbox_queue_authority_bindings").pluck().get(),
      ).toBe(0);
    } finally {
      database.close();
    }
  });

  it.each([
    [44, "writers without queued Pi recovery"],
    [45, "writers without directory move claims"],
    [46, "writers that ignore copy authority and dependencies"],
    [47, "writers that cannot keep task environment leases"],
  ])("preserves schema %i history and fences %s", async (sequence) => {
    (await upgradeOneMigrationFrom(sequence)).close();
  });

  it("preserves schema 48 history and fences writers that cannot read thread title budget accounts", async () => {
    const database = await upgradeOneMigrationFrom(48);
    try {
      expect(
        database
          .prepare("SELECT 1 FROM pragma_table_info('model_budget_accounts') WHERE name = ?")
          .get("title_run_id"),
      ).toEqual({ 1: 1 });
    } finally {
      database.close();
    }
  });

  it("preserves schema 49 history and fences writers without administrator reservation receipts", async () => {
    const database = await upgradeOneMigrationFrom(49);
    try {
      expect(
        database.prepare("SELECT count(*) FROM sandbox_reservation_release_receipts").pluck().get(),
      ).toBe(0);
    } finally {
      database.close();
    }
  });
});

it("[ADR-0329] a new product database gives freed pages back to the disk without being rewritten", async () => {
  const { databasePath } = await temporaryDatabase();
  const database = await openMigratedDatabase(databasePath);
  try {
    const insert = database.prepare("INSERT INTO owners (id, revision) VALUES (?, 0)");
    database.transaction(() => {
      for (let index = 0; index < 300; index += 1)
        insert.run(`expired-${index}-${"x".repeat(3000)}`);
    })();
    const full = Number(database.pragma("page_count", { simple: true }));
    database.prepare("DELETE FROM owners WHERE id LIKE 'expired-%'").run();
    const free = Number(database.pragma("freelist_count", { simple: true }));
    expect(free).toBeGreaterThan(300);
    database.pragma("incremental_vacuum(65536)");
    expect(database.pragma("freelist_count", { simple: true })).toBe(0);
    expect(database.pragma("page_count", { simple: true })).toBeLessThanOrEqual(full - free);
  } finally {
    database.close();
  }
});
