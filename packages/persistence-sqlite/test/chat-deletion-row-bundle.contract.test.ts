import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { RowBundleStore } from "../src/chat-deletion/row-bundle.ts";
import { openQualifiedDatabase } from "../src/index.ts";
import { copyMigratedDatabase } from "./support/migrated-database.ts";

const AT = "2026-12-22T00:00:00.000Z";
let directory: string;
let database: Database.Database;

function insert(table: string, row: Record<string, unknown>) {
  const names = Object.keys(row);
  database
    .prepare(
      `INSERT INTO ${table} (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`,
    )
    .run(...Object.values(row));
}

function payload(ref: string, text: string) {
  insert("payloads", {
    ref,
    owner_id: "o",
    agent_id: "a",
    classification: "private",
    storage_kind: "sqlite_blob",
    ciphertext: Buffer.from(text),
    content_digest: ref,
    lifecycle_state: "active",
    created_at: AT,
  });
}

function round(id: string, sequence: number) {
  payload(`p-${id}-ask`, `ask ${id}`);
  payload(`p-${id}-answer`, `answer ${id}`);
  insert("triggers", {
    id: `trigger-${id}`,
    owner_id: "o",
    agent_id: "a",
    thread_id: "t",
    idempotency_key: id,
    source_type: "user_message",
    source_id: id,
    payload_ref: `p-${id}-ask`,
    source_proof_ref: "proof",
    occurred_at: AT,
  });
  insert("runs", {
    id: `run-${id}`,
    owner_id: "o",
    agent_id: "a",
    thread_id: "t",
    session_id: "s",
    trigger_id: `trigger-${id}`,
    revision: 1,
    status: "completed",
    created_at: AT,
    updated_at: AT,
  });
  for (const [offset, role] of ["owner", "agent"].entries())
    insert("thread_messages", {
      id: `message-${id}-${role}`,
      owner_id: "o",
      agent_id: "a",
      thread_id: "t",
      revision: 1,
      sequence: sequence + offset,
      role,
      content_ref: role === "owner" ? `p-${id}-ask` : `p-${id}-answer`,
      classification: "private",
      committed_at: AT,
      run_id: `run-${id}`,
    });
  insert("run_payload_artifacts", {
    owner_id: "o",
    agent_id: "a",
    run_id: `run-${id}`,
    purpose: "runtime_history",
    operation_key: "message:1",
    payload_ref: `p-${id}-answer`,
    content_digest: "d",
    content_type: "application/json",
    classification: "private",
    created_at: AT,
  });
  insert("conversation_segments", {
    id: `segment-${id}`,
    owner_id: "o",
    agent_id: "a",
    run_id: `run-${id}`,
    parent_segment_id: null,
    parent_length: 0,
    created_at: AT,
  });
  insert("conversation_items", {
    segment_id: `segment-${id}`,
    position: 1,
    owner_id: "o",
    agent_id: "a",
    message_run_id: `run-${id}`,
    operation_key: "message:1",
  });
}

function dump() {
  const tables = database
    .prepare("SELECT name FROM pragma_table_list WHERE schema = 'main' AND type = 'table'")
    .pluck()
    .all() as string[];
  return Object.fromEntries(
    tables
      .map((table) => [table, database.prepare(`SELECT * FROM "${table}"`).all()] as const)
      .filter(([, rows]) => rows.length > 0)
      .map(([table, rows]) => [table, rows.map((row) => JSON.stringify(row)).sort()]),
  );
}

beforeEach(async () => {
  directory = await mkdtemp(path.join(tmpdir(), "himawari-row-bundle-"));
  await copyMigratedDatabase(path.join(directory, "product.sqlite"));
  database = openQualifiedDatabase(path.join(directory, "product.sqlite"));
  insert("owners", { id: "o", revision: 0 });
  insert("agents", { id: "a", owner_id: "o", revision: 0 });
  payload("p-meta", "meta");
  insert("threads", {
    id: "t",
    owner_id: "o",
    agent_id: "a",
    revision: 1,
    status: "open",
    metadata_ref: "p-meta",
    created_at: AT,
    updated_at: AT,
  });
  round("one", 1);
  round("two", 3);
});

afterEach(async () => {
  database.close();
  await rm(directory, { recursive: true });
});

