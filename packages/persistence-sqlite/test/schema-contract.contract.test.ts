import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { schemaCatalog } from "../src/index.ts";
import { openMigratedDatabase } from "./support/migrated-database.ts";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true })),
  );
});

describe("SQLite product schema contract", () => {
  it("documents product ownership, lifecycle, encryption, deletion and migration responsibility", () => {
    expect(schemaCatalog.length).toBeGreaterThanOrEqual(40);
    for (const entry of schemaCatalog) {
      expect(entry).toMatchObject({
        table: expect.any(String),
        productPort: expect.any(String),
        lifecycle: expect.any(String),
        encryption: expect.stringMatching(/^(none|metadata_only|payload_reference|ciphertext)$/),
        deletion: expect.any(String),
        migrationOwner: "@himawari-agent/persistence-sqlite",
      });
    }
    expect(new Set(schemaCatalog.map(({ table }) => table)).size).toBe(schemaCatalog.length);
  });

  it("no longer lists the browser push subscriptions that nothing reads or writes", () => {
    const tables = schemaCatalog.map(({ table }) => table);
    expect(tables).toContain("web_push_outbox");
    expect(tables).not.toContain("web_push_subscriptions");
  });

  it("[ADR-0319] catalogs the condition task table the migrations create, with its text kept in payloads", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "himawari-schema-condition-"));
    temporaryDirectories.push(directory);
    const database = await openMigratedDatabase(path.join(directory, "product.sqlite"));
    try {
      const created = database
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'condition_tasks'")
        .all();
      expect(created).toEqual([{ name: "condition_tasks" }]);
    } finally {
      database.close();
    }
    expect(schemaCatalog.find(({ table }) => table === "condition_tasks")).toMatchObject({
      productPort: "SubthreadStorePort",
      encryption: "payload_reference",
    });
  });

  it("[I-261212-hijf] describes the inbox's counted failures, its retry time and that a failed event keeps its summary", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "himawari-schema-inbox-"));
    temporaryDirectories.push(directory);
    const database = await openMigratedDatabase(path.join(directory, "product.sqlite"));
    try {
      const columns = database
        .prepare(
          "SELECT name FROM pragma_table_info('inbox_events') WHERE name IN ('failures', 'not_before') ORDER BY name",
        )
        .all();
      expect(columns).toEqual([{ name: "failures" }, { name: "not_before" }]);
    } finally {
      database.close();
    }
    const lifecycle = schemaCatalog.find(({ table }) => table === "inbox_events")?.lifecycle;
    expect(lifecycle).toContain("how many of those failures counted against the limit");
    expect(lifecycle).toContain("the earliest time it may be taken again");
    expect(lifecycle).toContain("a failed event keeps it");
  });

  it("[ADR-0341] catalogs the review and missed-record tables the migrations create, with their text kept in payloads", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "himawari-schema-review-"));
    temporaryDirectories.push(directory);
    const database = await openMigratedDatabase(path.join(directory, "product.sqlite"));
    try {
      const created = database
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('main_thread_reviews', 'missed_records') ORDER BY name",
        )
        .all();
      expect(created).toEqual([{ name: "main_thread_reviews" }, { name: "missed_records" }]);
    } finally {
      database.close();
    }
    expect(schemaCatalog.find(({ table }) => table === "main_thread_reviews")).toMatchObject({
      productPort: "MainThreadReviewStorePort",
      encryption: "payload_reference",
    });
    expect(schemaCatalog.find(({ table }) => table === "missed_records")).toMatchObject({
      productPort: "MissedRecordStorePort",
      encryption: "payload_reference",
    });
  });

  it("[ADR-0377] keeps the text of owed things in payloads and the ability list to names only", async () => {
    const encryption = Object.fromEntries(
      schemaCatalog
        .filter(({ productPort }) => productPort === "OwedStorePort")
        .map((entry) => [entry.table, entry.encryption]),
    );
    expect(encryption).toEqual({
      abilities: "metadata_only",
      owed_things: "metadata_only",
      owed_changes: "payload_reference",
      owed_requests: "metadata_only",
      owed_asks: "metadata_only",
      owed_reviews: "metadata_only",
    });
  });

  it("catalogues exactly the tables the migrations leave behind, so a dropped table leaves the catalogue too", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "himawari-schema-tables-"));
    temporaryDirectories.push(directory);
    const database = await openMigratedDatabase(path.join(directory, "product.sqlite"));
    let tables: string[];
    try {
      tables = (
        database.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as {
          name: string;
        }[]
      ).map(({ name }) => name);
    } finally {
      database.close();
    }
    const missing = schemaCatalog
      .map(({ table }) => table)
      .filter((table) => !tables.includes(table));
    expect(missing).toEqual([]);
    expect(tables).not.toContain("inbox_settings");
    expect(tables).not.toContain("memory_approval_requests");
  });

  it("catalogues where each sense was used as metadata that leaves with its round", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "himawari-schema-uses-"));
    temporaryDirectories.push(directory);
    const database = await openMigratedDatabase(path.join(directory, "product.sqlite"));
    try {
      const keys = database.prepare("PRAGMA foreign_key_list(perception_uses)").all() as {
        table: string;
        on_delete: string;
      }[];
      expect(keys.find(({ table }) => table === "runs")?.on_delete).toBe("CASCADE");
    } finally {
      database.close();
    }
    expect(schemaCatalog.find(({ table }) => table === "perception_uses")).toMatchObject({
      productPort: "PerceptionStorePort",
      encryption: "metadata_only",
      deletion: expect.stringContaining("cascade with the round"),
    });
  });

  it("[ADR-0365] catalogues what a voice call leaves: words go with the thread, the record that a call happened outlives it", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "himawari-schema-voice-"));
    temporaryDirectories.push(directory);
    const database = await openMigratedDatabase(path.join(directory, "product.sqlite"));
    const whenItsThreadGoes = (table: string) =>
      (
        database.prepare(`PRAGMA foreign_key_list(${table})`).all() as {
          table: string;
          on_delete: string;
        }[]
      ).find((key) => key.table === "threads")?.on_delete;
    try {
      expect(whenItsThreadGoes("thread_message_speech")).toBe("CASCADE");
      expect(whenItsThreadGoes("voice_calls")).toBe("SET NULL");
    } finally {
      database.close();
    }
    expect(schemaCatalog.find(({ table }) => table === "thread_message_speech")).toMatchObject({
      productPort: "ThreadRepositoryPort",
      deletion: expect.stringContaining(
        "the encrypted note is removed by governed Thread deletion",
      ),
    });
    expect(schemaCatalog.find(({ table }) => table === "voice_calls")).toMatchObject({
      productPort: "VoiceCallStorePort",
      deletion: expect.stringContaining("the number of calls stays counted"),
    });
  });

  it("[ADR-0322] catalogues the list of what Himawari did as a store of its own that only moves forward", () => {
    const ledger = schemaCatalog.find(({ table }) => table === "action_ledger");
    expect(ledger?.productPort).toBe("ActionLedgerStorePort");
    expect(ledger?.encryption).toBe("none");
  });

  it("catalogues the sign-ins still in progress with their working data sealed in a payload", () => {
    const pending = schemaCatalog.find(({ table }) => table === "pending_authorizations");
    expect(pending?.productPort).toBe("PendingAuthorizationStorePort");
    expect(pending?.encryption).toBe("payload_reference");
  });

  it("enforces command idempotency, authority fence, outbox, Payload ownership and tombstones", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "himawari-sqlite-schema-"));
    temporaryDirectories.push(directory);
    const database = await openMigratedDatabase(path.join(directory, "product.sqlite"));

    database.prepare("INSERT INTO owners (id, revision) VALUES ('owner-01', 0)").run();
    database
      .prepare("INSERT INTO agents (id, owner_id, revision) VALUES ('agent-01', 'owner-01', 0)")
      .run();
    database
      .prepare(
        "INSERT INTO deployments (id, owner_id, agent_id, revision, status, authority_epoch, fencing_token) VALUES ('deployment-01', 'owner-01', 'agent-01', 0, 'active', 8, 3)",
      )
      .run();
    database
      .prepare(
        "INSERT INTO payloads (ref, owner_id, agent_id, classification, storage_kind, ciphertext, content_digest, lifecycle_state, created_at) VALUES ('payload-01', 'owner-01', 'agent-01', 'private', 'sqlite_blob', X'00', 'sha256-payload-01', 'active', ?)",
      )
      .run("2026-08-26T00:00:00.000Z");
    database
      .prepare(
        "INSERT INTO command_results (id, owner_id, agent_id, idempotency_key, command_type, command_fingerprint, deployment_id, authority_epoch, fencing_token, result_ref, state_key, state_revision, committed_at) VALUES ('command-result-01', 'owner-01', 'agent-01', 'idempotency-01', 'thread.message.submit', 'sha256-command-01', 'deployment-01', 8, 3, 'result-01', 'thread:thread-01', 1, ?)",
      )
      .run("2026-08-26T00:00:00.000Z");
    expect(() =>
      database
        .prepare(
          "INSERT INTO command_results (id, owner_id, agent_id, idempotency_key, command_type, command_fingerprint, deployment_id, authority_epoch, fencing_token, result_ref, state_key, state_revision, committed_at) VALUES ('command-result-02', 'owner-01', 'agent-01', 'idempotency-01', 'thread.message.submit', 'sha256-command-01', 'deployment-01', 8, 3, 'result-01', 'thread:thread-01', 1, ?)",
        )
        .run("2026-08-26T00:00:00.000Z"),
    ).toThrow();
    database
      .prepare(
        "INSERT INTO reliable_events (id, owner_id, agent_id, idempotency_key, topic, payload_ref, publication_state, occurred_at) VALUES ('event-01', 'owner-01', 'agent-01', 'event-key-01', 'thread.message_committed', 'payload-01', 'pending', ?)",
      )
      .run("2026-08-26T00:00:00.000Z");
    database
      .prepare(
        "INSERT INTO deletion_tombstones (id, owner_id, agent_id, object_type, object_id, status, requested_at, purge_deadline_at) VALUES ('deletion-01', 'owner-01', 'agent-01', 'payload', 'payload-01', 'pending', ?, ?)",
      )
      .run("2026-08-26T00:01:00.000Z", "2026-09-25T00:01:00.000Z");

    expect(
      database
        .prepare("SELECT publication_state FROM reliable_events WHERE id = 'event-01'")
        .pluck()
        .get(),
    ).toBe("pending");
    expect(
      database
        .prepare("SELECT status FROM deletion_tombstones WHERE id = 'deletion-01'")
        .pluck()
        .get(),
    ).toBe("pending");

    database.close();
  });
});
