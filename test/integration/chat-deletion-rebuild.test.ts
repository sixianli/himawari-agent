import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  fixedTimeZone,
  NO_FILE_CHANGES,
  NO_MEMORY_CHANGES,
  type PayloadRecord,
} from "@himawari-agent/application";
import { createAgentId, createOwnerId, createThreadId } from "@himawari-agent/domain";
import {
  ConversationTurnService,
  type EpisodeSegment,
  MemoryEpisodeService,
} from "@himawari-agent/memory-engine";
import {
  applyMigrations,
  loadBundledMigrations,
  openQualifiedDatabase,
  SqliteProductStateRepository,
} from "@himawari-agent/persistence-sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ChatDeletionStore } from "../../packages/persistence-sqlite/src/chat-deletion/chat-deletion-store.ts";

const OWNER_ID = createOwnerId("owner-rebuild");
const AGENT_ID = createAgentId("agent-rebuild");
const TALK = createThreadId("thread-rebuild");
const SCOPE = { ownerId: OWNER_ID, agentId: AGENT_ID };
const NOW = "2026-12-22T03:00:00.000Z";
const AUTHORITY = { deploymentId: "d", authorityEpoch: 1, fencingToken: 1 } as never;
const ROUNDS = [
  ["一", "2026-12-18"],
  ["二", "2026-12-18"],
  ["三", "2026-12-18"],
  ["四", "2026-12-19"],
  ["五", "2026-12-20"],
] as const;

let stateRoot: string;
let repository: SqliteProductStateRepository;
let bundles: Map<string, string>;
let episodes: MemoryEpisodeService;
let turns: ConversationTurnService;

function sql<T>(work: (connection: ReturnType<typeof openQualifiedDatabase>) => T): T {
  const connection = openQualifiedDatabase(path.join(stateRoot, "product.sqlite"));
  try {
    return work(connection);
  } finally {
    connection.close();
  }
}

function putText(ref: string, text: string) {
  sql((connection) =>
    connection
      .prepare(
        `INSERT OR IGNORE INTO payloads (
          ref, owner_id, agent_id, classification, storage_kind, ciphertext, content_digest,
          encryption_algorithm, key_ref, lifecycle_state, created_at, content_type
        ) VALUES (?, ?, ?, 'private', 'sqlite_blob', ?, ?, 'fixture', 'fixture-key',
          'active', ?, 'text/plain')`,
      )
      .run(ref, OWNER_ID, AGENT_ID, Buffer.from(text), `sha256:${ref}`, NOW),
  );
}

const readText = async ({ ref }: { readonly ref: string }) =>
  sql(
    (connection) =>
      connection
        .prepare("SELECT ciphertext FROM payloads WHERE ref = ? AND lifecycle_state = 'active'")
        .pluck()
        .get(ref) as Buffer | undefined,
  )?.toString("utf8");

function addRound(index: number, word: string, day: string) {
  const at = `${day}T0${index}:00:00.000Z`;
  putText(`ask-${index}`, `问${word}`);
  putText(`answer-${index}`, `答${word}`);
  sql((connection) => {
    connection
      .prepare(
        `INSERT INTO triggers (id, owner_id, agent_id, thread_id, idempotency_key, source_type,
          source_id, payload_ref, source_proof_ref, occurred_at)
        VALUES (?, ?, ?, ?, ?, 'user_message', ?, ?, 'proof', ?)`,
      )
      .run(
        `trigger-${index}`,
        OWNER_ID,
        AGENT_ID,
        TALK,
        `${index}`,
        `${index}`,
        `ask-${index}`,
        at,
      );
    connection
      .prepare(
        `INSERT INTO runs (id, owner_id, agent_id, thread_id, session_id, trigger_id, revision,
          status, created_at, updated_at)
        VALUES (?, ?, ?, ?, 'session', ?, 1, 'completed', ?, ?)`,
      )
      .run(`run-${index}`, OWNER_ID, AGENT_ID, TALK, `trigger-${index}`, at, at);
    for (const [offset, role] of ["owner", "agent"].entries())
      connection
        .prepare(
          `INSERT INTO thread_messages (id, owner_id, agent_id, thread_id, revision, sequence,
            role, content_ref, classification, committed_at, run_id)
          VALUES (?, ?, ?, ?, 0, ?, ?, ?, 'private', ?, ?)`,
        )
        .run(
          `${role}-${index}`,
          OWNER_ID,
          AGENT_ID,
          TALK,
          index * 2 - 1 + offset,
          role,
          `${role === "owner" ? "ask" : "answer"}-${index}`,
          at,
          `run-${index}`,
        );
  });
}

