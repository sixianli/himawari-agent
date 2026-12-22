import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  NO_FILE_CHANGES,
  NO_MEMORY_CHANGES,
  type PayloadRecord,
} from "@himawari-agent/application";
import { createAgentId, createOwnerId } from "@himawari-agent/domain";
import type Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ChatDeletionStore } from "../src/chat-deletion/chat-deletion-store.ts";
import { applyMigrations, loadBundledMigrations, openQualifiedDatabase } from "../src/index.ts";

const AT = "2026-12-22T00:00:00.000Z";
const LATER = "2026-12-22T01:00:00.000Z";
const PURGE = "2026-12-29T00:00:00.000Z";
const WORD = "zyxquartz";
const SCOPE = { ownerId: createOwnerId("o"), agentId: createAgentId("a") };
let directory: string;
let database: Database.Database;
let store: ChatDeletionStore;

function insert(table: string, row: Record<string, unknown>) {
  const scoped = ["conversation_items", "owners", "agents"].includes(table)
    ? row
    : { owner_id: "o", agent_id: "a", ...row };
  const names = Object.keys(scoped);
  database
    .prepare(
      `INSERT INTO ${table} (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`,
    )
    .run(...Object.values(scoped));
}

function payload(ref: string, text: string) {
  insert("payloads", {
    ref,
    classification: "private",
    storage_kind: "sqlite_blob",
    ciphertext: Buffer.from(text),
    content_digest: `digest-${ref}`,
    lifecycle_state: "active",
    created_at: AT,
  });
  return ref;
}

function sealed(ref: string, text: string): PayloadRecord {
  return {
    ref,
    dataClassification: "private",
    contentType: "application/json",
    ciphertext: Buffer.from(Buffer.from(text).toString("base64")),
    encryption: { algorithm: "test", keyRef: "test" },
    contentDigest: `digest-${ref}`,
    createdAt: AT,
  } as unknown as PayloadRecord;
}

function thread(id: string, origin: string) {
  insert("threads", {
    id,
    revision: 1,
    status: "open",
    title_ref: payload(`p-title-${id}`, id === "t" ? "main" : `title ${WORD}`),
    title_source: "automatic",
    created_at: AT,
    updated_at: AT,
    origin,
  });
}

