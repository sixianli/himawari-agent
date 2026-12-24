import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { applyMigrations, loadBundledMigrations, openQualifiedDatabase } from "../src/index.ts";
import { schemaCatalog } from "../src/schema-catalog.ts";

const AT = "2026-12-23T06:42:00.000Z";
const TABLES = ["run_starts", "run_retries", "run_carried_words"] as const;
const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
});

async function seeded() {
  const directory = await mkdtemp(path.join(tmpdir(), "himawari-round-tables-"));
  directories.push(directory);
  const database = openQualifiedDatabase(path.join(directory, "product.sqlite"));
  applyMigrations(database, await loadBundledMigrations());
  database.exec(`
    INSERT INTO owners (id, revision) VALUES ('o', 0);
    INSERT INTO agents (id, owner_id, revision) VALUES ('a', 'o', 0);
    INSERT INTO threads (id, owner_id, agent_id, revision, status, created_at, updated_at)
      VALUES ('main', 'o', 'a', 0, 'open', '${AT}', '${AT}');
    INSERT INTO payloads (ref, owner_id, agent_id, classification, storage_kind, ciphertext,
        content_digest, encryption_algorithm, key_ref, lifecycle_state, created_at, content_type)
      VALUES ('p', 'o', 'a', 'private', 'sqlite_blob', X'00', 'sha256:p', 'fixture',
        'fixture-key', 'active', '${AT}', 'text/plain');
  `);
  for (const id of ["old-job", "failed", "again", "question"]) {
    database
      .prepare(
        `INSERT INTO triggers (id, owner_id, agent_id, thread_id, idempotency_key, source_type,
           source_id, payload_ref, source_proof_ref, occurred_at)
         VALUES (?, 'o', 'a', 'main', ?, 'user_message', ?, 'p', 'proof', ?)`,
      )
      .run(`t-${id}`, `key-${id}`, `said-${id}`, AT);
    database
      .prepare(
        `INSERT INTO runs (id, owner_id, agent_id, thread_id, session_id, trigger_id, revision,
           status, created_at, updated_at)
         VALUES (?, 'o', 'a', 'main', 'session', ?, 0, 'completed', ?, ?)`,
      )
      .run(id, `t-${id}`, AT, AT);
  }
  for (const [sequence, id] of ["asked", "changed"].entries())
    database
      .prepare(
        `INSERT INTO thread_messages (id, owner_id, agent_id, thread_id, revision, sequence, role,
           content_ref, classification, committed_at, run_id)
         VALUES (?, 'o', 'a', 'main', 0, ?, 'owner', 'p', 'private', ?, NULL)`,
      )
      .run(id, sequence + 1, AT);
  database.exec(`
    INSERT INTO run_starts VALUES ('question', 'o', 'a', 'old-job', '${AT}');
    INSERT INTO run_retries VALUES ('again', 'o', 'a', 'failed', 'asked');
    INSERT INTO run_carried_words VALUES ('old-job', 'changed', 'o', 'a', 'question', 1, '${AT}');
  `);
  const left = () =>
    TABLES.map((table) => database.prepare(`SELECT count(*) FROM ${table}`).pluck().get());
  return { database, left };
}

describe("[ADR-0395] the tables behind each round's progress", () => {
  it("the catalog lists all three as ids and times only, gone with the round they are about", () => {
    expect(
      TABLES.map((name) => {
        const entry = schemaCatalog.find(({ table }) => table === name);
        return [name, entry?.productPort, entry?.encryption, entry?.deletion];
      }),
    ).toEqual([
      ["run_starts", "ThreadRepositoryPort", "metadata_only", "cascade with Run deletion"],
      [
        "run_retries",
        "ThreadRepositoryPort",
        "metadata_only",
        "cascade with either Run or the message",
      ],
      [
        "run_carried_words",
        "ThreadRepositoryPort",
        "metadata_only",
        "cascade with either Run or the message",
      ],
    ]);
  });

  it("deleting the round waited for keeps the start and forgets only what it waited for, and drops the words passed on to it", async () => {
    const { database, left } = await seeded();
    try {
      database.prepare("DELETE FROM runs WHERE id = 'old-job'").run();
      expect(
        database.prepare("SELECT waited_for_run_id, started_at FROM run_starts").all(),
      ).toEqual([{ waited_for_run_id: null, started_at: AT }]);
      expect(left()).toEqual([1, 1, 0]);
    } finally {
      database.close();
    }
  });

  it("deleting a message takes the retry and the passed-on words it belongs to along, and no other row", async () => {
    const { database, left } = await seeded();
    try {
      expect(left()).toEqual([1, 1, 1]);
      database.prepare("DELETE FROM thread_messages WHERE id = 'changed'").run();
      expect(left()).toEqual([1, 1, 0]);
      database.prepare("DELETE FROM thread_messages WHERE id = 'asked'").run();
      expect(left()).toEqual([1, 0, 0]);
    } finally {
      database.close();
    }
  });
});