const sealed = (ref: string, text: string) =>
  ({
    ref,
    dataClassification: "private",
    contentType: "application/json",
    ciphertext: Buffer.from(text),
    encryption: { algorithm: "fixture", keyRef: "fixture-key" },
    contentDigest: `sha256:${ref}`,
    createdAt: NOW,
  }) as unknown as PayloadRecord;

function remove(...rounds: readonly number[]) {
  const deletionId = `deletion-${rounds.join("-")}`;
  const messageIds = rounds.map((round) => `owner-${round}`);
  sql((connection) => {
    const store = new ChatDeletionStore(connection);
    const { bundle, digest } = store.collect({
      ...SCOPE,
      messageIds,
      memories: NO_MEMORY_CHANGES,
      files: NO_FILE_CHANGES,
    });
    bundles.set(deletionId, bundle);
    store.trash({
      ...SCOPE,
      memories: NO_MEMORY_CHANGES,
      files: NO_FILE_CHANGES,
      messageIds,
      deletionId,
      digest,
      bundle: sealed(`bundle-${deletionId}`, bundle),
      emptyPayload: sealed("deleted-content", ""),
      requestedAt: NOW,
      purgeAt: "2026-12-29T03:00:00.000Z",
      authority: AUTHORITY,
      forgetMemories: true,
      deleteFiles: true,
      memoryCount: 0,
      fileCount: 0,
    });
  });
  return deletionId;
}

function putBack(deletionId: string) {
  const bundle = bundles.get(deletionId);
  if (bundle === undefined) throw new Error(deletionId);
  sql((connection) =>
    new ChatDeletionStore(connection).restore({
      ...SCOPE,
      deletionId,
      bundle,
      authority: AUTHORITY,
      settledAt: NOW,
    }),
  );
}

const due = (activeWithinDays?: number) =>
  episodes.dueSegments({
    ...SCOPE,
    limit: 10,
    ...(activeWithinDays === undefined ? {} : { activeWithinDays }),
  });

const words = (segment: EpisodeSegment) => segment.lines.map(({ text }) => text).join("");

async function summarizeAll(activeWithinDays?: number) {
  const written: string[] = [];
  for (let pass = 0; pass < 10; pass += 1) {
    const segments = await due(activeWithinDays);
    if (segments.length === 0) return written;
    for (const segment of segments) {
      written.push(words(segment));
      await episodes.summarize(segment, async () => words(segment));
    }
  }
  throw new Error("summaries never settle");
}

async function indexAll() {
  let indexed = 0;
  for (let pass = 0; pass < 10; pass += 1) {
    const count = await turns.indexDue({ ...SCOPE, limit: 50 });
    if (count === 0) return indexed;
    indexed += count;
  }
  throw new Error("index never settles");
}

const summaries = () =>
  sql(
    (connection) =>
      connection
        .prepare(
          `SELECT CAST(p.ciphertext AS TEXT) FROM memory_episodes e
          JOIN payloads p ON p.ref = e.content_ref ORDER BY e.first_sequence`,
        )
        .pluck()
        .all() as string[],
  );

const indexed = () =>
  sql(
    (connection) =>
      connection
        .prepare(
          `SELECT first_sequence || '-' || last_sequence FROM conversation_turns
          ORDER BY first_sequence`,
        )
        .pluck()
        .all() as string[],
  );

