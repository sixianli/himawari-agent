import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  NO_FILE_CHANGES,
  NO_MEMORY_CHANGES,
  NO_QUOTE_CHANGES,
  type PayloadRecord,
} from "@himawari-agent/application";
import { createAgentId, createOwnerId } from "@himawari-agent/domain";
import type Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ChatDeletionStore } from "../src/chat-deletion/chat-deletion-store.ts";
import { openQualifiedDatabase } from "../src/index.ts";
import { SqliteActionLedgerOperations } from "../src/sqlite-action-ledger-operations.ts";
import { callByName } from "./support/call-by-name.ts";
import { copyMigratedDatabase } from "./support/migrated-database.ts";

const AT = "2026-12-22T00:00:00.000Z";
const LATER = "2026-12-22T01:00:00.000Z";
const AUTHORITY = { deploymentId: "d", authorityEpoch: 1, fencingToken: 1 } as never;
const PURGE = "2026-12-29T00:00:00.000Z";
const WORD = "zyxquartz";
const SCOPE = { ownerId: createOwnerId("o"), agentId: createAgentId("a") };
const WITHOUT_SCOPE = new Set([
  "owed_changes",
  "owed_requests",
  "conversation_items",
  "owners",
  "agents",
  "project_orders",
  "project_versions",
  "project_pulls",
  "project_merges",
  "project_planned_lines",
  "project_coordinators",
  "project_words",
  "acceptance_requirements",
  "acceptance_runs",
  "acceptance_results",
  "acceptance_evidence",
]);
let directory: string;
let database: Database.Database;
let store: ChatDeletionStore;

