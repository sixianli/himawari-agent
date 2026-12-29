import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { schemaCatalog } from "../src/schema-catalog.ts";
import { openMigratedDatabase } from "./support/migrated-database.ts";

const AT = "2026-12-28T07:00:00.000Z";
const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
});

async function seeded() {
  const directory = await mkdtemp(path.join(tmpdir(), "himawari-word-receipts-"));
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
      VALUES ('said', 'o', 'a', 'main', 0, 1, 'owner', 'p', 'private', '${AT}', NULL);
    INSERT INTO owner_word_receipts (message_id, owner_id, agent_id, job_run_id, meant, said_at,
        decided_at)
      VALUES ('said', 'o', 'a', 'job', 'this_job', '${AT}', '${AT}');
  `);
  const left = () => database.prepare("SELECT count(*) FROM owner_word_receipts").pluck().get();
  return { database, left };
}

describe("[ADR-0418] the table behind each sentence's receipt", () => {
  it("is listed as ids and times only, gone with the message or the job", () => {
    const entry = schemaCatalog.find(({ table }) => table === "owner_word_receipts");
    expect([entry?.productPort, entry?.encryption]).toEqual([
      "ThreadRepositoryPort",
      "metadata_only",
    ]);
    expect(entry?.deletion).toContain("cascade");
  });

  it("keeps one receipt for a sentence, and drops it with the sentence or the job", async () => {
    for (const gone of [
      "DELETE FROM thread_messages WHERE id = 'said'",
      "DELETE FROM runs WHERE id = 'job'",
    ]) {
      const { database, left } = await seeded();
      try {
        expect(left()).toBe(1);
        expect(() =>
          database.exec(`INSERT INTO owner_word_receipts (message_id, owner_id, agent_id,
            job_run_id, meant, said_at, decided_at)
            VALUES ('said', 'o', 'a', 'job', 'something_else', '${AT}', '${AT}')`),
        ).toThrow();
        database.exec(gone);
        expect(left()).toBe(0);
      } finally {
        database.close();
      }
    }
  });
});