beforeEach(async () => {
  stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-chat-deletion-rebuild-"));
  const migrations = await loadBundledMigrations();
  sql((connection) => {
    applyMigrations(connection, migrations);
    connection.prepare("INSERT INTO owners (id, revision) VALUES (?, 0)").run(OWNER_ID);
    connection
      .prepare("INSERT INTO agents (id, owner_id, revision) VALUES (?, ?, 0)")
      .run(AGENT_ID, OWNER_ID);
    connection
      .prepare(
        `INSERT INTO threads (id, owner_id, agent_id, revision, status, created_at, updated_at)
        VALUES (?, ?, ?, 1, 'open', ?, ?)`,
      )
      .run(TALK, OWNER_ID, AGENT_ID, NOW, NOW);
  });
  bundles = new Map();
  for (const [index, [word, day]] of ROUNDS.entries()) addRound(index + 1, word, day);
  repository = await SqliteProductStateRepository.open({
    stateRoot,
    minimumFreeBytes: 0,
    now: () => NOW,
  });
  const shared = {
    threads: repository.threadRepository(),
    readText,
    embedder: null,
    timeZone: fixedTimeZone("Asia/Tokyo"),
    now: () => NOW,
  };
  episodes = new MemoryEpisodeService({
    ...shared,
    store: repository.memoryEpisodes(),
    storeText: async ({ ref, text }) => putText(ref, text),
  });
  turns = new ConversationTurnService({
    ...shared,
    store: repository.conversationTurns(),
    embeddableClassifications: ["private"],
    minimumSimilarity: 0.5,
  });
  await summarizeAll();
  await indexAll();
});

afterEach(async () => {
  await repository.close();
  await rm(stateRoot, { recursive: true });
});

describe("[ADR-0375] working out summaries and search again after a deletion", () => {
  it("rewrites only the day that lost a round, from what is left", async () => {
    expect(summaries()).toEqual(["问一答一问二答二问三答三", "问四答四", "问五答五"]);
    remove(2);
    expect(summaries()).toEqual(["问四答四", "问五答五"]);
    expect(await summarizeAll()).toEqual(["问一答一问三答三"]);
    expect(summaries()).toEqual(["问一答一问三答三", "问四答四", "问五答五"]);
    expect(await indexAll()).toBe(0);
    expect(indexed()).toEqual(["1-2", "5-6", "7-8", "9-10"]);
  });

  it("does nothing more when the whole day is gone", async () => {
    remove(4);
    expect(await summarizeAll()).toEqual([]);
    expect(await indexAll()).toBe(0);
    expect(summaries()).toEqual(["问一答一问二答二问三答三", "问五答五"]);
  });

  it("finds a round again after it is put back, even in a chat that has long been quiet", async () => {
    const deletionId = remove(2);
    await summarizeAll();
    putBack(deletionId);
    expect(await summarizeAll(1)).toEqual(["问一答一问二答二问三答三"]);
    expect(await indexAll()).toBe(1);
    expect(indexed()).toEqual(["1-2", "3-4", "5-6", "7-8", "9-10"]);
  });

  it("puts back a deleted last round without skipping newer messages", async () => {
    const deletionId = remove(5);
    expect(await summarizeAll()).toEqual([]);
    addRound(6, "六", "2026-12-21");
    putBack(deletionId);
    expect(await summarizeAll()).toEqual(["问五答五", "问六答六"]);
    await indexAll();
    expect(indexed()).toEqual(["1-2", "3-4", "5-6", "7-8", "9-10", "11-12"]);
  });

  it("covers every round once after two deletions are put back one after the other", async () => {
    const first = remove(1);
    const second = remove(3);
    expect(await summarizeAll()).toEqual(["问二答二"]);
    putBack(first);
    putBack(second);
    expect(await summarizeAll()).toEqual(["问一答一", "问三答三"]);
    expect(await indexAll()).toBe(2);
    expect(summaries()).toEqual(["问一答一", "问二答二", "问三答三", "问四答四", "问五答五"]);
    expect(sql((c) => c.prepare("SELECT * FROM chat_deletion_rebuilds").all())).toEqual([]);
  });

  it("throws away a summary that was being written while its round was deleted", async () => {
    addRound(6, "六", "2026-12-21");
    addRound(7, "七", "2026-12-21");
    const [segment] = await due();
    if (segment === undefined) throw new Error("segment");
    remove(6);
    await expect(episodes.summarize(segment, async () => words(segment))).rejects.toThrow(
      "messages changed",
    );
    expect(await summarizeAll()).toEqual(["问七答七"]);
    expect(
      sql((c) =>
        c
          .prepare(
            "SELECT ref FROM payloads WHERE lifecycle_state = 'active' AND ciphertext LIKE '%六%'",
          )
          .pluck()
          .all(),
      ),
    ).toEqual([]);
  });
});