function insert(table: string, row: Record<string, unknown>) {
  const scoped = WITHOUT_SCOPE.has(table) ? row : { owner_id: "o", agent_id: "a", ...row };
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
    reason: `because ${word}`,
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

function trash(
  messageIds: readonly string[],
  deletionId = "deletion-1",
  copyRefs: readonly string[] = [],
) {
  const collected = store.collect({
    ...SCOPE,
    messageIds,
    copyRefs,
    memories: NO_MEMORY_CHANGES,
    files: NO_FILE_CHANGES,
    skills: NO_QUOTE_CHANGES,
  });
  const record = store.trash({
    ...SCOPE,
    memories: NO_MEMORY_CHANGES,
    files: NO_FILE_CHANGES,
    skills: NO_QUOTE_CHANGES,
    messageIds,
    copyRefs,
    deletionId,
    digest: collected.digest,
    bundle: sealed(`bundle-${deletionId}`, collected.bundle),
    emptyPayload: sealed("deleted-content", ""),
    skillEvidence: [],
    requestedAt: AT,
    purgeAt: PURGE,
    authority: AUTHORITY,
    forgetMemories: true,
    deleteFiles: true,
    memoryCount: 0,
    fileCount: 0,
  });
  return { ...collected, record };
}

function projectWork() {
  insert("projects", { id: "project", name: "网站", created_at: AT });
  insert("project_orders", {
    project_id: "project",
    number: 1,
    order_key: "order",
    content_ref: payload("p-order", "agreed order"),
    budget_micros: 1,
    spent_before_micros: 0,
    agreed_at: AT,
  });
  insert("project_lines", {
    thread_id: "sub",
    project_id: "project",
    requirements_ref: payload("p-round", `requirements ${WORD}`),
    created_at: AT,
  });
  insert("acceptance_checks", {
    id: "check",
    subject_kind: "project_line",
    subject_id: "sub",
    maker_run_id: "run-sub",
    requirements_ref: "p-round",
    status: "finished",
    started_at: AT,
    ended_at: AT,
  });
  insert("acceptance_requirements", {
    check_id: "check",
    requirement_id: "r1",
    ordinal: 1,
  });
  insert("acceptance_runs", { run_id: "run-sub", check_id: "check", added_at: AT });
  insert("acceptance_results", {
    check_id: "check",
    requirement_id: "r1",
    outcome: "met",
    reason_ref: payload("p-reason", `reason ${WORD}`),
    run_id: "run-sub",
    recorded_at: AT,
  });
  insert("acceptance_evidence", {
    check_id: "check",
    requirement_id: "r1",
    ordinal: 1,
    kind: "text",
    content_ref: payload("p-evidence", `evidence ${WORD}`),
    run_id: "run-sub",
    tool_call_id: "call",
  });
  insert("project_versions", {
    project_id: "project",
    number: 1,
    commit_id: "abcdefa",
    check_id: "check",
    line_thread_id: "sub",
    title_ref: payload("p-version", `version ${WORD}`),
    created_at: AT,
  });
  insert("project_pulls", {
    thread_id: "sub",
    number: 7,
    state: "open",
    head_commit: "abcdefa",
    checks: "running",
    note_ref: payload("p-pull", `pull ${WORD}`),
    heard_until: AT,
    waiting_run_id: "run-sub",
    waiting_since: AT,
    looked_at: AT,
  });
  insert("project_merges", {
    thread_id: "sub",
    number: 7,
    state: "merged",
    accepted_commit: "abcdefa",
    merged_commit: "abcdefb",
    check_id: "check",
    version: 1,
    approved_by_owner: 1,
    run_id: "run-sub",
    result_ref: payload("p-merge", `merge ${WORD}`),
    accepted_at: AT,
    merged_at: AT,
  });
  insert("project_planned_lines", {
    id: "planned",
    project_id: "project",
    after_thread_id: "sub",
    run_id: "run-gone",
    content_ref: payload("p-planned", `planned ${WORD}`),
    planned_at: AT,
  });
  insert("run_set_asides", {
    run_id: "run-gone",
    thread_id: "t",
    set_aside_at: AT,
    reason: "waited_for_owner",
    after_sequence: 4,
  });
}

beforeEach(async () => {
  directory = await mkdtemp(path.join(tmpdir(), "himawari-chat-deletion-"));
  await copyMigratedDatabase(path.join(directory, "product.sqlite"));
  database = openQualifiedDatabase(path.join(directory, "product.sqlite"));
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
  projectWork();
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
        unfinishedTrialThreadIds: [],
      });
  });

  it("keeps a project someone looks after, and takes only what its coordinator heard", () => {
    thread("lead", "think");
    insert("subthreads", {
      thread_id: "lead",
      parent_thread_id: "t",
      matter: "网站",
      open_key: "lead",
      opened_by_run_id: "run-gone",
      brief_ref: payload("p-lead-brief", "把网站做完"),
      classification: "private",
      status: "open",
      created_at: AT,
      updated_at: AT,
    });
    insert("project_coordinators", { project_id: "project", thread_id: "lead", created_at: AT });
    round("lead-kept", "lead", 1, "kept-lead");
    round("heard", "lead", 3, WORD);
    insert("project_words", {
      id: "words",
      project_id: "project",
      message_id: "message-gone-owner",
      said_thread_id: "t",
      said_run_id: "run-gone",
      said_at: AT,
      created_at: AT,
    });
    insert("inbox_events", {
      id: "event-words",
      source_kind: "project_words",
      source_ref: "words",
      source_version: "1",
      external_content: 0,
      from_owner: 1,
      priority: 1,
      thread_id: "lead",
      summary_ref: payload("p-event-words", `event ${WORD}`),
      status: "done",
      run_id: "run-heard",
      created_at: AT,
      updated_at: AT,
    });
    insert("subthread_exchanges", {
      id: "exchange",
      thread_id: "sub",
      direction: "down",
      kind: "supplement",
      text_ref: payload("p-exchange", `told ${WORD}`),
      created_at: AT,
    });
    const selection = {
      ...SCOPE,
      messageIds: ["message-gone-owner"],
      copyRefs: ["p-exchange"],
    };
    expect(store.scope(selection)).toMatchObject({
      runIds: ["run-gone", "run-heard"],
      dispatchedThreadIds: [],
      standingThreadIds: ["lead", "sub"],
    });
    expect(store.evidence(selection).standing).toEqual([
      { threadId: "lead", matter: "网站", kind: "project" },
    ]);
    expect(store.possibleCopies(selection)).toContain("p-exchange");
    const before = database.prepare("SELECT id FROM thread_messages ORDER BY id").pluck().all();
    const { record, bundle } = trash(["message-gone-owner"], "deletion-1", ["p-exchange"]);
    const left = (sql: string) => database.prepare(sql).pluck().all();
    expect(left("SELECT DISTINCT run_id FROM thread_messages ORDER BY run_id")).toEqual([
      "run-after",
      "run-before",
      "run-lead-kept",
      "run-sub",
    ]);
    expect(left("SELECT thread_id FROM project_coordinators")).toEqual(["lead"]);
    expect(left("SELECT thread_id FROM project_lines")).toEqual(["sub"]);
    expect(left("SELECT id FROM project_words")).toEqual([]);
    expect(left("SELECT lifecycle_state FROM payloads WHERE ref = 'p-exchange'")).toEqual([
      "trashed",
    ]);
    store.restore({
      ...SCOPE,
      deletionId: record.id,
      bundle,
      skillEvidence: [],
      authority: AUTHORITY,
      settledAt: AT,
    });
    expect(left("SELECT id FROM thread_messages ORDER BY id")).toEqual(before);
    expect(left("SELECT id FROM project_words")).toEqual(["words"]);
    trash(["message-gone-owner"], "deletion-2", ["p-exchange"]);
    store.purge({ ...SCOPE, deletionId: "deletion-2", settledAt: PURGE });
    expect(left("SELECT id FROM subthread_exchanges")).toEqual([]);
    expect(left("SELECT ref FROM payloads WHERE ref = 'p-exchange'")).toEqual([]);
  });

  it("takes a later round from another chat along, and puts both back", () => {
    thread("other", "owner");
    round("later", "other", 1, WORD);
    round("other-kept", "other", 3, "kept-other");
    const messageIds = ["message-gone-owner", "message-later-owner"];
    expect(store.scope({ ...SCOPE, messageIds })).toMatchObject({ threadId: "t", roundCount: 2 });
    const titles = () =>
      database
        .prepare("SELECT title_ref FROM threads WHERE id IN ('other', 't') ORDER BY id")
        .pluck()
        .all();
    const before = database.prepare("SELECT id FROM thread_messages ORDER BY id").pluck().all();
    const { record, bundle } = trash(messageIds);
    expect(titles()).toEqual([null, "p-title-t"]);
    expect(record).toMatchObject({ threadId: "t", roundCount: 2 });
    expect(placesHolding(WORD)).toEqual([]);
    expect(
      database
        .prepare("SELECT id FROM thread_messages WHERE thread_id = 'other' ORDER BY id")
        .pluck()
        .all(),
    ).toEqual(["message-other-kept-agent", "message-other-kept-owner"]);
    store.restore({
      ...SCOPE,
      deletionId: record.id,
      bundle,
      skillEvidence: [],
      authority: AUTHORITY,
      settledAt: AT,
    });
    expect(database.prepare("SELECT id FROM thread_messages ORDER BY id").pluck().all()).toEqual(
      before,
    );
    expect(titles()).toEqual(["p-title-other", "p-title-t"]);
  });

  it("keeps the name the owner gave a chat in the meantime when a round is put back", () => {
    thread("other", "owner");
    round("later", "other", 1, WORD);
    const { record, bundle } = trash(["message-later-owner"]);
    database
      .prepare("UPDATE threads SET title_ref = ?, title_source = 'owner' WHERE id = 'other'")
      .run(payload("p-own-title", "own name"));
    store.restore({
      ...SCOPE,
      deletionId: record.id,
      bundle,
      skillEvidence: [],
      authority: AUTHORITY,
      settledAt: AT,
    });
    expect(database.prepare("SELECT title_ref FROM threads WHERE id = 'other'").pluck().get()).toBe(
      "p-own-title",
    );
    expect(
      database.prepare("SELECT ref FROM payloads WHERE ref = 'p-title-other'").pluck().get(),
    ).toBeUndefined();
  });

  it("leaves the deleted word nowhere but in the trash, and keeps the other rounds", () => {
    expect(placesHolding(WORD)).toEqual([
      "action_ledger.detail",
      "action_ledger.preview",
      "action_ledger.reason",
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

  it("still deletes a round after a newer version dropped a table it knows", () => {
    database.exec("DROP TABLE file_labels");
    trash(["message-gone-owner"]);
    expect(placesHolding(WORD)).toEqual([]);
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
        .prepare(
          "SELECT tool, created_at, title, preview, reason FROM action_ledger WHERE run_id = ?",
        )
        .get("run-gone"),
    ).toEqual({ tool: "write", created_at: AT, title: null, preview: null, reason: null });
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
      "chat_deletion_marks",
      "chat_deletion_messages",
      "thread_gateway_events",
    ];
    const unnumbered = (tables: Record<string, string[]>) => ({
      ...tables,
      threads: (tables["threads"] ?? []).map((row) => ({
        ...JSON.parse(row),
        revision: null,
      })),
    });
    const revision = () =>
      database
        .prepare(
          "SELECT revision, COALESCE((SELECT m.revision FROM chat_deletion_marks m WHERE m.thread_id = threads.id), 0) FROM threads WHERE id = 't'",
        )
        .raw()
        .get();
    const before = dump(rebuilt);
    const shown = [revision()];
    const { bundle } = trash(["message-gone-owner"]);
    shown.push(revision());
    const record = store.restore({
      ...SCOPE,
      deletionId: "deletion-1",
      bundle,
      skillEvidence: [],
      authority: AUTHORITY,
      settledAt: LATER,
    });
    expect(record).toMatchObject({ state: "restored", bundleRef: null });
    shown.push(revision());
    expect(shown).toEqual([
      [1, 0],
      [2, 2],
      [3, 3],
    ]);
    expect(unnumbered(dump(rebuilt))).toEqual(unnumbered(before));
    expect(
      database
        .prepare("SELECT COUNT(*) FROM payloads WHERE lifecycle_state != 'active'")
        .pluck()
        .get(),
    ).toBe(0);
    expect(() =>
      store.restore({
        ...SCOPE,
        deletionId: "deletion-1",
        bundle,
        skillEvidence: [],
        authority: AUTHORITY,
        settledAt: LATER,
      }),
    ).toThrow("CHAT_DELETION_NOT_IN_TRASH");
  });

  it("tells open phones that the chat changed, both when it goes and when it comes back", () => {
    const { bundle } = trash(["message-gone-owner"]);
    store.restore({
      ...SCOPE,
      deletionId: "deletion-1",
      authority: AUTHORITY,
      bundle,
      skillEvidence: [],
      settledAt: LATER,
    });
    expect(
      database
        .prepare(
          `SELECT thread_id AS threadId, event_type AS type, payload_ref AS ref, occurred_at AS at
          FROM thread_gateway_events ORDER BY cursor_sequence`,
        )
        .all(),
    ).toEqual([
      { threadId: "t", type: "thread.rounds_deleted", ref: null, at: AT },
      { threadId: "t", type: "thread.rounds_restored", ref: null, at: LATER },
      { threadId: "sub", type: "thread.rounds_restored", ref: null, at: LATER },
    ]);
  });

  it("lists every deletion with the ids of the chat's own messages, so it can be done again", () => {
    trash(["message-gone-owner"]);
    expect(store.list("o", "a")).toEqual([
      {
        id: "deletion-1",
        state: "trashed",
        messageIds: ["message-gone-agent", "message-gone-owner"],
        forgetMemories: true,
        deleteFiles: true,
        requestedAt: AT,
        purgeAt: PURGE,
      },
    ]);
    expect(
      store.present({ ...SCOPE, messageIds: ["message-gone-owner", "message-after-owner"] }),
    ).toEqual(["message-after-owner"]);
    store.purge({ ...SCOPE, deletionId: "deletion-1", settledAt: PURGE });
    expect(store.list("o", "a")).toEqual([
      expect.objectContaining({ id: "deletion-1", state: "purged" }),
    ]);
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
      store.restore({
        ...SCOPE,
        deletionId: "deletion-1",
        bundle,
        skillEvidence: [],
        authority: AUTHORITY,
        settledAt: PURGE,
      }),
    ).toThrow("CHAT_DELETION_NOT_IN_TRASH");
  });

  it("keeps a timer the round set up, without the owner's words, and takes only its own report", () => {
    thread("daily", "think");
    insert("subthreads", {
      thread_id: "daily",
      parent_thread_id: "t",
      matter: "每天早上看天气",
      open_key: "daily",
      opened_by_run_id: "run-gone",
      brief_ref: payload("p-daily-brief", "每天早上看天气"),
      classification: "private",
      status: "open",
      created_at: AT,
      updated_at: AT,
    });
    insert("subthread_timers", {
      id: "timer",
      thread_id: "daily",
      schedule: JSON.stringify({ kind: "daily" }),
      task_ref: payload("p-timer-task", "看天气"),
      owner_words_ref: payload("p-timer-words", `words ${WORD}`),
      created_by: "owner",
      status: "active",
      run_count: 2,
      run_budget_micros: 1,
      created_at: AT,
      updated_at: AT,
    });
    round("morning", "daily", 1, "kept-morning");
    round("evening", "daily", 3, "umbrella");
    database
      .prepare("UPDATE runs SET created_at = ? WHERE id = ?")
      .run("2026-12-22T09:00:00.000Z", "run-evening");
    round("report", "t", 7, "umbrella");
    insert("inbox_events", {
      id: "event-report",
      source_kind: "subthread",
      source_ref: "progress:daily",
      source_version: "1",
      external_content: 0,
      from_owner: 0,
      priority: 3,
      thread_id: "t",
      subthread_id: "daily",
      summary_ref: payload("p-report-event", "umbrella"),
      status: "done",
      run_id: "run-report",
      created_at: "2026-12-22T09:05:00.000Z",
      updated_at: "2026-12-22T09:05:00.000Z",
    });
    expect(store.scope({ ...SCOPE, messageIds: ["message-gone-owner"] })).toMatchObject({
      runIds: ["run-gone", "run-sub"],
      dispatchedThreadIds: ["sub"],
      standingThreadIds: ["daily"],
    });
    trash(["message-gone-owner"]);
    expect(
      database.prepare("SELECT status, owner_words_ref AS words FROM subthread_timers").get(),
    ).toEqual({ status: "active", words: null });
    expect(placesHolding("kept-morning")).not.toEqual([]);
    expect(placesHolding("umbrella")).not.toEqual([]);
    expect(store.scope({ ...SCOPE, messageIds: ["message-report-agent"] })).toMatchObject({
      runIds: ["run-evening", "run-report"],
      dispatchedThreadIds: [],
      sequences: [7, 8],
      elsewhere: [{ threadId: "daily", sequences: [3, 4] }],
    });
    const { bundle } = trash(["message-report-agent"], "deletion-2");
    expect(placesHolding("umbrella")).toEqual([]);
    expect(placesHolding("kept-morning")).not.toEqual([]);
    store.restore({
      ...SCOPE,
      deletionId: "deletion-2",
      bundle,
      skillEvidence: [],
      authority: AUTHORITY,
      settledAt: PURGE,
    });
    expect(placesHolding("umbrella")).not.toEqual([]);
  });

  it("takes what a message from another chat app left behind, and puts it back", () => {
    insert("chat_app_messages", {
      app: "line",
      external_id: "external-1",
      status: "admitted",
      content_ref: payload("p-from-line", `line ${WORD}`),
      message_id: "message-gone-owner",
      run_id: "run-gone",
      received_at: AT,
      updated_at: AT,
    });
    const left = () => ({
      messages: database.prepare("SELECT external_id FROM chat_app_messages").pluck().all(),
      text: database
        .prepare("SELECT lifecycle_state FROM payloads WHERE ref = 'p-from-line'")
        .pluck()
        .get(),
    });
    const { bundle } = trash(["message-gone-owner"]);
    expect(left()).toEqual({ messages: [], text: "trashed" });
    store.restore({
      ...SCOPE,
      deletionId: "deletion-1",
      bundle,
      skillEvidence: [],
      authority: AUTHORITY,
      settledAt: LATER,
    });
    expect(left()).toEqual({ messages: ["external-1"], text: "active" });
    trash(["message-gone-owner"], "deletion-2");
    store.purge({ ...SCOPE, deletionId: "deletion-2", settledAt: PURGE });
    expect(left()).toEqual({ messages: [], text: undefined });
  });

  it("takes where the round's answer stands with it, puts it back, and leaves the other answers in place", () => {
    for (const id of ["before", "gone"]) {
      insert("answer_places", {
        message_id: `message-${id}-agent`,
        below: 1,
        started_at: AT,
      });
      insert("answers_under_way", {
        run_id: `run-${id}`,
        below: 1,
        started_at: AT,
      });
    }
    const left = () => ({
      places: database
        .prepare("SELECT message_id, below FROM answer_places ORDER BY 1")
        .raw()
        .all(),
      underWay: database
        .prepare("SELECT run_id, below FROM answers_under_way ORDER BY 1")
        .raw()
        .all(),
    });
    const whole = left();
    const { bundle } = trash(["message-gone-owner"]);
    expect(left()).toEqual({
      places: [["message-before-agent", 1]],
      underWay: [["run-before", 1]],
    });
    store.restore({
      ...SCOPE,
      deletionId: "deletion-1",
      bundle,
      skillEvidence: [],
      authority: AUTHORITY,
      settledAt: LATER,
    });
    expect(left()).toEqual(whole);
  });

  it("keeps what is still owed, without the owner's words, and gives those back", () => {
    insert("owed_things", {
      id: "o-1",
      status: "owed",
      seen_seq: 0,
      revision: 1,
      created_at: AT,
      updated_at: AT,
    });
    insert("owed_changes", {
      owed_id: "o-1",
      revision: 1,
      change_key: "call:1",
      run_id: "run-gone",
      status: "owed",
      content_ref: payload("p-owed", "替用户打电话订位"),
      owner_message_id: "message-gone-owner",
      changed_at: AT,
    });
    insert("owed_requests", {
      owed_id: "o-1",
      message_id: "message-gone-owner",
      change_key: "call:1",
      run_id: "run-gone",
      recorded_at: AT,
    });
    const owed = () => ({
      status: database.prepare("SELECT status FROM owed_things").pluck().get(),
      cited: database.prepare("SELECT owner_message_id FROM owed_changes").pluck().get(),
      asked: database.prepare("SELECT message_id FROM owed_requests").pluck().all(),
      text: database
        .prepare("SELECT lifecycle_state FROM payloads WHERE ref = 'p-owed'")
        .pluck()
        .get(),
    });
    const before = owed();
    const { bundle } = trash(["message-gone-owner"]);
    expect(owed()).toEqual({ status: "owed", cited: null, asked: [], text: "active" });
    store.restore({
      ...SCOPE,
      deletionId: "deletion-1",
      bundle,
      skillEvidence: [],
      authority: AUTHORITY,
      settledAt: LATER,
    });
    expect(owed()).toEqual(before);
  });

  it("takes the whole round when only the message that brought a task's result back is chosen", () => {
    round("result", "t", 7, WORD);
    insert("inbox_events", {
      id: "event-result",
      source_kind: "subthread",
      source_ref: "result:sub",
      source_version: "1",
      external_content: 0,
      from_owner: 0,
      priority: 3,
      thread_id: "t",
      subthread_id: "sub",
      summary_ref: null,
      status: "done",
      run_id: "run-result",
      created_at: AT,
      updated_at: AT,
    });
    expect(store.scope({ ...SCOPE, messageIds: ["message-result-agent"] })).toMatchObject({
      runIds: ["run-gone", "run-result", "run-sub"],
      dispatchedThreadIds: ["sub"],
      sequences: [3, 4, 7, 8],
    });
  });

  it("takes every try at the same question, whichever try is chosen", () => {
    round("again", "t", 7, WORD);
    round("third", "t", 9, WORD);
    for (const [run_id, retry_of_run_id] of [
      ["run-again", "run-gone"],
      ["run-third", "run-again"],
    ])
      insert("run_retries", { run_id, retry_of_run_id, message_id: "message-gone-owner" });
    const before = dump(LEFT_BY_A_DELETION);
    for (const id of ["message-gone-owner", "message-third-agent"])
      expect(store.scope({ ...SCOPE, messageIds: [id] })).toMatchObject({
        runIds: ["run-again", "run-gone", "run-sub", "run-third"],
        sequences: [3, 4, 7, 8, 9, 10],
      });
    const deleted = trash(["message-third-agent"]);
    expect(placesHolding(WORD)).toEqual([]);
    restore(deleted);
    expect(dump(LEFT_BY_A_DELETION)).toEqual(before);
  });

  it("does not touch a round that is still running, or one that changed after the sheet was shown", () => {
    round("live", "t", 7, "live", "running");
    const before = dump();
    expect(() =>
      store.collect({
        ...SCOPE,
        memories: NO_MEMORY_CHANGES,
        files: NO_FILE_CHANGES,
        skills: NO_QUOTE_CHANGES,
        messageIds: ["message-live-owner"],
      }),
    ).toThrow("CHAT_DELETION_ROUND_RUNNING");
    database.prepare("UPDATE runs SET status = 'completed' WHERE id = 'run-live'").run();
    expect(() =>
      store.trash({
        ...SCOPE,
        memories: NO_MEMORY_CHANGES,
        files: NO_FILE_CHANGES,
        skills: NO_QUOTE_CHANGES,
        messageIds: ["message-gone-owner"],
        deletionId: "stale",
        digest: "stale",
        bundle: sealed("bundle-stale", ""),
        emptyPayload: sealed("deleted-content", ""),
        skillEvidence: [],
        requestedAt: AT,
        purgeAt: PURGE,
        authority: AUTHORITY,
        forgetMemories: true,
        deleteFiles: true,
        memoryCount: 0,
        fileCount: 0,
      }),
    ).toThrow("CHAT_DELETION_CHANGED");
    expect(() =>
      store.collect({
        ...SCOPE,
        memories: NO_MEMORY_CHANGES,
        files: NO_FILE_CHANGES,
        skills: NO_QUOTE_CHANGES,
        messageIds: ["message-unknown"],
      }),
    ).toThrow("CHAT_DELETION_NOT_FOUND");
    database.prepare("UPDATE runs SET status = 'running' WHERE id = 'run-live'").run();
    expect(dump()).toEqual(before);
  });

  it("does not write the words back when a payment in a deleted round is confirmed later", () => {
    const settled = (run: string) => {
      callByName(
        new SqliteActionLedgerOperations(
          database,
          (_code, message) => {
            throw new Error(message);
          },
          () => undefined,
        ),
      ).execute("actionLedger.confirm", {
        ...SCOPE,
        runId: run,
        toolCallId: `call-${run}`,
        step: "pay",
        state: "done",
        title: `付好了 ${WORD}`,
        preview: WORD,
        at: LATER,
      });
      return database
        .prepare("SELECT state, title, preview FROM action_ledger WHERE id = ?")
        .get(`pay-${run}`);
    };
    const row = database.prepare("SELECT * FROM action_ledger WHERE run_id = 'run-gone'").get();
    for (const run of ["run-gone", "run-after"])
      insert("action_ledger", {
        ...(row as Record<string, string>),
        id: `pay-${run}`,
        run_id: run,
        tool_call_id: `call-${run}`,
        step: "pay",
        state: "unknown",
        settled_at: AT,
      });
    trash(["message-gone-owner"]);
    expect(settled("run-gone")).toEqual({ state: "done", title: null, preview: null });
    expect(settled("run-after")).toMatchObject({ state: "done", preview: WORD });
  });

  it("takes the title made from the chat off a file that stays, and puts it back", () => {
    insert("thread_artifacts", {
      id: "file",
      thread_id: "t",
      run_id: "run-gone",
      tool_call_id: "call-file",
      source: "write",
      path: "list.md",
      kind: "document",
      media_type: "text/markdown",
      size_bytes: 1,
      version: 1,
      overlapped: 0,
      created_at: AT,
    });
    insert("file_labels", {
      artifact_id: "file",
      run_id: "run-gone",
      title_ref: payload("p-file-title", `title ${WORD}`),
      role: "result",
      created_at: AT,
    });
    const labels = () => database.prepare("SELECT title_ref FROM file_labels").pluck().all();
    const { record, bundle } = trash(["message-gone-owner"]);
    expect(labels()).toEqual([]);
    expect(placesHolding(WORD)).toEqual([]);
    expect(database.prepare("SELECT id FROM thread_artifacts").pluck().all()).toEqual(["file"]);
    store.restore({
      ...SCOPE,
      deletionId: record.id,
      bundle,
      skillEvidence: [],
      authority: AUTHORITY,
      settledAt: AT,
    });
    expect(labels()).toEqual(["p-file-title"]);
    expect(placesHolding(WORD)).toContain("payloads.ciphertext");
  });

  it("still refuses to rewrite the record of a round nobody deleted", () => {
    trash(["message-gone-owner"]);
    expect(() =>
      database.prepare("UPDATE action_ledger SET title = 'x' WHERE run_id = 'run-after'").run(),
    ).toThrow("ACTION_LEDGER_APPEND_ONLY");
  });
});

