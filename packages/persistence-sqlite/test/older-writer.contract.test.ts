import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { DeploymentAuthorityState } from "@himawari-agent/domain";
import { afterEach, describe, expect, it } from "vitest";

import {
  applyMigrations,
  assertWritableSchema,
  createVerifiedMigrationSnapshot,
  LEGACY_MIGRATION_COUNT,
  loadBundledMigrations,
  type MigrationDefinition,
  openQualifiedDatabase,
  SQLITE_MIGRATION_ERROR_CODES,
  type SqliteDatabase,
  SqliteMigrationError,
  SqliteProductStateRepository,
} from "../src/index.ts";

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
});

async function temporaryDirectory() {
  const directory = await mkdtemp(path.join(tmpdir(), "himawari-older-writer-"));
  directories.push(directory);
  return directory;
}

function following(
  migrations: readonly MigrationDefinition[],
  statements: readonly string[],
): readonly MigrationDefinition[] {
  return [
    ...migrations,
    ...statements.map((sql, index) => ({
      id: String(99990101000000 + index),
      sequence: migrations.length + index + 1,
      name: `later_change_${index}`,
      changeSet: `later-change-${index}`,
      phase: "expand" as const,
      sql,
      digest: createHash("sha256").update(sql).digest("hex"),
    })),
  ];
}

const uniqueKeys = `CREATE UNIQUE INDEX sample_body_again ON sample (body);
CREATE UNIQUE INDEX sample_note_again ON sample (note) WHERE kind = 'a';`;

const baseTable = `CREATE TABLE sample (
  id TEXT PRIMARY KEY, body TEXT NOT NULL, note TEXT, kind TEXT NOT NULL DEFAULT 'a'
) STRICT;
CREATE UNIQUE INDEX sample_body ON sample (body);
CREATE UNIQUE INDEX sample_note ON sample (note) WHERE kind = 'a';
CREATE TABLE paired (id TEXT PRIMARY KEY, note TEXT) STRICT;`;

async function upgraded(statements: readonly string[]) {
  const directory = await temporaryDirectory();
  const database = openQualifiedDatabase(path.join(directory, "product.sqlite"));
  const older = following((await loadBundledMigrations()).slice(0, LEGACY_MIGRATION_COUNT), [
    baseTable,
  ]);
  applyMigrations(database, older);
  const snapshot = await createVerifiedMigrationSnapshot(
    database,
    path.join(directory, "snapshot.sqlite"),
  );
  const newer = following((await loadBundledMigrations()).slice(0, LEGACY_MIGRATION_COUNT), [
    baseTable,
    ...statements,
  ]);
  applyMigrations(database, newer, { snapshot });
  return { database, older, newer };
}

function minimumWriter(database: SqliteDatabase): number {
  return Number(
    database
      .prepare("SELECT value FROM schema_metadata WHERE key = 'minimum_writer_sequence'")
      .pluck()
      .get(),
  );
}

function codeOf(action: () => unknown): string | null {
  try {
    action();
    return null;
  } catch (error) {
    if (error instanceof SqliteMigrationError) return error.code;
    throw error;
  }
}