describe("[ADR-0375] rows of a deleted round", () => {
  const ofRoundOne = [
    { table: "thread_messages", where: "run_id = ?", parameters: ["run-one"] },
    { table: "run_payload_artifacts", where: "run_id = ?", parameters: ["run-one"] },
  ];

  it("takes the chosen rows and everything that hangs off them, and leaves the other round alone", () => {
    const before = dump();
    const store = new RowBundleStore(database);
    const bundle = store.collect(ofRoundOne);
    expect(
      Object.fromEntries(bundle.tables.map(({ table, rows }) => [table, rows.length])),
    ).toEqual({
      thread_messages: 2,
      run_payload_artifacts: 1,
      conversation_items: 1,
    });
    expect(dump()).toEqual(before);
    database.transaction(() => store.remove(bundle))();
    expect(database.prepare("SELECT id FROM thread_messages ORDER BY id").pluck().all()).toEqual([
      "message-two-agent",
      "message-two-owner",
    ]);
    expect(database.prepare("SELECT segment_id FROM conversation_items").pluck().all()).toEqual([
      "segment-two",
    ]);
  });

  it("puts every row back exactly as it was, through JSON", () => {
    const before = dump();
    const store = new RowBundleStore(database);
    const bundle = store.collect(ofRoundOne);
    database.transaction(() => store.remove(bundle))();
    expect(dump()).not.toEqual(before);
    database.transaction(() => store.restore(JSON.parse(JSON.stringify(bundle))))();
    expect(dump()).toEqual(before);
  });

  it("keeps working in the running service after a newer version drops a table, also for what was deleted before", () => {
    database.exec(`
      CREATE TABLE words_of_message (
        message_id TEXT PRIMARY KEY REFERENCES thread_messages(id) ON DELETE CASCADE
      ) STRICT;
      INSERT INTO words_of_message VALUES ('message-one-owner'), ('message-two-owner');`);
    const store = new RowBundleStore(database);
    const deletedBefore = store.collect(ofRoundOne);
    database.transaction(() => store.remove(deletedBefore))();
    expect(deletedBefore.tables.map(({ table }) => table)).toContain("words_of_message");
    const newer = openQualifiedDatabase(path.join(directory, "product.sqlite"));
    newer.exec("DROP TABLE words_of_message");
    newer.close();

    const deletedAfter = store.collect([
      { table: "thread_messages", where: "run_id = ?", parameters: ["run-two"] },
    ]);
    expect(deletedAfter.tables.map(({ table }) => table)).toEqual(["thread_messages"]);
    database.transaction(() => store.restore(deletedBefore))();
    expect(
      database
        .prepare("SELECT id FROM thread_messages WHERE run_id = 'run-one' ORDER BY id")
        .pluck()
        .all(),
    ).toEqual(["message-one-agent", "message-one-owner"]);
  });

  it("gives a row a new number when a later row took its place, and its children follow", () => {
    database.exec(`
      CREATE TABLE numbered (id INTEGER PRIMARY KEY, word TEXT NOT NULL) STRICT;
      CREATE TABLE follower (
        name TEXT PRIMARY KEY,
        numbered_id INTEGER REFERENCES numbered(id) ON DELETE CASCADE
      ) STRICT;
      INSERT INTO numbered (word) VALUES ('first'), ('gone');
      INSERT INTO follower VALUES ('of first', 1), ('of gone', 2);`);
    const store = new RowBundleStore(database);
    const bundle = store.collect([{ table: "numbered", where: "word = ?", parameters: ["gone"] }]);
    database.transaction(() => store.remove(bundle))();
    database.exec("INSERT INTO numbered (word) VALUES ('later')");
    database.transaction(() => store.restore(bundle))();
    expect(
      database
        .prepare(
          `SELECT n.id, n.word, f.name FROM numbered n
          LEFT JOIN follower f ON f.numbered_id = n.id ORDER BY n.id`,
        )
        .raw()
        .all(),
    ).toEqual([
      [1, "first", "of first"],
      [2, "later", null],
      [3, "gone", "of gone"],
    ]);
  });

  it("remembers references that deletion empties and fills them again", () => {
    insert("scheduled_jobs", {
      id: "job",
      owner_id: "o",
      agent_id: "a",
      thread_id: "t",
      revision: 1,
      status: "active",
      authorization_ref: "auth",
      definition_ref: "p-meta",
    });
    insert("deployments", {
      id: "d",
      owner_id: "o",
      agent_id: "a",
      revision: 1,
      status: "active",
      authority_epoch: 1,
      fencing_token: 1,
    });
    insert("job_occurrences", {
      id: "occurrence",
      owner_id: "o",
      agent_id: "a",
      job_id: "job",
      stable_key: "k",
      status: "completed",
      deployment_id: "d",
      authority_epoch: 1,
      fencing_token: 1,
      attempt_count: 1,
      deadline_at: AT,
      run_id: "run-one",
    });
    const before = dump();
    const store = new RowBundleStore(database);
    const bundle = store.collect([{ table: "runs", where: "id = ?", parameters: ["run-one"] }]);
    expect(bundle.detached.map(({ table }) => table).sort()).toEqual([
      "job_occurrences",
      "thread_messages",
      "thread_messages",
    ]);
    database.transaction(() => store.remove(bundle))();
    expect(database.prepare("SELECT run_id FROM job_occurrences").pluck().get()).toBeNull();
    database.transaction(() => store.restore(bundle))();
    expect(dump()).toEqual(before);
  });

  it("refuses to take a row something else still needs, and changes nothing", () => {
    const before = dump();
    const store = new RowBundleStore(database);
    expect(() =>
      store.collect([{ table: "triggers", where: "id = ?", parameters: ["trigger-one"] }]),
    ).toThrow(/runs still refers to triggers/u);
    expect(dump()).toEqual(before);
  });

  it("refuses to put a row back over one that took its place", () => {
    const store = new RowBundleStore(database);
    const bundle = store.collect(ofRoundOne);
    database.transaction(() => store.remove(bundle))();
    payload("p-new", "new");
    insert("thread_messages", {
      id: "message-new",
      owner_id: "o",
      agent_id: "a",
      thread_id: "t",
      revision: 1,
      sequence: 1,
      role: "owner",
      content_ref: "p-new",
      classification: "private",
      committed_at: AT,
    });
    const before = dump();
    expect(() => database.transaction(() => store.restore(bundle))()).toThrow(
      /thread_messages cannot take its deleted row back/u,
    );
    expect(dump()).toEqual(before);
  });
});