function laterText(run: string, purpose: string, key: string, text: string) {
  const ref = payload(`p-${run}-${purpose}-${key}`, text);
  insert("run_payload_artifacts", {
    run_id: run,
    purpose,
    operation_key: key,
    payload_ref: ref,
    content_digest: "d",
    content_type: "application/json",
    classification: "private",
    created_at: AT,
  });
  return ref;
}

const LEFT_BY_A_DELETION = [
  "memory_episodes",
  "conversation_turns",
  "threads",
  "payloads",
  "chat_deletions",
  "chat_deletion_rounds",
  "chat_deletion_rebuilds",
  "chat_deletion_marks",
  "chat_deletion_messages",
  "thread_gateway_events",
];

function restore({ record, bundle }: ReturnType<typeof trash>) {
  return store.restore({
    ...SCOPE,
    deletionId: record.id,
    bundle,
    skillEvidence: [],
    authority: AUTHORITY,
    settledAt: LATER,
  });
}

function carryHistory(from: string, to: string) {
  insert("conversation_items", {
    segment_id: `segment-${to}`,
    position: 2,
    owner_id: "o",
    agent_id: "a",
    message_run_id: `run-${from}`,
    operation_key: "message:1",
  });
}

describe("[ADR-0375-D6] copies that later rounds made of a deleted one", () => {
  it("takes a later round's shortened history with it, gives it back, and purges it", () => {
    laterText("run-after", "runtime_history", "message:short", `summary of ${WORD}`);
    laterText("run-after", "context", "compaction:run-after:1", `summary of ${WORD}`);
    laterText("run-before", "runtime_history", "message:own", "own words");
    const before = dump(LEFT_BY_A_DELETION);
    const deleted = trash(["message-gone-owner"]);
    expect(placesHolding(WORD)).toEqual([]);
    expect(placesHolding("own words")).toEqual(["payloads.ciphertext"]);
    restore(deleted);
    expect(dump(LEFT_BY_A_DELETION)).toEqual(before);
    trash(["message-gone-owner"], "deletion-2");
    store.purge({ ...SCOPE, deletionId: "deletion-2", settledAt: AT });
    expect(placesHolding(WORD, true)).toEqual([]);
  });

  it("hides what another chat had looked up, and restarts that chat's history from there", () => {
    thread("other", "owner");
    database
      .prepare("UPDATE payloads SET ciphertext = CAST('x' AS BLOB) WHERE ref = 'p-title-other'")
      .run();
    round("other-before", "other", 1, "other-before");
    round("other-quotes", "other", 3, "other-quotes");
    round("other-after", "other", 5, "other-after");
    const copies = [
      payload("conversation-recall:1", `looked up ${WORD}`),
      laterText("run-other-quotes", "runtime_history", "message:quote", `quoted ${WORD}`),
      laterText("run-after", "trace", "runtime-tool-output:1", `found ${WORD}`),
    ].sort();
    const step = payload("p-step", `step ${WORD}`);
    insert("trace_events", {
      id: "step",
      session_id: "s",
      thread_id: "other",
      run_id: "run-other-quotes",
      sequence: 1,
      event_type: "context.conversations_used",
      classification: "private",
      payload_ref: step,
      occurred_at: AT,
      recorded_at: AT,
    });
    const possible = store.possibleCopies({ ...SCOPE, messageIds: ["message-gone-owner"] });
    expect(possible).toEqual(expect.arrayContaining([...copies, step]));
    expect(possible).not.toContain("p-gone-history");
    expect(possible).not.toContain("p-after-answer");
    const before = dump(LEFT_BY_A_DELETION);
    const deleted = trash(["message-gone-owner"], "deletion-1", [...copies, step]);
    expect(placesHolding(WORD)).toEqual([]);
    expect(
      database.prepare("SELECT run_id FROM conversation_heads ORDER BY run_id").pluck().all(),
    ).toEqual(["run-before", "run-other-before"]);
    expect(database.prepare("SELECT id FROM trace_events").pluck().all()).toEqual(["step"]);
    restore(deleted);
    expect(dump(LEFT_BY_A_DELETION)).toEqual(before);
    trash(["message-gone-owner"], "deletion-2", [...copies, step]);
    store.purge({ ...SCOPE, deletionId: "deletion-2", settledAt: AT });
    expect(placesHolding(WORD, true)).toEqual([]);
    expect(database.prepare("SELECT id FROM trace_events").pluck().all()).toEqual(["step"]);
    expect(database.pragma("foreign_key_check")).toEqual([]);
  });

  it("does not bring back a history that still holds another deleted round", () => {
    carryHistory("before", "after");
    round("last", "t", 7, "last");
    carryHistory("after", "last");
    laterText("run-last", "runtime_history", "message:short", `summary of ${WORD} and kept-before`);
    const second = trash(["message-gone-owner"], "deletion-1");
    const first = trash(["message-before-owner"], "deletion-2");
    restore(first);
    expect(placesHolding(WORD)).toEqual([]);
    expect(database.prepare("SELECT run_id FROM conversation_heads").pluck().all()).toEqual([]);
    restore(second);
    expect(database.prepare("SELECT run_id FROM conversation_heads").pluck().all().length).toBe(4);
    expect(placesHolding(`summary of ${WORD}`)).toEqual(["payloads.ciphertext"]);
    expect(database.pragma("foreign_key_check")).toEqual([]);
  });

  it("puts a later deletion back after an earlier one was purged", () => {
    carryHistory("gone", "after");
    laterText("run-after", "runtime_history", "message:short", `summary of ${WORD}`);
    trash(["message-gone-owner"], "deletion-1");
    const second = trash(["message-after-owner"], "deletion-2");
    store.purge({ ...SCOPE, deletionId: "deletion-1", settledAt: LATER });
    expect(placesHolding(WORD, true)).toEqual([]);
    restore(second);
    expect(database.prepare("SELECT id FROM thread_messages ORDER BY id").pluck().all()).toEqual([
      "message-after-agent",
      "message-after-owner",
      "message-before-agent",
      "message-before-owner",
    ]);
    expect(database.pragma("foreign_key_check")).toEqual([]);
  });

  it("cleans an earlier job the deleted words were passed on to, and waits while it runs", () => {
    insert("run_carried_words", {
      run_id: "run-before",
      message_id: "message-gone-owner",
      from_run_id: "run-gone",
      position: 1,
      carried_at: AT,
    });
    laterText("run-before", "runtime_history", "message:told", `passed on ${WORD}`);
    const before = dump(LEFT_BY_A_DELETION);
    const scope = store.scope({ ...SCOPE, messageIds: ["message-gone-owner"] });
    expect(scope.runIds).not.toContain("run-before");
    expect(scope.laterRunIds).toContain("run-before");
    database.prepare("UPDATE runs SET status = 'running' WHERE id = 'run-before'").run();
    expect(() => trash(["message-gone-owner"])).toThrow("CHAT_DELETION_ROUND_RUNNING");
    database.prepare("UPDATE runs SET status = 'completed' WHERE id = 'run-before'").run();
    const deleted = trash(["message-gone-owner"]);
    expect(placesHolding(WORD)).toEqual([]);
    restore(deleted);
    expect(dump(LEFT_BY_A_DELETION)).toEqual(before);
  });

  it("waits for a later round that is still being answered, and not for an earlier one", () => {
    const evidence = (messageId: string) =>
      store.evidence({ ...SCOPE, messageIds: [messageId] }).scope.unfinishedRunIds;
    round("live", "t", 7, "live", "running");
    expect(evidence("message-gone-owner")).toEqual(["run-live"]);
    expect(() => trash(["message-gone-owner"])).toThrow("CHAT_DELETION_ROUND_RUNNING");
    database.prepare("UPDATE runs SET status = 'completed' WHERE id = 'run-live'").run();
    database.prepare("UPDATE runs SET status = 'running' WHERE id = 'run-before'").run();
    expect(evidence("message-gone-owner")).toEqual([]);
  });
});

