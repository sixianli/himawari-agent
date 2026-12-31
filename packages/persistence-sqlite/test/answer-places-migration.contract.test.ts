import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { schemaCatalog } from "../src/schema-catalog.ts";
import { openMigratedDatabase } from "./support/migrated-database.ts";

const AT = "2026-12-30T00:00:00.000Z";
const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
});

async function seeded() {
  const directory = await mkdtemp(path.join(tmpdir(), "himawari-answer-places-"));
  directories.push(directory);
  const database = await openMigratedDatabase(path.join(directory, "product.sqlite"));
  database.exec(`
    INSERT INTO owners (id, revision) VALUES ('o', 0);
    INSERT INTO agents (id, owner_id, revision) VALUES ('a', 'o', 0);
    INSERT INTO threads (id, owner_id, agent_id, revision, status, created_at, updated_at)
      VALUES ('main', 'o', 'a', 0, 'open', '${AT}', '${AT}');
    INSERT INTO payloads (ref, owner_id, agent_id, classification, storage_kind, ciphertext,
        content_digest, encryption_algorithm, key_ref, lifecycle_state, created_at, content_type)
      VALUES ('p', 'o', 'a', 'private', 'sqlite_blob', X'00', 'sha256:p', 'fixture',
        'fixture-key', 'active', '${AT}', 'text/plain');
    INSERT INTO triggers (id, owner_id, agent_id, thread_id, idempotency_key, source_type,
        source_id, payload_ref, source_proof_ref, occurred_at)
      VALUES ('t', 'o', 'a', 'main', 'k', 'user_message', 'asked', 'p', 'proof', '${AT}');
    INSERT INTO runs (id, owner_id, agent_id, thread_id, session_id, trigger_id, revision,
        status, created_at, updated_at)
      VALUES ('job', 'o', 'a', 'main', 'session', 't', 0, 'running', '${AT}', '${AT}');
    INSERT INTO thread_messages (id, owner_id, agent_id, thread_id, revision, sequence, role,
        content_ref, classification, committed_at, run_id)
      VALUES ('answer', 'o', 'a', 'main', 0, 1, 'agent', 'p', 'private', '${AT}', 'job');
    INSERT INTO answers_under_way (run_id, owner_id, agent_id, below, started_at)
      VALUES ('job', 'o', 'a', 0, '${AT}');
    INSERT INTO answer_places (message_id, owner_id, agent_id, below, started_at)
      VALUES ('answer', 'o', 'a', 1, '${AT}');
  `);
  const left = (table: string) => database.prepare(`SELECT count(*) FROM ${table}`).pluck().get();
  return { database, left };
}

describe("[ADR-0430] the tables that remember where an answer stands", () => {
  it("are listed as ids, a time and a yes or no only, gone with the round or the message", () => {
    for (const name of ["answers_under_way", "answer_places"]) {
      const entry = schemaCatalog.find(({ table }) => table === name);
      expect([entry?.productPort, entry?.encryption]).toEqual([
        "ThreadRepositoryPort",
        "metadata_only",
      ]);
      expect(entry?.deletion).toContain("cascade");
    }
  });

  it("drop the place with the answer and what is under way with the round, and take one place each", async () => {
    const { database, left } = await seeded();
    try {
      expect(() =>
        database.exec(`INSERT INTO answer_places (message_id, owner_id, agent_id, below, started_at)
          VALUES ('answer', 'o', 'a', 0, '${AT}')`),
      ).toThrow();
      expect([left("answer_places"), left("answers_under_way")]).toEqual([1, 1]);
      database.exec("DELETE FROM thread_messages WHERE id = 'answer'");
      expect([left("answer_places"), left("answers_under_way")]).toEqual([0, 1]);
      database.exec("DELETE FROM runs WHERE id = 'job'");
      expect(left("answers_under_way")).toBe(0);
    } finally {
      database.close();
    }
  });
});