describe("[I-261129-45rf] an older release on a newer database", () => {
  it.each([
    ["a new table", "CREATE TABLE extra (id TEXT PRIMARY KEY) STRICT;"],
    ["a new optional column", "ALTER TABLE sample ADD COLUMN added TEXT;"],
    [
      "a new required column with a default",
      "ALTER TABLE sample ADD COLUMN added TEXT NOT NULL DEFAULT 'x';",
    ],
    ["a new index", "CREATE INDEX sample_by_kind ON sample (kind);"],
    [
      "a rebuild that keeps every column",
      `CREATE TABLE sample_next (id TEXT PRIMARY KEY, body TEXT, note TEXT, kind TEXT NOT NULL DEFAULT 'b') STRICT;
       INSERT INTO sample_next SELECT id, body, note, kind FROM sample;
       DROP TABLE sample; ALTER TABLE sample_next RENAME TO sample; ${uniqueKeys}`,
    ],
  ])("keeps working after %s", async (_label, sql) => {
    const { database, older, newer } = await upgraded([sql]);
    try {
      expect(minimumWriter(database)).toBe(older.length);
      expect(applyMigrations(database, older)).toEqual({
        appliedSequences: [],
        currentSequence: newer.length,
      });
      expect(() => assertWritableSchema(database, older.length, older)).not.toThrow();
      expect(() => assertWritableSchema(database, newer.length, newer)).not.toThrow();
    } finally {
      database.close();
    }
  });

  it.each([
    ["a dropped unique key", "DROP INDEX sample_body;"],
    [
      "a unique key that covers other rows",
      "DROP INDEX sample_note; CREATE UNIQUE INDEX sample_note ON sample (note) WHERE kind = 'b';",
    ],
    [
      "a unique key over more columns",
      "DROP INDEX sample_body; CREATE UNIQUE INDEX sample_body ON sample (body, kind);",
    ],
    ["a dropped table", "DROP TABLE sample;"],
    ["a dropped column", "ALTER TABLE paired DROP COLUMN note;"],
    ["a renamed column", "ALTER TABLE paired RENAME COLUMN note TO remark;"],
    [
      "a new required column without a default",
      `CREATE TABLE sample_next (id TEXT PRIMARY KEY, body TEXT NOT NULL, note TEXT, kind TEXT NOT NULL DEFAULT 'a', added TEXT NOT NULL) STRICT;
       DROP TABLE sample; ALTER TABLE sample_next RENAME TO sample; ${uniqueKeys}`,
    ],
    [
      "an optional column that becomes required",
      `CREATE TABLE sample_next (id TEXT PRIMARY KEY, body TEXT NOT NULL, note TEXT NOT NULL DEFAULT '', kind TEXT NOT NULL DEFAULT 'a') STRICT;
       DROP TABLE sample; ALTER TABLE sample_next RENAME TO sample; ${uniqueKeys}`,
    ],
    [
      "a default that goes away",
      `CREATE TABLE sample_next (id TEXT PRIMARY KEY, body TEXT NOT NULL, note TEXT, kind TEXT NOT NULL) STRICT;
       DROP TABLE sample; ALTER TABLE sample_next RENAME TO sample; ${uniqueKeys}`,
    ],
    [
      "a column with another type",
      `CREATE TABLE sample_next (id TEXT PRIMARY KEY, body TEXT NOT NULL, note INTEGER, kind TEXT NOT NULL DEFAULT 'a') STRICT;
       DROP TABLE sample; ALTER TABLE sample_next RENAME TO sample; ${uniqueKeys}`,
    ],
  ])("is refused after %s", async (_label, sql) => {
    const { database, older, newer } = await upgraded([sql]);
    try {
      expect(minimumWriter(database)).toBe(newer.length);
      expect(codeOf(() => applyMigrations(database, older))).toBe(
        SQLITE_MIGRATION_ERROR_CODES.UNKNOWN_APPLIED_MIGRATION,
      );
      expect(codeOf(() => assertWritableSchema(database, older.length, older))).toBe(
        SQLITE_MIGRATION_ERROR_CODES.WRITER_TOO_OLD,
      );
    } finally {
      database.close();
    }
  });

  it("stays refused when a compatible change follows an incompatible one", async () => {
    const { database, older } = await upgraded([
      "ALTER TABLE paired DROP COLUMN note;",
      "CREATE TABLE extra (id TEXT PRIMARY KEY) STRICT;",
    ]);
    try {
      expect(minimumWriter(database)).toBe(older.length + 1);
      expect(codeOf(() => applyMigrations(database, older))).toBe(
        SQLITE_MIGRATION_ERROR_CODES.UNKNOWN_APPLIED_MIGRATION,
      );
    } finally {
      database.close();
    }
  });

  it("refuses a release that has its own migration waiting next to one it does not know", async () => {
    const { database, older } = await upgraded([
      "CREATE TABLE extra (id TEXT PRIMARY KEY) STRICT;",
    ]);
    try {
      const diverged = following((await loadBundledMigrations()).slice(0, LEGACY_MIGRATION_COUNT), [
        baseTable,
        "CREATE TABLE elsewhere (id TEXT PRIMARY KEY) STRICT;",
      ]);
      expect(codeOf(() => applyMigrations(database, diverged))).not.toBeNull();
      expect(codeOf(() => assertWritableSchema(database, older.length, diverged))).toBe(
        SQLITE_MIGRATION_ERROR_CODES.SCHEMA_NOT_CURRENT,
      );
    } finally {
      database.close();
    }
  });

  it("opens the whole repository for reading and writing on the newer database", async () => {
    const stateRoot = await temporaryDirectory();
    await mkdir(path.join(stateRoot, "data"), { recursive: true });
    const databasePath = path.join(stateRoot, "data", "product.sqlite");
    const known = await loadBundledMigrations();
    const database = openQualifiedDatabase(databasePath);
    try {
      applyMigrations(database, known);
      const snapshot = await createVerifiedMigrationSnapshot(
        database,
        path.join(stateRoot, "snapshot.sqlite"),
      );
      applyMigrations(
        database,
        following(known, ["ALTER TABLE threads ADD COLUMN from_a_later_release TEXT;"]),
        { snapshot },
      );
      database
        .prepare("INSERT INTO owners (id, revision) VALUES (?, 0)")
        .run("owner:older-release");
      database
        .prepare("INSERT INTO agents (id, owner_id, revision) VALUES (?, ?, 0)")
        .run("agent:older-release", "owner:older-release");
    } finally {
      database.close();
    }
    const repository = await SqliteProductStateRepository.open({ stateRoot, databasePath });
    try {
      const deployment = {
        id: "deployment:older-release",
        ownerId: "owner:older-release",
        agentId: "agent:older-release",
        revision: 0,
        status: "inactive_ready",
        authorityEpoch: 1,
        fencingToken: 0,
        transferId: null,
      } as never as DeploymentAuthorityState;
      const deployments = repository.deploymentAuthorityPort();
      await deployments.save(deployment, 0);
      expect(await deployments.read(deployment.id)).toEqual(deployment);
    } finally {
      await repository.close();
    }
  });
});
