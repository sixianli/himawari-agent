import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  applyMigrations,
  createVerifiedMigrationSnapshot,
  loadBundledMigrations,
  type MigrationDefinition,
  openQualifiedDatabase,
  readMigrationLedger,
  SQLITE_MIGRATION_ERROR_CODES,
  type SqliteDatabase,
  SqliteMigrationError,
} from "../src/index.ts";

const directories: string[] = [];
const T0 = "2026-12-15T00:00:00.000Z";
const OWNER = "owner-cache-tiers";
const AGENT = "agent-cache-tiers";
const DROPS_CHILDREN_FIRST =
  "DROP TABLE model_request_tool_loading;\nDROP TABLE model_request_parts;\nDROP TABLE model_request_shapes;\nDROP TABLE model_usage_observations;\n";

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
});

async function beforeCacheTiers() {
  const directory = await mkdtemp(path.join(tmpdir(), "himawari-cache-tiers-"));
  directories.push(directory);
  const database = openQualifiedDatabase(path.join(directory, "product.sqlite"));
  const migrations = await loadBundledMigrations();
  const index = migrations.findIndex(({ id }) => id === "20261216150344");
  expect(index).toBeGreaterThan(0);
  applyMigrations(database, migrations.slice(0, index));
  database.prepare("INSERT INTO owners (id, revision) VALUES (?, 0)").run(OWNER);
  database
    .prepare("INSERT INTO agents (id, owner_id, revision) VALUES (?, ?, 0)")
    .run(AGENT, OWNER);
  database
    .prepare(
      `INSERT INTO model_usage_observations (owner_id, agent_id, run_id, invocation_id, purpose,
        source, provider, model, input_tokens, output_tokens, cache_read_tokens,
        cache_write_tokens, cache_reported, occurred_at)
       VALUES (?, ?, 'run-1', 'call-1', 'chat', 'agent-stream', 'magpie', 'claude', 100, 5, 40, 10, 1, ?)`,
    )
    .run(OWNER, AGENT, T0);
  database
    .prepare(
      `INSERT INTO model_request_shapes (owner_id, agent_id, run_id, invocation_id, thread_id,
        purpose, shape, occurred_at)
       VALUES (?, ?, 'run-1', 'call-1', 'thread-1', 'chat', '{}', ?)`,
    )
    .run(OWNER, AGENT, T0);
  database
    .prepare(
      `INSERT INTO model_request_parts (owner_id, agent_id, run_id, invocation_id, first_chunk_at, parts)
       VALUES (?, ?, 'run-1', 'call-1', ?, '[]')`,
    )
    .run(OWNER, AGENT, T0);
  const snapshot = await createVerifiedMigrationSnapshot(
    database,
    path.join(directory, "snapshot.sqlite"),
  );
  return { database, migrations, index, snapshot };
}

function kept(database: SqliteDatabase) {
  const count = (table: string) =>
    (database.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;
  return {
    usage: count("model_usage_observations"),
    shapes: count("model_request_shapes"),
    parts: count("model_request_parts"),
  };
}

describe("model usage cache tiers migration", () => {
  it("[I-261218-wmkg] keeps request shapes and parts when it rebuilds the usage table", async () => {
    const { database, migrations, index, snapshot } = await beforeCacheTiers();
    expect(migrations[index]?.rebuilds).toEqual(["model_usage_observations"]);
    applyMigrations(database, migrations, { snapshot });
    expect(kept(database)).toEqual({ usage: 1, shapes: 1, parts: 1 });
    database.close();
  });

  it("[I-261218-wmkg] refuses the same rebuild when it is not declared, instead of cascading the child rows away", async () => {
    const { database, migrations, index, snapshot } = await beforeCacheTiers();
    const undeclared = migrations.map((migration, position) => {
      if (position !== index) return migration;
      const { rebuilds: _dropped, ...rest } = migration;
      return rest as MigrationDefinition;
    });
    const before = readMigrationLedger(database).length;
    try {
      applyMigrations(database, undeclared, { snapshot });
      throw new Error("Expected a SqliteMigrationError");
    } catch (error) {
      expect(error).toBeInstanceOf(SqliteMigrationError);
      expect((error as SqliteMigrationError).code).toBe(
        SQLITE_MIGRATION_ERROR_CODES.DEFINITION_INVALID,
      );
      expect((error as SqliteMigrationError).details).toMatchObject({
        id: "20261216150344",
        table: "model_usage_observations",
      });
    }
    expect(readMigrationLedger(database)).toHaveLength(before);
    expect(kept(database)).toEqual({ usage: 1, shapes: 1, parts: 1 });
    database.close();
  });

  it("REVERSE [I-261218-wmkg] still lets a migration drop children before their parent without declaring a rebuild", async () => {
    const { database, migrations, snapshot } = await beforeCacheTiers();
    const dropsChildrenFirst: MigrationDefinition = {
      ...(migrations.at(-1) as MigrationDefinition),
      id: "29991231235959",
      sequence: migrations.length + 1,
      name: "drop_children_first",
      changeSet: "drop-children-first",
      sql: DROPS_CHILDREN_FIRST,
      digest: createHash("sha256").update(DROPS_CHILDREN_FIRST).digest("hex"),
    };
    const { rebuilds: _none, ...plain } = dropsChildrenFirst;
    applyMigrations(database, [...migrations, plain as MigrationDefinition], { snapshot });
    expect(
      database
        .prepare("SELECT name FROM sqlite_schema WHERE name = 'model_usage_observations'")
        .get(),
    ).toBeUndefined();
    database.close();
  });
});
