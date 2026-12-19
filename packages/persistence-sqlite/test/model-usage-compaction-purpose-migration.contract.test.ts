import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  applyMigrations,
  createVerifiedMigrationSnapshot,
  loadBundledMigrations,
  openQualifiedDatabase,
  type SqliteDatabase,
} from "../src/index.ts";

const directories: string[] = [];
const T0 = "2026-12-18T00:00:00.000Z";
const OWNER = "owner-compaction-purpose";
const AGENT = "agent-compaction-purpose";
const MIGRATION = "20261219030709";

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
});

function usageRow(database: SqliteDatabase, invocation: string, purpose: string) {
  database
    .prepare(
      `INSERT INTO model_usage_observations (owner_id, agent_id, run_id, invocation_id, purpose,
        source, provider, model, input_tokens, output_tokens, cache_read_tokens,
        cache_write_tokens, cache_reported, occurred_at, cache_write_5m_tokens, cache_write_1h_tokens)
       VALUES (?, ?, 'run-1', ?, ?, 'agent-stream', 'magpie', 'claude', 100, 5, 40, 30, 1, ?, 10, 20)`,
    )
    .run(OWNER, AGENT, invocation, purpose, T0);
}

async function beforeCompactionPurpose() {
  const directory = await mkdtemp(path.join(tmpdir(), "himawari-compaction-purpose-"));
  directories.push(directory);
  const database = openQualifiedDatabase(path.join(directory, "product.sqlite"));
  const migrations = await loadBundledMigrations();
  const index = migrations.findIndex(({ id }) => id === MIGRATION);
  expect(index).toBeGreaterThan(0);
  applyMigrations(database, migrations.slice(0, index));
  database.prepare("INSERT INTO owners (id, revision) VALUES (?, 0)").run(OWNER);
  database
    .prepare("INSERT INTO agents (id, owner_id, revision) VALUES (?, ?, 0)")
    .run(AGENT, OWNER);
  usageRow(database, "call-1", "chat");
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

describe("model usage compaction purpose migration", () => {
  it("[ADR-0339-D6] records summary requests as compaction and keeps every usage column and child row", async () => {
    const { database, migrations, index, snapshot } = await beforeCompactionPurpose();
    expect(() => usageRow(database, "call-2", "compaction")).toThrow(/CHECK/);
    expect(migrations[index]?.rebuilds).toEqual(["model_usage_observations"]);
    applyMigrations(database, migrations, { snapshot });
    usageRow(database, "call-2", "compaction");
    expect(
      database
        .prepare(
          `SELECT invocation_id AS id, purpose, cache_write_tokens AS written,
                  cache_write_5m_tokens AS short, cache_write_1h_tokens AS long
             FROM model_usage_observations ORDER BY invocation_id`,
        )
        .all(),
    ).toEqual([
      { id: "call-1", purpose: "chat", written: 30, short: 10, long: 20 },
      { id: "call-2", purpose: "compaction", written: 30, short: 10, long: 20 },
    ]);
    const count = (table: string) =>
      (database.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;
    expect({ shapes: count("model_request_shapes"), parts: count("model_request_parts") }).toEqual({
      shapes: 1,
      parts: 1,
    });
    expect(() => usageRow(database, "call-3", "not-a-purpose")).toThrow(/CHECK/);
    database.close();
  });
});