describe("[ADR-0375] a skill version after the rounds it quotes are deleted", () => {
  it("lets go of the quoted words and nothing else", () => {
    database.exec(`
      INSERT INTO payloads (ref, owner_id, agent_id, classification, storage_kind, ciphertext,
        content_digest, encryption_algorithm, key_ref, lifecycle_state, created_at, content_type,
        encryption_metadata_json)
      SELECT 'evidence-without', owner_id, agent_id, classification, storage_kind, ciphertext,
        content_digest, encryption_algorithm, key_ref, lifecycle_state, created_at, content_type,
        encryption_metadata_json
      FROM payloads LIMIT 1;
      INSERT INTO owner_skills (id, owner_id, agent_id, name, enabled, revision, created_at, updated_at)
      SELECT 'skill', owner_id, agent_id, 'weekly', 1, 1, created_at, created_at FROM payloads LIMIT 1;
      INSERT INTO owner_skill_versions (skill_id, version, content_ref, digest, source,
        evidence_ref, run_id, tool_call_id, created_at)
      SELECT 'skill', 1, ref, '${"0".repeat(64)}', 'owner_asked', ref, 'run', 'call', created_at
      FROM payloads WHERE ref <> 'evidence-without' LIMIT 1;`);
    database.exec("UPDATE owner_skill_versions SET evidence_ref = 'evidence-without'");
    expect(database.prepare("SELECT evidence_ref FROM owner_skill_versions").pluck().get()).toBe(
      "evidence-without",
    );
    for (const column of ["content_ref", "digest", "run_id", "tool_call_id", "created_at"])
      expect(() =>
        database.exec(`UPDATE owner_skill_versions SET ${column} = 'evidence-without'`),
      ).toThrow("OWNER_SKILL_VERSION_IMMUTABLE");
  });
});