function round(id: string, threadId: string, sequence: number, word: string, status = "completed") {
  insert("triggers", {
    id: `trigger-${id}`,
    thread_id: threadId,
    idempotency_key: id,
    source_type: "user_message",
    source_id: id,
    payload_ref: payload(`p-${id}-ask`, `ask ${word}`),
    source_proof_ref: "proof",
    occurred_at: AT,
  });
  insert("runs", {
    id: `run-${id}`,
    thread_id: threadId,
    session_id: "s",
    trigger_id: `trigger-${id}`,
    revision: 1,
    status,
    created_at: AT,
    updated_at: AT,
  });
  for (const [offset, role] of ["owner", "agent"].entries())
    insert("thread_messages", {
      id: `message-${id}-${role}`,
      thread_id: threadId,
      revision: 1,
      sequence: sequence + offset,
      role,
      content_ref: role === "owner" ? `p-${id}-ask` : payload(`p-${id}-answer`, `answer ${word}`),
      classification: "private",
      committed_at: AT,
      run_id: `run-${id}`,
    });
  insert("run_payload_artifacts", {
    run_id: `run-${id}`,
    purpose: "runtime_history",
    operation_key: "message:1",
    payload_ref: payload(`p-${id}-history`, `history ${word}`),
    content_digest: "d",
    content_type: "application/json",
    classification: "private",
    created_at: AT,
  });
  insert("conversation_segments", {
    id: `segment-${id}`,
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
  insert("conversation_heads", {
    run_id: `run-${id}`,
    segment_id: `segment-${id}`,
    length: 1,
    classification: "private",
    updated_at: AT,
  });
  insert("action_ledger", {
    id: `action-${id}`,
    run_id: `run-${id}`,
    tool_call_id: `call-${id}`,
    thread_id: threadId,
    tool: "write",
    capability_ref: "file",
    detail: JSON.stringify({ zh: word, en: word, ja: word }),
    title: `title ${word}`,
    preview: `preview ${word}`,
    undo: "none",
    state: "done",
    basis: "policy",
    created_at: AT,
    started_at: AT,
    settled_at: AT,
  });
  insert("model_usage_observations", {
    run_id: `run-${id}`,
    invocation_id: `call-${id}`,
    purpose: "chat",
    source: "model-port",
    provider: "p",
    model: "m",
    input_tokens: 1,
    output_tokens: 1,
    cache_read_tokens: 0,
    cache_write_tokens: 0,
    cache_reported: 1,
    occurred_at: AT,
  });
  insert("conversation_turns", {
    id: `turn-${id}`,
    thread_id: threadId,
    day: "2026-12-22",
    first_sequence: sequence,
    last_sequence: sequence + 1,
    classification: "private",
    started_at: AT,
    ended_at: AT,
    indexed_at: AT,
  });
}

const contentTables = () =>
  database
    .prepare("SELECT name FROM pragma_table_list WHERE schema = 'main' AND type = 'table'")
    .pluck()
    .all() as string[];

function dump(without: readonly string[] = []) {
  return Object.fromEntries(
    contentTables()
      .filter((table) => !without.includes(table))
      .map((table) => [table, database.prepare(`SELECT * FROM "${table}"`).all()] as const)
      .filter(([, rows]) => rows.length > 0)
      .map(([table, rows]) => [table, rows.map((row) => JSON.stringify(row)).sort()]),
  );
}

function placesHolding(word: string, includeTrash = false) {
  const places = new Set<string>();
  for (const table of contentTables())
    for (const row of database.prepare(`SELECT * FROM "${table}"`).all() as Record<
      string,
      unknown
    >[]) {
      if (table === "payloads" && !includeTrash && row["lifecycle_state"] === "trashed") continue;
      for (const [column, value] of Object.entries(row)) {
        const text = Buffer.isBuffer(value) ? value.toString("utf8") : String(value);
        if (text.includes(word)) places.add(`${table}.${column}`);
      }
    }
  return [...places].sort();
}

function trash(messageIds: readonly string[], deletionId = "deletion-1") {
  const collected = store.collect({
    ...SCOPE,
    messageIds,
    memories: NO_MEMORY_CHANGES,
    files: NO_FILE_CHANGES,
  });
  const record = store.trash({
    ...SCOPE,
    memories: NO_MEMORY_CHANGES,
    files: NO_FILE_CHANGES,
    messageIds,
    deletionId,
    digest: collected.digest,
    bundle: sealed(`bundle-${deletionId}`, collected.bundle),
    emptyPayload: sealed("deleted-content", ""),
    requestedAt: AT,
    purgeAt: PURGE,
  });
  return { ...collected, record };
}

beforeEach(async () => {
  directory = await mkdtemp(path.join(tmpdir(), "himawari-chat-deletion-"));
  database = openQualifiedDatabase(path.join(directory, "product.sqlite"));
  applyMigrations(database, await loadBundledMigrations());
  insert("owners", { id: "o", revision: 0 });
  insert("agents", { id: "a", owner_id: "o", revision: 0 });
  thread("t", "owner");
  round("before", "t", 1, "kept-before");
  round("gone", "t", 3, WORD);
  round("after", "t", 5, "kept-after");
  thread("sub", "think");
  insert("subthreads", {
    thread_id: "sub",
    parent_thread_id: "t",
    matter: `matter ${WORD}`,
    open_key: "open",
    opened_by_run_id: "run-gone",
    brief_ref: payload("p-brief", `brief ${WORD}`),
    classification: "private",
    status: "returned",
    created_at: AT,
    updated_at: AT,
    title: WORD,
  });
  round("sub", "sub", 1, WORD);
  insert("memory_episodes", {
    id: "episode",
    thread_id: "t",
    day: "2026-12-22",
    source: "day_summary",
    content_ref: payload("p-episode", `summary ${WORD}`),
    classification: "private",
    first_sequence: 1,
    last_sequence: 6,
    started_at: AT,
    ended_at: AT,
    created_at: AT,
  });
  store = new ChatDeletionStore(database);
});

afterEach(async () => {
  database.close();
  await rm(directory, { recursive: true });
});

describe("[ADR-0375] deleting a round", () => {
  it("finds the round's messages and the task it sent out from either of its two messages", () => {
    for (const id of ["message-gone-owner", "message-gone-agent"])
      expect(store.scope({ ...SCOPE, messageIds: [id] })).toMatchObject({
        threadId: "t",
        runIds: ["run-gone", "run-sub"],
        dispatchedThreadIds: ["sub"],
        sequences: [3, 4],
        unfinishedRunIds: [],
      });
  });

  it("leaves the deleted word nowhere but in the trash, and keeps the other rounds", () => {
    expect(placesHolding(WORD)).toEqual([
      "action_ledger.detail",
      "action_ledger.preview",
      "action_ledger.title",
      "payloads.ciphertext",
      "subthreads.matter",
      "subthreads.title",
    ]);
    const { record } = trash(["message-gone-owner"]);
    expect(record).toMatchObject({ state: "trashed", roundCount: 1, firstSequence: 3 });
    expect(placesHolding(WORD)).toEqual([]);
    expect(placesHolding(WORD, true)).toEqual(["payloads.ciphertext"]);
    expect(database.prepare("SELECT id FROM thread_messages ORDER BY id").pluck().all()).toEqual([
      "message-after-agent",
      "message-after-owner",
      "message-before-agent",
      "message-before-owner",
    ]);
  });

  it("makes the next round start from the history before the deleted one", () => {
    trash(["message-gone-owner"]);
    expect(database.prepare("SELECT run_id FROM conversation_heads").pluck().all()).toEqual([
      "run-before",
    ]);
  });

  it("keeps what was done and spent, without the words", () => {
    trash(["message-gone-owner"]);
    expect(
      database
        .prepare("SELECT tool, created_at, title, preview FROM action_ledger WHERE run_id = ?")
        .get("run-gone"),
    ).toEqual({ tool: "write", created_at: AT, title: null, preview: null });
    expect(database.prepare("SELECT COUNT(*) FROM model_usage_observations").pluck().get()).toBe(4);
  });

  it("puts everything back as it was, apart from what is worked out again", () => {
    const rebuilt = [
      "memory_episodes",
      "conversation_turns",
      "payloads",
      "chat_deletions",
      "chat_deletion_rounds",
      "chat_deletion_rebuilds",
    ];
    const before = dump(rebuilt);
    const { bundle } = trash(["message-gone-owner"]);
    const record = store.restore({
      ...SCOPE,
      deletionId: "deletion-1",
      bundle,
      settledAt: LATER,
    });
    expect(record).toMatchObject({ state: "restored", bundleRef: null });
    expect(dump(rebuilt)).toEqual(before);
    expect(
      database
        .prepare("SELECT COUNT(*) FROM payloads WHERE lifecycle_state != 'active'")
        .pluck()
        .get(),
    ).toBe(0);
    expect(() =>
      store.restore({ ...SCOPE, deletionId: "deletion-1", bundle, settledAt: LATER }),
    ).toThrow("CHAT_DELETION_NOT_IN_TRASH");
  });

  it("leaves nothing after purging, and cannot be put back", () => {
    const { bundle } = trash(["message-gone-owner"]);
    expect(store.due("o", "a", LATER)).toEqual([]);
    expect(store.due("o", "a", PURGE)).toHaveLength(1);
    store.purge({ ...SCOPE, deletionId: "deletion-1", settledAt: PURGE });
    expect(placesHolding(WORD, true)).toEqual([]);
    expect(placesHolding(Buffer.from(WORD).toString("base64").slice(0, 8), true)).toEqual([]);
    expect(store.trashed("o", "a")).toEqual([]);
    expect(() =>
      store.restore({ ...SCOPE, deletionId: "deletion-1", bundle, settledAt: PURGE }),
    ).toThrow("CHAT_DELETION_NOT_IN_TRASH");
  });

  it("does not touch a round that is still running, or one that changed after the sheet was shown", () => {
    round("live", "t", 7, "live", "running");
    const before = dump();
    expect(() =>
      store.collect({
        ...SCOPE,
        memories: NO_MEMORY_CHANGES,
        files: NO_FILE_CHANGES,
        messageIds: ["message-live-owner"],
      }),
    ).toThrow("CHAT_DELETION_ROUND_RUNNING");
    expect(() =>
      store.trash({
        ...SCOPE,
        memories: NO_MEMORY_CHANGES,
        files: NO_FILE_CHANGES,
        messageIds: ["message-gone-owner"],
        deletionId: "stale",
        digest: "stale",
        bundle: sealed("bundle-stale", ""),
        emptyPayload: sealed("deleted-content", ""),
        requestedAt: AT,
        purgeAt: PURGE,
      }),
    ).toThrow("CHAT_DELETION_CHANGED");
    expect(() =>
      store.collect({
        ...SCOPE,
        memories: NO_MEMORY_CHANGES,
        files: NO_FILE_CHANGES,
        messageIds: ["message-unknown"],
      }),
    ).toThrow("CHAT_DELETION_NOT_FOUND");
    expect(dump()).toEqual(before);
  });

  it("still refuses to rewrite the record of a round nobody deleted", () => {
    trash(["message-gone-owner"]);
    expect(() =>
      database.prepare("UPDATE action_ledger SET title = 'x' WHERE run_id = 'run-after'").run(),
    ).toThrow("ACTION_LEDGER_APPEND_ONLY");
  });
});
