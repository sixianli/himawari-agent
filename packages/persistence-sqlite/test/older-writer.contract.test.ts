import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createAgentId, createDeploymentId, createOwnerId } from "@himawari-agent/domain";
import { afterEach, describe, expect, it } from "vitest";

import {
  applyMigrations,
  assertWritableSchema,
  createVerifiedMigrationSnapshot,
  describeMigrationSet,
  LEGACY_MIGRATION_COUNT,
  loadBundledMigrations,
  type MigrationDefinition,
  openQualifiedDatabase,
  type RehearsedMigrations,
  readMigrationLedger,
  retiredNamesInUse,
  SQLITE_MIGRATION_ERROR_CODES,
  type SqliteDatabase,
  SqliteMigrationError,
  SqliteProductStateRepository,
} from "../src/index.ts";
import { databaseBuiltOnce } from "./support/database-built-once.ts";

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
});

async function temporaryDirectory() {
  const directory = await mkdtemp(path.join(tmpdir(), "himawari-older-writer-"));
  directories.push(directory);
  return directory;
}

type Change = string | { readonly sql: string; readonly retires?: readonly string[] };

function following(
  migrations: readonly MigrationDefinition[],
  changes: readonly Change[],
): readonly MigrationDefinition[] {
  return [
    ...migrations,
    ...changes.map((change, index) => {
      const { sql, retires } = typeof change === "string" ? { sql: change } : change;
      return {
        id: String(99990101000000 + index),
        sequence: migrations.length + index + 1,
        name: `later_change_${index}`,
        changeSet: `later-change-${index}`,
        phase: "expand" as const,
        sql,
        digest: createHash("sha256").update(sql).digest("hex"),
        ...(retires ? { retires } : {}),
      };
    }),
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

const openOlderDatabase = databaseBuiltOnce("older-writer", async ({ database }) => {
  const older = following((await loadBundledMigrations()).slice(0, LEGACY_MIGRATION_COUNT), [
    baseTable,
  ]);
  applyMigrations(database, older);
  return older;
});

async function waiting(statements: readonly Change[]) {
  const { directory, database, built: older } = await openOlderDatabase();
  const newer = following(older.slice(0, LEGACY_MIGRATION_COUNT), [baseTable, ...statements]);
  return { directory, database, older, newer };
}

async function upgraded(statements: readonly Change[]) {
  const { directory, database, older, newer } = await waiting(statements);
  const snapshot = await createVerifiedMigrationSnapshot(
    database,
    path.join(directory, "snapshot.sqlite"),
  );
  applyMigrations(database, newer, { snapshot });
  return { database, older, newer };
}

function rehearsalOf(
  older: readonly MigrationDefinition[],
  newer: readonly MigrationDefinition[],
): RehearsedMigrations {
  return {
    migrationIds: newer.slice(older.length).map(({ id }) => id),
    schemaFingerprint: describeMigrationSet(newer).fingerprint,
  };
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

  it.each([
    ["a table", "DROP TABLE paired;", ["paired"]],
    ["a column", "ALTER TABLE paired DROP COLUMN note;", ["paired.note"]],
    ["a unique key", "DROP INDEX sample_note;", ["sample(note)"]],
    [
      "a column that was part of a unique key",
      `CREATE TABLE sample_next (id TEXT PRIMARY KEY, note TEXT, kind TEXT NOT NULL DEFAULT 'a') STRICT;
       DROP TABLE sample; ALTER TABLE sample_next RENAME TO sample;
       CREATE UNIQUE INDEX sample_note ON sample (note) WHERE kind = 'a';`,
      ["sample.body"],
    ],
  ])("keeps working after %s it no longer uses is retired", async (_label, sql, retires) => {
    const { database, older, newer } = await upgraded([{ sql, retires }]);
    try {
      expect(minimumWriter(database)).toBe(older.length);
      expect(applyMigrations(database, older).currentSequence).toBe(newer.length);
    } finally {
      database.close();
    }
  });

  it("does not let one retired name excuse another loss", async () => {
    const { database, newer } = await upgraded([
      { sql: "DROP TABLE paired; DROP INDEX sample_body;", retires: ["paired"] },
    ]);
    try {
      expect(minimumWriter(database)).toBe(newer.length);
    } finally {
      database.close();
    }
  });

  it("tells the deploy which retired names the running release still uses", () => {
    const running = [
      {
        name: "apps/agent-service/dist/reader.js",
        text: "SELECT note FROM demo_records ORDER BY id",
      },
      {
        name: "apps/agent-service/dist/writer.js",
        text: "INSERT INTO demo_items (id, slot) VALUES (?, ?) ON CONFLICT (slot, id) DO NOTHING",
      },
    ];

    expect(
      retiredNamesInUse(
        ["demo_records", "demo_records.label", "demo_items(id,slot)", "demo_dropped"],
        running,
      ),
    ).toEqual([
      { retired: "demo_records", source: "apps/agent-service/dist/reader.js" },
      { retired: "demo_items(id,slot)", source: "apps/agent-service/dist/writer.js" },
    ]);
  });

  it("migrates without a snapshot when a copy of the database went through the same migrations", async () => {
    const { database, older, newer } = await waiting([
      "CREATE TABLE extra (id TEXT PRIMARY KEY) STRICT;",
      { sql: "DROP TABLE paired;", retires: ["paired"] },
    ]);
    try {
      expect(codeOf(() => applyMigrations(database, newer))).toBe(
        SQLITE_MIGRATION_ERROR_CODES.SNAPSHOT_REQUIRED,
      );
      const applied: unknown[] = [];
      const result = applyMigrations(database, newer, {
        rehearsed: rehearsalOf(older, newer),
        onApplied: (migration) => applied.push(migration),
      });
      expect(result.appliedSequences).toEqual([older.length + 1, older.length + 2]);
      expect(applied).toEqual([
        {
          id: "99990101000001",
          milliseconds: expect.any(Number),
          retires: [],
          olderReleaseBreaks: [],
        },
        {
          id: "99990101000002",
          milliseconds: expect.any(Number),
          retires: ["paired"],
          olderReleaseBreaks: [],
        },
      ]);
      expect(minimumWriter(database)).toBe(older.length);
    } finally {
      database.close();
    }
  });

  it("finishes the rest after a rehearsed run stopped half way", async () => {
    const { database, older, newer } = await waiting([
      "CREATE TABLE extra (id TEXT PRIMARY KEY) STRICT;",
      "CREATE TABLE extra_again (id TEXT PRIMARY KEY) STRICT;",
    ]);
    try {
      const half = newer.slice(0, older.length + 1);
      applyMigrations(database, half, { rehearsed: rehearsalOf(older, half) });
      expect(
        applyMigrations(database, newer, { rehearsed: rehearsalOf(older, newer) }).appliedSequences,
      ).toEqual([newer.length]);
    } finally {
      database.close();
    }
  });

  it("refuses a rehearsal of other migrations", async () => {
    const { database, older, newer } = await waiting([
      "CREATE TABLE extra (id TEXT PRIMARY KEY) STRICT;",
      "CREATE TABLE extra_again (id TEXT PRIMARY KEY) STRICT;",
    ]);
    try {
      const rehearsed = rehearsalOf(older, newer);
      for (const other of [
        { ...rehearsed, migrationIds: rehearsed.migrationIds.slice(1) },
        { ...rehearsed, schemaFingerprint: describeMigrationSet(older).fingerprint },
      ])
        expect(codeOf(() => applyMigrations(database, newer, { rehearsed: other }))).toBe(
          SQLITE_MIGRATION_ERROR_CODES.REHEARSAL_INVALID,
        );
      expect(readMigrationLedger(database)).toHaveLength(older.length);
    } finally {
      database.close();
    }
  });

  it("leaves the database as it was when a rehearsed migration would shut the older release out", async () => {
    const { database, older, newer } = await waiting(["DROP TABLE paired;"]);
    try {
      expect(
        codeOf(() => applyMigrations(database, newer, { rehearsed: rehearsalOf(older, newer) })),
      ).toBe(SQLITE_MIGRATION_ERROR_CODES.OLDER_RELEASE_SHUT_OUT);
      expect(readMigrationLedger(database)).toHaveLength(older.length);
      expect(database.prepare("SELECT count(*) FROM paired").pluck().get()).toBe(0);
      expect(applyMigrations(database, older).currentSequence).toBe(older.length);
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

  it("a release that takes over runs the waiting migrations only when a copy went through them", async () => {
    const stateRoot = await temporaryDirectory();
    await mkdir(path.join(stateRoot, "data"), { recursive: true });
    const databasePath = path.join(stateRoot, "data", "product.sqlite");
    const known = await loadBundledMigrations();
    const last = known.at(-1) as MigrationDefinition;
    const database = openQualifiedDatabase(databasePath);
    applyMigrations(database, known.slice(0, -1));
    database.close();

    let rehearsed: RehearsedMigrations | undefined;
    const migrated: string[] = [];
    const repository = await SqliteProductStateRepository.open({
      stateRoot,
      databasePath,
      standby: true,
      migrationRehearsal: async () => rehearsed,
      onMigrated: (applied) => migrated.push(...applied.map(({ id }) => id)),
    });
    try {
      await expect(repository.promote()).rejects.toMatchObject({
        code: SQLITE_MIGRATION_ERROR_CODES.SNAPSHOT_REQUIRED,
      });
      rehearsed = rehearsalOf(known.slice(0, -1), known);
      await repository.promote();
      expect(migrated).toEqual([last.id]);
      expect(await repository.readAuthorityRevision()).toBe(0);
    } finally {
      await repository.close();
    }
  }, 30_000);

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
      database
        .prepare(
          "INSERT INTO deployments (id, owner_id, agent_id, revision, status, authority_epoch, fencing_token) VALUES (?, ?, ?, 1, 'active', 1, 1)",
        )
        .run("deployment:older-release", "owner:older-release", "agent:older-release");
    } finally {
      database.close();
    }
    const repository = await SqliteProductStateRepository.open({ stateRoot, databasePath });
    try {
      const deploymentId = createDeploymentId("deployment:older-release");
      await repository.startService({
        ownerId: createOwnerId("owner:older-release"),
        agentId: createAgentId("agent:older-release"),
        deploymentId,
      });
      expect(await repository.deploymentAuthorityPort().read(deploymentId)).toMatchObject({
        revision: 2,
        status: "active",
      });
    } finally {
      await repository.close();
    }
  }, 30_000);
});
