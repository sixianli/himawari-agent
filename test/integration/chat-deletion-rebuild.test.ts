import { copyFile, mkdtemp, rm } from "node:fs/promises";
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
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { BudgetedModel } from "../../apps/agent-service/src/budgeted-model.js";
import { ProductionChatDays } from "../../apps/agent-service/src/production-chat-days.js";
import { ProductionChatDeletionControl } from "../../apps/agent-service/src/production-chat-deletion-control.js";
import { ProductionChatMentions } from "../../apps/agent-service/src/production-chat-mentions.js";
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

let templateRoot: string;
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
  const at = `${day}T${String(index).padStart(2, "0")}:00:00.000Z`;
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

beforeAll(async () => {
  templateRoot = await mkdtemp(path.join(tmpdir(), "himawari-chat-deletion-template-"));
  const migrations = await loadBundledMigrations();
  const connection = openQualifiedDatabase(path.join(templateRoot, "product.sqlite"));
  applyMigrations(connection, migrations);
  connection.close();
});

afterAll(() => rm(templateRoot, { recursive: true }));

beforeEach(async () => {
  stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-chat-deletion-rebuild-"));
  await copyFile(path.join(templateRoot, "product.sqlite"), path.join(stateRoot, "product.sqlite"));
  sql((connection) => {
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

describe("[ADR-0375] finding later rounds about the same thing before deleting", () => {
  const PRESENT = "给妈妈的生日礼物订了一条蓝色羊毛围巾";
  const FOLLOW_UP = "妈妈的生日礼物到了，蓝色羊毛围巾很好看";
  const OTHER = "妈妈的生日蛋糕要不要放水果";

  interface Asked {
    readonly deleted: readonly string[];
    readonly later: readonly { readonly id: string; readonly text: string }[];
  }

  function mentions(
    answer: (asked: Asked) => readonly { readonly id: string; readonly quote: string }[],
  ) {
    const asked: Asked[] = [];
    const finder = new ProductionChatMentions({
      configuration: SCOPE,
      store: repository.chatDeletions(),
      threads: repository.threadRepository(),
      turns,
      readText: (ref) => readText({ ref }),
      model: new BudgetedModel({
        model: {
          estimateMicros: () => 10,
          generate: async ({ prompt }) => {
            const question = JSON.parse(prompt.slice(prompt.lastIndexOf("\n") + 1)) as Asked;
            asked.push(question);
            return { output: JSON.stringify({ mentions: answer(question) }), costMicros: 10 };
          },
        },
        dailyLimitMicros: 1_000,
        timeZone: fixedTimeZone("Asia/Tokyo"),
        now: () => NOW,
      }),
      embedOutsideRun: (_context, operation) => operation(),
      requestTimeoutMs: 1_000,
      newId: () => "mentions",
      clock: { now: () => NOW },
    });
    const control = new ProductionChatDeletionControl({
      configuration: {} as never,
      deletion: {} as never,
      days: new ProductionChatDays({
        configuration: { ownerId: OWNER_ID, agentId: AGENT_ID },
        store: repository.chatDeletions(),
        timeZone: fixedTimeZone("Asia/Tokyo"),
        clock: { now: () => NOW },
      }),
      mentions: finder,
      clock: { now: () => NOW },
    });
    const find = async (...rounds: readonly number[]) => {
      const answer = await control.query({
        type: "chat.deletion.mentions.read",
        kind: "query",
        payload: {
          rounds: {
            threadId: TALK,
            messageIds: rounds.map((round) => `owner-${round}`),
            days: null,
          },
        },
      } as never);
      if (answer.type !== "chat.deletion.mentions.snapshot") throw new Error(answer.type);
      return answer.payload.mentions;
    };
    return { asked, find };
  }

  const idOf = ({ later }: Asked, text: string) =>
    later.find((round) => round.text.includes(text))?.id ?? "missing";

  async function talkAboutPresent() {
    addRound(6, OTHER, "2026-12-20");
    addRound(7, PRESENT, "2026-12-21");
    addRound(8, `${FOLLOW_UP}\n密码是 hunter2-Blue`, "2026-12-21");
    addRound(9, OTHER, "2026-12-21");
    await indexAll();
  }

  it("lists the round the model names, with words that were really said", async () => {
    await talkAboutPresent();
    const { asked, find } = mentions((question) => [
      { id: idOf(question, FOLLOW_UP), quote: "蓝色羊毛围巾很好看" },
    ]);
    expect(await find(7)).toEqual([
      {
        threadId: TALK,
        messageIds: ["owner-8"],
        saidAt: "2026-12-21T08:00:00.000Z",
        quote: "蓝色羊毛围巾很好看",
      },
    ]);
    expect(asked).toHaveLength(1);
    expect(asked[0]?.deleted).toEqual([`问${PRESENT}\n答${PRESENT}`]);
    expect(asked[0]?.later.map(({ text }) => text).sort()).toEqual([
      `问${FOLLOW_UP}\n答${FOLLOW_UP}`,
      `问${OTHER}\n答${OTHER}`,
    ]);
  });

  it("shows the round's own words when the quote was made up, and drops unknown rounds", async () => {
    await talkAboutPresent();
    const { find } = mentions((question) => [
      { id: idOf(question, FOLLOW_UP), quote: "围巾是红色的" },
      { id: "99", quote: PRESENT },
    ]);
    const found = await find(7);
    expect(found.map(({ messageIds }) => messageIds)).toEqual([["owner-8"]]);
    expect(found[0]?.quote.startsWith(`问${FOLLOW_UP}`)).toBe(true);
  });

  it("lists nothing when the model finds nothing, and asks nothing when nothing came later", async () => {
    await talkAboutPresent();
    const { asked, find } = mentions(() => []);
    expect(await find(7)).toEqual([]);
    expect(await find(9)).toEqual([]);
    expect(asked).toHaveLength(1);
  });

  it("asks the model only once when the same rounds are looked up again", async () => {
    await talkAboutPresent();
    const { asked, find } = mentions((question) => [
      { id: idOf(question, FOLLOW_UP), quote: "蓝色羊毛围巾很好看" },
    ]);
    const [first, second] = await Promise.all([find(7), find(7)]);
    expect(first).toHaveLength(1);
    expect(second).toEqual(first);
    expect(await find(7)).toEqual(first);
    expect(asked).toHaveLength(1);
  });

  it("asks about every chosen round when they do not fit in one question", async () => {
    const chosen = [10, 11, 12, 13, 14, 15, 16, 17];
    for (const round of chosen)
      addRound(round, `第 ${round} 件礼物${"很长".repeat(500)}`, "2026-12-20");
    addRound(18, "礼物都到了", "2026-12-20");
    await indexAll();
    const { asked, find } = mentions((question) => [
      { id: idOf(question, "礼物都到了"), quote: "礼物都到了" },
    ]);
    expect((await find(...chosen)).map(({ messageIds }) => messageIds)).toEqual([["owner-18"]]);
    const said = asked.flatMap(({ deleted }) => deleted);
    expect(asked.length).toBeGreaterThan(1);
    expect(chosen.every((round) => said.some((text) => text.includes(`第 ${round} 件`)))).toBe(
      true,
    );
  });
});
