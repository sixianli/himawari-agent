import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  applyMigrations,
  createVerifiedMigrationSnapshot,
  loadBundledMigrations,
  openQualifiedDatabase,
} from "../src/index.ts";
import { schemaCatalog } from "../src/schema-catalog.ts";

const AT = "2026-12-23T06:58:48.000Z";
const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
});

describe("[ADR-0395] the table of rounds that made way", () => {
  it("sets aside the rounds that no longer blocked anything before the upgrade, leaves every other round alone, and goes with its round", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "himawari-set-asides-"));
    directories.push(directory);
    const database = openQualifiedDatabase(path.join(directory, "product.sqlite"));
    try {
      const migrations = await loadBundledMigrations();
      const index = migrations.findIndex(({ name }) => name === "run_set_asides");
      expect(index).toBeGreaterThan(0);
      applyMigrations(database, migrations.slice(0, index));
      database.exec(`
        INSERT INTO owners (id, revision) VALUES ('o', 0);
        INSERT INTO agents (id, owner_id, revision) VALUES ('a', 'o', 0);
        INSERT INTO threads (id, owner_id, agent_id, revision, status, created_at, updated_at, message_watermark)
          VALUES ('main', 'o', 'a', 0, 'open', '${AT}', '${AT}', 7),
            ('other', 'o', 'a', 0, 'open', '${AT}', '${AT}', 2);
        INSERT INTO payloads (ref, owner_id, agent_id, classification, storage_kind, ciphertext,
            content_digest, encryption_algorithm, key_ref, lifecycle_state, created_at, content_type)
          VALUES ('p', 'o', 'a', 'private', 'sqlite_blob', X'00', 'sha256:p', 'fixture',
            'fixture-key', 'active', '${AT}', 'text/plain');
      `);
      for (const [turn, [id, thread, status]] of (
        [
          ["passed-while-waiting", "main", "awaiting_approval"],
          ["command-left", "main", "running"],
          ["working", "main", "running"],
          ["still-the-latest", "other", "awaiting_approval"],
        ] as const
      ).entries()) {
        database
          .prepare(
            `INSERT INTO triggers (id, owner_id, agent_id, thread_id, idempotency_key, source_type,
               source_id, payload_ref, source_proof_ref, occurred_at)
             VALUES (?, 'o', 'a', ?, ?, 'user_message', ?, 'p', 'proof', ?)`,
          )
          .run(`t-${id}`, thread, `key-${id}`, `said-${id}`, AT);
        database
          .prepare(
            `INSERT INTO runs (id, owner_id, agent_id, thread_id, session_id, trigger_id, revision,
               status, created_at, updated_at)
             VALUES (?, 'o', 'a', ?, 'session', ?, 0, ?, ?, ?)`,
          )
          .run(id, thread, `t-${id}`, status, AT, AT);
        database
          .prepare(
            `INSERT INTO turns (id, owner_id, agent_id, thread_id, session_id, run_id, turn_index)
             VALUES (?, 'o', 'a', ?, 'session', ?, ?)`,
          )
          .run(`turn-${id}`, thread, id, turn);
      }
      database
        .prepare(
          `INSERT INTO run_background_holds
             (owner_id, agent_id, run_id, task_ref, thread_id, started_at, deadline_at, parked_at)
           VALUES ('o', 'a', 'command-left', 'background-command:c1', 'main', ?, ?, ?)`,
        )
        .run(AT, AT, AT);
      const snapshot = await createVerifiedMigrationSnapshot(
        database,
        path.join(directory, "snapshot.sqlite"),
      );
      applyMigrations(database, migrations.slice(0, index + 1), { snapshot });
      const asides = () =>
        database
          .prepare("SELECT run_id, reason, after_sequence FROM run_set_asides ORDER BY run_id")
          .all();
      expect(asides()).toEqual([
        { run_id: "command-left", reason: "background_command", after_sequence: 7 },
        { run_id: "passed-while-waiting", reason: "waited_for_owner", after_sequence: 7 },
      ]);
      database.prepare("DELETE FROM runs WHERE id = 'command-left'").run();
      expect(asides()).toEqual([
        { run_id: "passed-while-waiting", reason: "waited_for_owner", after_sequence: 7 },
      ]);
    } finally {
      database.close();
    }
  }, 30_000);

  it("the catalog lists it as ids and times only, gone with its round or conversation", () => {
    expect(schemaCatalog.find(({ table }) => table === "run_set_asides")).toMatchObject({
      productPort: "ThreadRepositoryPort",
      encryption: "metadata_only",
      deletion: "cascade with Run or Thread deletion",
    });
  });
});
