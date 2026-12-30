import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  citedRecalledTurns,
  fixedTimeZone,
  RECALL_CITATION_CLOSE,
  RECALL_CITATION_OPEN,
  RECALL_CITATION_SEPARATOR,
  type RuntimeRequest,
  type RuntimeToolInvocation,
  splitRecallCitations,
} from "@himawari-agent/application";
import {
  createAgentId,
  createOwnerId,
  createThreadId,
  type ThreadId,
} from "@himawari-agent/domain";
import {
  ConversationTurnService,
  conversationRecallText,
  type Embedder,
  indexTerms,
  MemoryEpisodeService,
  RECALL_CANDIDATES,
  recalledTokens,
} from "@himawari-agent/memory-engine";
import {
  openQualifiedDatabase,
  SqliteProductStateRepository,
} from "@himawari-agent/persistence-sqlite";
import { openMigratedDatabase } from "@himawari-agent/persistence-sqlite/test-support";
import {
  CONVERSATION_RECALL_HEADER,
  CONVERSATION_RECALL_UNFINISHED,
} from "@himawari-agent/prompt-catalog";
import { DeterministicPayloadProtector } from "@himawari-agent/testing";
import { afterEach, describe, expect, it } from "vitest";
import type { MemoryModelCall } from "../../apps/agent-service/src/memory-model-call.ts";
import { ProductionConversationRecall } from "../../apps/agent-service/src/production-conversation-recall.ts";
import {
  ConversationToolInputError,
  ProductionConversationTools,
  toolResultCharacters,
} from "../../apps/agent-service/src/production-conversation-tools.ts";
import { ProductionMemoryEpisodes } from "../../apps/agent-service/src/production-memory-episodes.ts";
import { useSqliteContractExecution } from "./sqlite-contract-execution.fixture.ts";

const OWNER_ID = createOwnerId("owner-conversation-turns");
const AGENT_ID = createAgentId("agent-conversation-turns");
const TALK = createThreadId("thread-conversation-turns-talk");
const OTHER = createThreadId("thread-conversation-turns-other");
const THINK = createThreadId("thread-conversation-turns-think");
const BOOKS = createThreadId("thread-conversation-turns-books");
const NOW = createThreadId("thread-conversation-turns-now");
const POTTERY = createThreadId("thread-conversation-turns-pottery");
const DIMENSIONS = 16;
const RECALL_DIMENSIONS = 256;
const ALL = ["public", "private", "sensitive"] as const;
const HEADER_TOKENS = recalledTokens(CONVERSATION_RECALL_HEADER.text);
const CONVERSATION_RECALL_BUDGET_PROBE = HEADER_TOKENS + 26;
const ROOM_FOR_TWO_TURNS = HEADER_TOKENS + 135;
const ROOM_FOR_ONE_TURN = HEADER_TOKENS + 100;

type Row = readonly [
  ThreadId,
  number,
  "owner" | "agent" | "system",
  string,
  string,
  string,
  string?,
];

const FIRST_ROWS: readonly Row[] = [
  [TALK, 1, "owner", "private", "2026-11-20T03:00:00.000Z", "下周三下午两点有一场电商公司的面试"],
  [TALK, 2, "agent", "private", "2026-11-20T03:00:05.000Z", "记下了，祝面试顺利。"],
  [TALK, 3, "owner", "private", "2026-11-21T01:00:00.000Z", "帮我查一下明天横滨的天气"],
  [TALK, 4, "agent", "private", "2026-11-21T01:00:04.000Z", "明天横滨晴，最高十五度。"],
  [TALK, 5, "system", "private", "2026-11-21T01:00:05.000Z", "运行环境说明"],
  [OTHER, 1, "owner", "private", "2026-11-22T02:00:00.000Z", "周末想去驹泽公园跑步"],
  [OTHER, 2, "agent", "restricted", "2026-11-22T02:00:03.000Z", "受限内容"],
  [THINK, 1, "owner", "private", "2026-11-22T04:00:00.000Z", "后台想一想里提到的驹泽公园"],
];

class TermEmbedder implements Embedder {
  readonly model = "fixture-term-embedding";
  readonly dimensions: number;
  fail = false;

  constructor(dimensions = DIMENSIONS) {
    this.dimensions = dimensions;
  }

  embedQuery(query: string): Promise<Float32Array> {
    return this.embed(query);
  }

  embedDocument(text: string): Promise<Float32Array> {
    return this.embed(text);
  }

  async embed(text: string): Promise<Float32Array> {
    if (this.fail) throw new Error("fixture embedding outage");
    const vector = new Float32Array(this.dimensions);
    for (const term of indexTerms(text)) {
      let hash = 0;
      for (const character of term) hash = (hash * 31 + (character.codePointAt(0) ?? 0)) >>> 0;
      vector[hash % this.dimensions] = (vector[hash % this.dimensions] ?? 0) + 1;
    }
    const norm = Math.hypot(...vector) || 1;
    return vector.map((value) => value / norm);
  }
}

describe.each(["worker", "direct"] as const)("conversation turns through %s", (execution) => {
  useSqliteContractExecution(execution);
  const directories: string[] = [];

  afterEach(async () => {
    await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
  });

  async function fixture(dimensions = DIMENSIONS) {
    const stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-conversation-turns-"));
    directories.push(stateRoot);
    const file = path.join(stateRoot, "product.sqlite");
    const database = await openMigratedDatabase(file);
    database.prepare("INSERT INTO owners (id, revision) VALUES (?, 0)").run(OWNER_ID);
    database
      .prepare("INSERT INTO agents (id, owner_id, revision) VALUES (?, ?, 0)")
      .run(AGENT_ID, OWNER_ID);
    for (const thread of [TALK, OTHER, THINK, BOOKS, NOW, POTTERY])
      database
        .prepare(
          `INSERT INTO threads (id, owner_id, agent_id, revision, status, created_at, updated_at)
          VALUES (?, ?, ?, 1, 'open', ?, ?)`,
        )
        .run(thread, OWNER_ID, AGENT_ID, "2026-11-20T00:00:00.000Z", "2026-11-20T00:00:00.000Z");
    database.prepare("UPDATE threads SET origin = 'think' WHERE id = ?").run(THINK);
    database.close();
    const texts = new Map<string, string>();
    const sql = <T>(work: (connection: ReturnType<typeof openQualifiedDatabase>) => T): T => {
      const connection = openQualifiedDatabase(file);
      try {
        return work(connection);
      } finally {
        connection.close();
      }
    };
    const add = (rows: readonly Row[]) =>
      sql((connection) => {
        for (const [thread, sequence, role, classification, committedAt, text, id] of rows) {
          const ref = `payload-${thread}-${sequence}`;
          texts.set(ref, text);
          connection
            .prepare(
              `INSERT INTO payloads (
                ref, owner_id, agent_id, classification, storage_kind, ciphertext, content_digest,
                encryption_algorithm, key_ref, lifecycle_state, created_at, content_type
              ) VALUES (?, ?, ?, ?, 'sqlite_blob', X'00', ?, 'fixture', 'fixture-key',
                'active', ?, 'text/plain')`,
            )
            .run(ref, OWNER_ID, AGENT_ID, classification, `sha256:${ref}`, committedAt);
          connection
            .prepare(
              `INSERT INTO thread_messages (
                id, owner_id, agent_id, thread_id, revision, sequence, role, content_ref,
                classification, committed_at
              ) VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?, ?)`,
            )
            .run(
              id ?? `message-${thread}-${sequence}`,
              OWNER_ID,
              AGENT_ID,
              thread,
              sequence,
              role,
              ref,
              classification,
              committedAt,
            );
        }
      });
    add(FIRST_ROWS);
    const repository = await SqliteProductStateRepository.open({
      stateRoot,
      minimumFreeBytes: 0,
      now: () => "2026-11-24T00:00:00.000Z",
    });
    const embedder = new TermEmbedder(dimensions);
    const unreadable = new Set<string>();
    const failures: unknown[] = [];
    const service = new ConversationTurnService({
      store: repository.conversationTurns(),
      threads: repository.threadRepository(),
      readTexts: async ({ refs }) =>
        Promise.allSettled(
          refs.map(async (ref) => {
            if (unreadable.has(ref)) throw new Error("fixture payload read failure");
            return texts.get(ref);
          }),
        ),
      embedder,
      onIndexFailure: (error) => failures.push(error),
      embeddableClassifications: ["public", "private", "sensitive"],
      minimumSimilarity: 0.5,
      timeZone: fixedTimeZone("Asia/Tokyo"),
      now: () => "2026-11-24T00:00:00.000Z",
    });
    const scope = { ownerId: OWNER_ID, agentId: AGENT_ID };
    const search = (query: string, extra: Partial<Parameters<typeof service.search>[0]> = {}) =>
      service.search({
        ...scope,
        query,
        from: null,
        to: null,
        excludeThreadId: null,
        allowedClassifications: [...ALL],
        limit: 10,
        ...extra,
      });
    const turnRows = () =>
      sql(
        (connection) =>
          connection
            .prepare(
              `SELECT thread_id AS threadId, first_sequence AS firstSequence,
                last_sequence AS lastSequence, day, classification,
                embedding_model IS NOT NULL AS embedded
              FROM conversation_turns ORDER BY thread_id, first_sequence`,
            )
            .all() as {
            threadId: string;
            firstSequence: number;
            lastSequence: number;
            day: string;
            classification: string;
            embedded: number;
          }[],
      );
    return {
      repository,
      service,
      embedder,
      add,
      sql,
      search,
      scope,
      turnRows,
      texts,
      unreadable,
      failures,
    };
  }

  it("[ADR-0286] indexes one row per turn and finds the turn's original words", async () => {
    const resource = await fixture();
    try {
      expect(await resource.service.indexDue({ ...resource.scope, limit: 50 })).toBe(3);
      expect(resource.turnRows()).toEqual([
        {
          threadId: OTHER,
          firstSequence: 1,
          lastSequence: 2,
          day: "2026-11-22",
          classification: "private",
          embedded: 1,
        },
        {
          threadId: TALK,
          firstSequence: 1,
          lastSequence: 2,
          day: "2026-11-20",
          classification: "private",
          embedded: 1,
        },
        {
          threadId: TALK,
          firstSequence: 3,
          lastSequence: 5,
          day: "2026-11-21",
          classification: "private",
          embedded: 1,
        },
      ]);
      expect(await resource.service.indexDue({ ...resource.scope, limit: 50 })).toBe(0);
      const hits = await resource.search("电商公司面试");
      expect(hits[0]?.turn.threadId).toBe(TALK);
      expect(hits[0]?.turn.firstSequence).toBe(1);
      expect(hits[0]?.lines.map(({ role, text }) => [role, text])).toEqual([
        ["owner", "下周三下午两点有一场电商公司的面试"],
        ["agent", "记下了，祝面试顺利。"],
      ]);
      const weather = await resource.search("横滨天气");
      expect(weather[0]?.lines.map(({ text }) => text)).toEqual([
        "帮我查一下明天横滨的天气",
        "明天横滨晴，最高十五度。",
      ]);
      const park = await resource.search("驹泽公园");
      expect(park.map(({ turn }) => turn.threadId)).toEqual([OTHER]);
      expect(park[0]?.lines.map(({ text }) => text)).toEqual(["周末想去驹泽公园跑步"]);
    } finally {
      await resource.repository.close();
    }
  });

  it("[ADR-0286] finds nothing for an unrelated question, and honours dates and the excluded thread", async () => {
    const resource = await fixture();
    try {
      await resource.service.indexDue({ ...resource.scope, limit: 50 });
      resource.embedder.fail = true;
      expect(await resource.search("护照号码")).toEqual([]);
      expect(
        await resource.search("面试", {
          from: "2026-11-21T00:00:00.000Z",
          to: "2026-11-23T00:00:00.000Z",
        }),
      ).toEqual([]);
      expect(await resource.search("面试", { excludeThreadId: TALK })).toEqual([]);
      expect((await resource.search("面试")).map(({ turn }) => turn.threadId)).toEqual([TALK]);
    } finally {
      await resource.repository.close();
    }
  });

  it("[ADR-0286] re-indexes the last turn when the reply grows and starts a new turn for the next owner message", async () => {
    const resource = await fixture();
    try {
      await resource.service.indexDue({ ...resource.scope, limit: 50 });
      resource.add([
        [TALK, 6, "agent", "private", "2026-11-21T01:00:09.000Z", "要不要带伞？不用。"],
        [TALK, 7, "owner", "sensitive", "2026-11-23T01:00:00.000Z", "最近血压有点高"],
      ]);
      expect(await resource.service.indexDue({ ...resource.scope, limit: 50 })).toBe(2);
      expect(
        resource
          .turnRows()
          .filter(({ threadId }) => threadId === TALK)
          .map(({ firstSequence, lastSequence, classification }) => [
            firstSequence,
            lastSequence,
            classification,
          ]),
      ).toEqual([
        [1, 2, "private"],
        [3, 6, "private"],
        [7, 7, "private"],
      ]);
      expect((await resource.search("带伞"))[0]?.turn.firstSequence).toBe(3);
      expect(
        (await resource.search("血压", { allowedClassifications: ["private"] })).map(
          ({ turn }) => turn.firstSequence,
        ),
      ).toContain(7);
      expect((await resource.search("血压"))[0]?.turn.dataClassification).toBe("private");
    } finally {
      await resource.repository.close();
    }
  });

  it("[ADR-0286] embeds later when the embedding service was down", async () => {
    const resource = await fixture();
    try {
      resource.embedder.fail = true;
      await resource.service.indexDue({ ...resource.scope, limit: 50 });
      expect(resource.turnRows().every(({ embedded }) => embedded === 0)).toBe(true);
      expect((await resource.search("面试"))[0]?.turn.threadId).toBe(TALK);
      resource.embedder.fail = false;
      expect(await resource.service.backfillEmbeddings({ ...resource.scope, limit: 10 })).toBe(3);
      expect(resource.turnRows().every(({ embedded }) => embedded === 1)).toBe(true);
      expect(await resource.service.backfillEmbeddings({ ...resource.scope, limit: 10 })).toBe(0);
    } finally {
      await resource.repository.close();
    }
  });

  it("[ADR-0286] hides a trashed conversation, shows it again when restored, and drops it on deletion", async () => {
    const resource = await fixture();
    try {
      await resource.service.indexDue({ ...resource.scope, limit: 50 });
      resource.embedder.fail = true;
      resource.sql((connection) =>
        connection
          .prepare("UPDATE threads SET status = 'trashed', trashed_at = ? WHERE id = ?")
          .run("2026-11-24T00:00:00.000Z", TALK),
      );
      expect(await resource.search("面试")).toEqual([]);
      expect(
        await resource.service.window({
          ...resource.scope,
          threadId: TALK,
          fromSequence: 1,
          direction: "later",
          maximumCharacters: 1000,
        }),
      ).toBeUndefined();
      resource.sql((connection) =>
        connection
          .prepare("UPDATE threads SET status = 'open', trashed_at = NULL WHERE id = ?")
          .run(TALK),
      );
      expect((await resource.search("面试")).map(({ turn }) => turn.threadId)).toEqual([TALK]);
      resource.sql((connection) => {
        connection.prepare("DELETE FROM thread_messages WHERE thread_id = ?").run(TALK);
        connection.prepare("DELETE FROM threads WHERE id = ?").run(TALK);
      });
      expect(resource.turnRows().map(({ threadId }) => threadId)).toEqual([OTHER]);
      expect(await resource.search("面试")).toEqual([]);
    } finally {
      await resource.repository.close();
    }
  });

  it("[ADR-0286] opens a conversation page by page in both directions and never opens a think thread", async () => {
    const resource = await fixture();
    try {
      const open = (fromSequence: number, direction: "later" | "earlier", maximumCharacters = 30) =>
        resource.service.window({
          ...resource.scope,
          threadId: TALK,
          fromSequence,
          direction,
          maximumCharacters,
        });
      const first = await open(1, "later");
      expect(first?.lines.map(({ sequence }) => sequence)).toEqual([1, 2]);
      expect(first?.earlierFrom).toBeNull();
      expect(first?.laterFrom).toBe(3);
      const second = await open(3, "later");
      expect(second?.lines.map(({ sequence }) => sequence)).toEqual([3, 4]);
      expect(second?.earlierFrom).toBe(2);
      expect(second?.laterFrom).toBeNull();
      const back = await open(4, "earlier");
      expect(back?.lines.map(({ sequence }) => sequence)).toEqual([3, 4]);
      expect(back?.earlierFrom).toBe(2);
      const all = await open(1, "later", 10_000);
      expect(all?.lines.map(({ sequence }) => sequence)).toEqual([1, 2, 3, 4]);
      expect(all?.laterFrom).toBeNull();
      expect(
        await resource.service.window({
          ...resource.scope,
          threadId: THINK,
          fromSequence: 1,
          direction: "later",
          maximumCharacters: 1000,
        }),
      ).toBeUndefined();
    } finally {
      await resource.repository.close();
    }
  });

  it("[ADR-0286] indexes turns after each owner run inside the embedding admission, one slot per turn", async () => {
    const resource = await fixture();
    try {
      const payloads = resource.repository.payloadStore(OWNER_ID, AGENT_ID);
      const protector = new DeterministicPayloadProtector();
      const episodes = new MemoryEpisodeService({
        store: resource.repository.memoryEpisodes(),
        threads: resource.repository.threadRepository(),
        readText: async ({ ref }) => resource.texts.get(ref),
        storeText: async (input) => {
          await payloads.put(
            await protector.protect({
              ownerId: input.ownerId,
              agentId: input.agentId,
              ref: input.ref,
              contentType: "text/plain",
              dataClassification: input.dataClassification,
              plaintext: new TextEncoder().encode(input.text),
              createdAt: input.createdAt,
            }),
          );
        },
        embedder: null,
        now: () => "2026-11-24T00:00:00.000Z",
        timeZone: fixedTimeZone("Asia/Tokyo"),
      });
      const admitted: { slot: string; dataClassification: string }[] = [];
      const failures: unknown[] = [];
      const calls: MemoryModelCall[] = [];
      const production = new ProductionMemoryEpisodes({
        service: episodes,
        turns: resource.service,
        threads: resource.repository.threadRepository(),
        payloads,
        protector,
        store: resource.repository.memoryChangeBatches(),
        clock: { now: () => "2026-11-24T00:00:00.000Z" },
        assertActive: async () => {},
        claimant: () => "lease:conversation-turns",
        generate: async (_request, _prompt, _purpose, call) => {
          calls.push(call);
          return "当天聊了面试和天气。";
        },
        embedWithin: (request, slot, operation) => {
          admitted.push({ slot, dataClassification: request.dataClassification });
          return operation();
        },
        onFailure: (error) => failures.push(error),
      });
      const request = {
        ownerId: OWNER_ID,
        agentId: AGENT_ID,
        runId: "run-conversation-turns",
        threadId: TALK,
        dataClassification: "private",
      } as unknown as RuntimeRequest;
      await production.runDue(request);
      expect(failures).toEqual([]);
      expect(
        resource.turnRows().map(({ threadId, firstSequence }) => [threadId, firstSequence]),
      ).toEqual([
        [OTHER, 1],
        [TALK, 1],
        [TALK, 3],
      ]);
      const [call] = calls;
      expect(call?.job).toBe("episode-summary");
      const judged = async (answer: string) => call?.check(answer);
      await expect(judged("当天聊了面试和天气。")).resolves.toBeUndefined();
      await expect(judged("```markdown\n```")).rejects.toThrow("MEMORY_EPISODE_SUMMARY_EMPTY");
      const turnSlots = admitted.filter(({ slot }) => slot.startsWith("conversation-turn-"));
      expect(turnSlots.map(({ slot }) => slot)).toEqual([
        "conversation-turn-1:run-conversation-turns",
        "conversation-turn-2:run-conversation-turns",
        "conversation-turn-3:run-conversation-turns",
      ]);
      expect(turnSlots.every(({ dataClassification }) => dataClassification === "private")).toBe(
        true,
      );
    } finally {
      await resource.repository.close();
    }
  });

  it("[ADR-0286] never sends a turn whose level the embedder may not see, and leaves it out of the backfill", async () => {
    const resource = await fixture();
    try {
      const narrow = new ConversationTurnService({
        store: resource.repository.conversationTurns(),
        threads: resource.repository.threadRepository(),
        readTexts: async ({ refs }) =>
          Promise.allSettled(refs.map(async (ref) => resource.texts.get(ref))),
        embedder: resource.embedder,
        embeddableClassifications: ["public"],
        minimumSimilarity: 0.5,
        timeZone: fixedTimeZone("Asia/Tokyo"),
        now: () => "2026-11-24T00:00:00.000Z",
      });
      const sent: string[] = [];
      const within = <T>(dataClassification: string, operation: () => Promise<T>) => {
        sent.push(dataClassification);
        return operation();
      };
      expect(await narrow.indexDue({ ...resource.scope, limit: 50, within })).toBe(3);
      expect(sent).toEqual([]);
      expect(resource.turnRows().every(({ embedded }) => embedded === 0)).toBe(true);
      expect(await narrow.backfillEmbeddings({ ...resource.scope, limit: 50, within })).toBe(0);
      expect(sent).toEqual([]);
      expect(
        (
          await narrow.search({
            ...resource.scope,
            query: "电商公司面试",
            from: null,
            to: null,
            excludeThreadId: null,
            allowedClassifications: [...ALL],
            limit: 10,
            within,
          })
        )[0]?.turn.threadId,
      ).toBe(TALK);
      expect(sent).toEqual([]);
      expect((await resource.search("电商公司面试"))[0]?.turn.threadId).toBe(TALK);
    } finally {
      await resource.repository.close();
    }
  });
  it("[ADR-0286] indexes a turn longer than one read page to its end and does not repeat it", async () => {
    const resource = await fixture();
    try {
      const LONG = createThreadId("thread-conversation-turns-long");
      resource.sql((connection) =>
        connection
          .prepare(
            `INSERT INTO threads (id, owner_id, agent_id, revision, status, created_at, updated_at)
            VALUES (?, ?, ?, 1, 'open', ?, ?)`,
          )
          .run(LONG, OWNER_ID, AGENT_ID, "2026-11-20T00:00:00.000Z", "2026-11-20T00:00:00.000Z"),
      );
      const rows: Row[] = [[LONG, 1, "owner", "private", "2026-11-23T00:00:00.000Z", "开始长任务"]];
      for (let sequence = 2; sequence <= 251; sequence += 1)
        rows.push([
          LONG,
          sequence,
          "agent",
          "private",
          new Date(Date.parse("2026-11-23T00:00:00.000Z") + sequence * 1000).toISOString(),
          sequence === 251 ? "长任务最后一步是检查驼鸟报告" : `进度 ${sequence}`,
        ]);
      resource.add(rows);
      await resource.service.indexDue({ ...resource.scope, limit: 50 });
      expect(
        resource
          .turnRows()
          .filter(({ threadId }) => threadId === LONG)
          .map(({ firstSequence, lastSequence }) => [firstSequence, lastSequence]),
      ).toEqual([[1, 251]]);
      expect(await resource.service.indexDue({ ...resource.scope, limit: 50 })).toBe(0);
      expect((await resource.search("驼鸟报告"))[0]?.turn.threadId).toBe(LONG);
    } finally {
      await resource.repository.close();
    }
  });

  it("[ADR-0286] moves past a long indexed turn to the turns after it when they fill the next read page", async () => {
    const resource = await fixture();
    try {
      const LONG = createThreadId("thread-conversation-turns-long-then-more");
      resource.sql((connection) =>
        connection
          .prepare(
            `INSERT INTO threads (id, owner_id, agent_id, revision, status, created_at, updated_at)
            VALUES (?, ?, ?, 1, 'open', ?, ?)`,
          )
          .run(LONG, OWNER_ID, AGENT_ID, "2026-11-20T00:00:00.000Z", "2026-11-20T00:00:00.000Z"),
      );
      const at = (sequence: number) =>
        new Date(Date.parse("2026-11-23T00:00:00.000Z") + sequence * 1000).toISOString();
      const first: Row[] = [[LONG, 1, "owner", "private", at(1), "开始长任务"]];
      for (let sequence = 2; sequence <= 251; sequence += 1)
        first.push([LONG, sequence, "agent", "private", at(sequence), `进度 ${sequence}`]);
      resource.add(first);
      await resource.service.indexDue({ ...resource.scope, limit: 50 });
      const later: Row[] = [[LONG, 252, "owner", "private", at(252), "再查一下海豹账单"]];
      for (let sequence = 253; sequence <= 420; sequence += 1)
        later.push([LONG, sequence, "agent", "private", at(sequence), `核对 ${sequence}`]);
      later.push([LONG, 421, "owner", "private", at(421), "最后问企鹅行程"]);
      later.push([LONG, 422, "agent", "private", at(422), "企鹅行程已经订好"]);
      resource.add(later);
      await resource.service.indexDue({ ...resource.scope, limit: 50 });
      expect(
        resource
          .turnRows()
          .filter(({ threadId }) => threadId === LONG)
          .map(({ firstSequence, lastSequence }) => [firstSequence, lastSequence]),
      ).toEqual([
        [1, 251],
        [252, 420],
        [421, 422],
      ]);
      expect(await resource.service.indexDue({ ...resource.scope, limit: 50 })).toBe(0);
      expect((await resource.search("海豹账单"))[0]?.turn.firstSequence).toBe(252);
    } finally {
      await resource.repository.close();
    }
  });

  it("[ADR-0286] does not record a turn whose words could not be read, reports it, and indexes it once they can be", async () => {
    const resource = await fixture();
    try {
      resource.unreadable.add(`payload-${TALK}-1`);
      await resource.service.indexDue({ ...resource.scope, limit: 50 });
      expect(resource.failures).toHaveLength(1);
      expect(resource.turnRows().map(({ threadId }) => threadId)).toEqual([OTHER]);
      resource.unreadable.clear();
      expect(await resource.service.indexDue({ ...resource.scope, limit: 50 })).toBe(2);
      expect(
        (await resource.search("电商公司面试"))[0]?.lines.map(({ sequence }) => sequence),
      ).toEqual([1, 2]);
    } finally {
      await resource.repository.close();
    }
  });

  it("[ADR-0286] keeps the newer turn when an older index or vector arrives late", async () => {
    const resource = await fixture();
    try {
      await resource.service.indexDue({ ...resource.scope, limit: 50 });
      const store = resource.repository.conversationTurns();
      const base = {
        id: `turn:${TALK}:3`,
        ownerId: OWNER_ID,
        agentId: AGENT_ID,
        threadId: TALK,
        day: "2026-11-21",
        firstSequence: 3,
        dataClassification: "private" as const,
        startedAt: "2026-11-21T01:00:00.000Z",
        indexedAt: "2026-11-24T00:00:00.000Z",
        terms: ["横滨"],
        embedding: null,
      };
      await store.upsert({
        ...base,
        lastSequence: 4,
        messageCount: 2,
        endedAt: "2026-11-21T01:00:04.000Z",
      });
      expect(
        resource
          .turnRows()
          .filter(({ threadId, firstSequence }) => threadId === TALK && firstSequence === 3)
          .map(({ lastSequence, embedded }) => [lastSequence, embedded]),
      ).toEqual([[5, 1]]);
      await store.upsert({
        ...base,
        lastSequence: 5,
        messageCount: 3,
        endedAt: "2026-11-21T01:00:05.000Z",
      });
      await store.attachEmbedding({
        turnId: base.id,
        lastSequence: 4,
        embedding: {
          model: resource.embedder.model,
          dimensions: DIMENSIONS,
          vector: new Float32Array(DIMENSIONS).fill(1),
        },
      });
      expect(
        resource
          .turnRows()
          .filter(({ threadId, firstSequence }) => threadId === TALK && firstSequence === 3)
          .map(({ lastSequence, embedded }) => [lastSequence, embedded]),
      ).toEqual([[5, 0]]);
    } finally {
      await resource.repository.close();
    }
  });

  it("[ADR-0286] reports the span of days with conversation for the memory list, only at levels the reader may see and only for conversations conversation_search can find, folding old sensitive turns to private (ADR 0331)", async () => {
    const resource = await fixture();
    try {
      const store = resource.repository.conversationTurns();
      const scope = { ownerId: OWNER_ID, agentId: AGENT_ID };
      expect(await store.span({ ...scope, allowedClassifications: ALL })).toBeUndefined();
      await resource.service.indexDue({ ...resource.scope, limit: 50 });
      expect(await store.span({ ...scope, allowedClassifications: ALL })).toEqual({
        dataClassification: "private",
        firstDay: "2026-11-20",
        lastDay: "2026-11-22",
        days: 3,
        months: [{ month: "2026-11", days: 3 }],
      });
      expect(await store.span({ ...scope, allowedClassifications: ["public"] })).toBeUndefined();
      resource.sql((connection) =>
        connection.prepare("UPDATE conversation_turns SET classification = 'sensitive'").run(),
      );
      expect(await store.span({ ...scope, allowedClassifications: ALL })).toMatchObject({
        dataClassification: "private",
      });
      const listed = await store.listUnembedded({
        ...scope,
        model: "model-not-used-yet",
        dimensions: 3,
        classifications: ALL,
        limit: 50,
      });
      expect(listed.length).toBeGreaterThan(0);
      expect(new Set(listed.map(({ dataClassification }) => dataClassification))).toEqual(
        new Set(["private"]),
      );
      expect(
        await store.span({
          ownerId: OWNER_ID,
          agentId: createAgentId("agent-conversation-turns-other"),
          allowedClassifications: ALL,
        }),
      ).toBeUndefined();
      resource.sql((connection) =>
        connection
          .prepare("UPDATE threads SET status = 'trashed', trashed_at = ? WHERE id = ?")
          .run("2026-11-24T00:00:00.000Z", OTHER),
      );
      expect(await store.span({ ...scope, allowedClassifications: ALL })).toEqual({
        dataClassification: "private",
        firstDay: "2026-11-20",
        lastDay: "2026-11-21",
        days: 2,
        months: [{ month: "2026-11", days: 2 }],
      });
    } finally {
      await resource.repository.close();
    }
  });

  it("[ADR-0286] leaves turns of a trashed conversation out of the vector backfill so others still get vectors", async () => {
    const resource = await fixture();
    try {
      resource.embedder.fail = true;
      await resource.service.indexDue({ ...resource.scope, limit: 50 });
      resource.embedder.fail = false;
      resource.sql((connection) =>
        connection
          .prepare("UPDATE threads SET status = 'trashed', trashed_at = ? WHERE id = ?")
          .run("2026-11-24T00:00:00.000Z", OTHER),
      );
      expect(await resource.service.backfillEmbeddings({ ...resource.scope, limit: 1 })).toBe(1);
      expect(await resource.service.backfillEmbeddings({ ...resource.scope, limit: 1 })).toBe(1);
      expect(await resource.service.backfillEmbeddings({ ...resource.scope, limit: 1 })).toBe(0);
      expect(resource.turnRows().map(({ threadId, embedded }) => [threadId, embedded])).toEqual([
        [OTHER, 0],
        [TALK, 1],
        [TALK, 1],
      ]);
    } finally {
      await resource.repository.close();
    }
  });

  function conversationTools(
    resource: Awaited<ReturnType<typeof fixture>>,
    pageCharacters = 20_000,
  ) {
    const slots: string[] = [];
    const tools = new ProductionConversationTools({
      ownerId: OWNER_ID,
      agentId: AGENT_ID,
      turns: resource.service,
      pageCharacters,
      embedWithin: (_invocation, slot, operation) => {
        slots.push(slot);
        return operation();
      },
      timeZone: fixedTimeZone("Asia/Tokyo"),
    });
    const call = (
      capabilityRef: "conversation.search" | "conversation.open",
      args: Record<string, unknown>,
      threadId: ThreadId = createThreadId("thread-conversation-turns-current"),
    ) =>
      tools.run({
        runId: "run-conversation-tools",
        toolCallId: "call-conversation-tools",
        capabilityRef,
        arguments: args,
        dataClassification: "private",
        context: { threadId },
      } as unknown as RuntimeToolInvocation);
    return { call, slots };
  }

  it("[I-261225-f0qx] shows which past words were an option Himawari wrote and the owner only tapped", async () => {
    const said = "把日语语法应用的数据导出来发我";
    const { resource, ask } = await recallFixture(20_000, [
      [TALK, 11, "agent", "private", "2026-11-23T01:00:00.000Z", "数据你想怎么给我？"],
      [
        TALK,
        12,
        "owner",
        "private",
        "2026-11-23T01:00:05.000Z",
        said,
        "message:option:export-grammar",
      ],
      [TALK, 13, "agent", "private", "2026-11-23T01:00:09.000Z", "好，等你发来。"],
      [TALK, 14, "owner", "private", "2026-11-23T01:00:12.000Z", `我自己打的：${said}`],
    ]);
    try {
      const { call } = conversationTools(resource);
      const opened = await call("conversation.open", { conversationId: TALK, sequence: 11 });
      const spoken = (lines: unknown) =>
        (lines as { speaker: string; text: string }[]).map(({ speaker, text }) => [speaker, text]);
      expect(spoken(opened.output["lines"])).toEqual([
        ["你", "数据你想怎么给我？"],
        ["用户点了你给的选项", said],
        ["你", "好，等你发来。"],
        ["用户", `我自己打的：${said}`],
      ]);
      const found = await call("conversation.search", { query: "日语语法应用的数据导出" });
      const lines = (found.output["turns"] as { lines: unknown[] }[]).flatMap(
        ({ lines: shown }) => shown,
      );
      expect(spoken(lines)).toContainEqual(["用户点了你给的选项", said]);
      expect((await ask("日语语法应用的数据导出来了吗", /日语/u))?.text).toContain(
        `用户点了你给的选项：${said}`,
      );
    } finally {
      await resource.repository.close();
    }
  });

  it("[ADR-0286] lets the model search past talk by meaning and date and returns who said what on which day", async () => {
    const resource = await fixture();
    try {
      await resource.service.indexDue({ ...resource.scope, limit: 50 });
      const { call, slots } = conversationTools(resource);
      const found = await call("conversation.search", { query: "电商公司面试" });
      const turns = found.output["turns"] as {
        conversationId: string;
        sequence: number;
        day: string;
        lines: { message?: string; speaker: string; text: string; sequence: number }[];
      }[];
      expect(turns[0]).toMatchObject({ conversationId: TALK, sequence: 1, day: "2026-11-20" });
      expect(turns[0]?.lines.map(({ speaker, text }) => [speaker, text])).toEqual([
        ["用户", "下周三下午两点有一场电商公司的面试"],
        ["你", "记下了，祝面试顺利。"],
      ]);
      expect(turns[0]?.lines.map(({ message }) => message)).toEqual([
        "message-thread-conversation-turns-talk-1",
        undefined,
      ]);
      expect(found.output["nextPage"]).toBeUndefined();
      expect(found.output["note"]).toBeUndefined();
      expect(found.contentClassification).toBe("private");
      expect(slots).toEqual(["conversation-search"]);
      const dated = await call("conversation.search", {
        query: "面试",
        from: "2026-11-21",
        to: "2026-11-22",
      });
      expect(
        (dated.output["turns"] as { day: string }[]).every(
          ({ day }) => day >= "2026-11-21" && day <= "2026-11-22",
        ),
      ).toBe(true);
      expect(
        (dated.output["turns"] as { lines: { text: string }[] }[]).some(({ lines }) =>
          lines.some(({ text }) => text.includes("电商公司")),
        ),
      ).toBe(false);
      const none = await call("conversation.search", { query: "量子计算机的散热方案" });
      expect(none.output["turns"]).toEqual([]);
      expect(String(none.output["note"])).toContain("不要编造");
    } finally {
      await resource.repository.close();
    }
  });

  it("[ADR-0286] pages search and open results by the page budget, counting every field the model sees", async () => {
    const resource = await fixture();
    try {
      resource.add([
        [TALK, 6, "owner", "private", "2026-11-23T01:00:00.000Z", "面试那天穿什么"],
        [TALK, 7, "agent", "private", "2026-11-23T01:00:05.000Z", `面试${"正装".repeat(400)}`],
        [TALK, 8, "owner", "private", "2026-11-23T02:00:00.000Z", "面试后要写感谢信吗"],
        [TALK, 9, "agent", "private", "2026-11-23T02:00:05.000Z", `面试${"感谢".repeat(20)}`],
        [TALK, 10, "agent", "private", "2026-11-23T02:00:06.000Z", `面试${"邮件".repeat(20)}`],
        [TALK, 11, "agent", "private", "2026-11-23T02:00:07.000Z", `面试${"当天".repeat(20)}`],
      ]);
      await resource.service.indexDue({ ...resource.scope, limit: 50 });
      const { call } = conversationTools(resource, 460);
      type Turn = {
        sequence: number;
        truncated?: boolean;
        lines: { text: string; truncated?: boolean }[];
      };
      const pages: Turn[][] = [];
      for (let page = 1; ; page += 1) {
        const result = await call("conversation.search", { query: "面试", page });
        expect([...JSON.stringify(result.output)].length).toBeLessThanOrEqual(460);
        pages.push(result.output["turns"] as Turn[]);
        if (result.output["nextPage"] === undefined) break;
        expect(result.output["nextPage"]).toBe(page + 1);
      }
      expect(pages.length).toBeGreaterThan(1);
      for (const turns of pages) expect(turns.length).toBeGreaterThan(0);
      const turns = pages.flat();
      expect(new Set(turns.map(({ sequence }) => sequence)).size).toBe(turns.length);
      const long = turns
        .flatMap(({ lines }) => lines)
        .find(({ text }) => text.startsWith("面试正装"));
      expect(long?.truncated).toBe(true);
      expect(long?.text.endsWith("…")).toBe(true);
      const crowded = turns.find(({ lines }) =>
        lines.some(({ text }) => text.startsWith("面试后要写感谢信吗")),
      );
      expect(crowded?.truncated).toBe(true);
      expect(crowded?.lines.some(({ text }) => text.startsWith("面试当天"))).toBe(false);
      const beyond = await call("conversation.search", { query: "面试", page: 9 });
      expect(beyond.output["turns"]).toEqual([]);
      expect(String(beyond.output["note"])).toContain("这不代表没有找到");
      expect(String(beyond.output["note"])).not.toContain("不要编造");
      const seen: number[] = [];
      for (let sequence: number | null = 1; sequence !== null; ) {
        const opened = await call("conversation.open", { conversationId: TALK, sequence });
        expect([...JSON.stringify(opened.output)].length).toBeLessThanOrEqual(460);
        const lines = opened.output["lines"] as { sequence: number }[];
        if (lines.length === 0) break;
        seen.push(...lines.map((line) => line.sequence));
        sequence = opened.output["laterFrom"] as number | null;
      }
      expect(seen).toEqual([...new Set(seen)].sort((a, b) => a - b));
      expect(seen.slice(-6)).toEqual([6, 7, 8, 9, 10, 11]);
      const back: number[] = [];
      for (let sequence: number | null = 11; sequence !== null; ) {
        const opened = await call("conversation.open", {
          conversationId: TALK,
          sequence,
          direction: "earlier",
        });
        expect([...JSON.stringify(opened.output)].length).toBeLessThanOrEqual(460);
        const lines = opened.output["lines"] as { sequence: number }[];
        back.unshift(...lines.map((line) => line.sequence));
        sequence = opened.output["earlierFrom"] as number | null;
      }
      expect(back).toEqual(seen);
    } finally {
      await resource.repository.close();
    }
  });

  it("[ADR-0286] opens a past conversation around a position, refuses a trashed or think one, and rejects bad input", async () => {
    const resource = await fixture();
    try {
      resource.add([
        [TALK, 6, "owner", "sensitive", "2026-11-23T01:00:00.000Z", "我的体检报告说血压偏高"],
        [TALK, 7, "agent", "sensitive", "2026-11-23T01:00:05.000Z", "记得少吃盐。"],
      ]);
      const { call } = conversationTools(resource);
      const later = await call("conversation.open", { conversationId: TALK, sequence: 3 });
      expect(later.output["found"]).toBe(true);
      expect(
        (later.output["lines"] as { sequence: number }[]).map(({ sequence }) => sequence),
      ).toEqual([3, 4, 6, 7]);
      expect(later.contentClassification).toBe("private");
      const earlier = await call("conversation.open", {
        conversationId: TALK,
        sequence: 2,
        direction: "earlier",
      });
      expect(
        (earlier.output["lines"] as { sequence: number }[]).map(({ sequence }) => sequence),
      ).toEqual([1, 2]);
      expect(earlier.contentClassification).toBe("private");
      const think = await call("conversation.open", { conversationId: THINK, sequence: 1 });
      expect(think.output).toMatchObject({ found: false });
      expect(think.output["lines"]).toBeUndefined();
      resource.sql((connection) =>
        connection
          .prepare("UPDATE threads SET status = 'trashed', trashed_at = ? WHERE id = ?")
          .run("2026-11-24T00:00:00.000Z", TALK),
      );
      const trashed = await call("conversation.open", { conversationId: TALK, sequence: 1 });
      expect(trashed.output).toMatchObject({ found: false });
      expect(String(trashed.output["note"])).toContain("不要猜");
      for (const [capability, args] of [
        ["conversation.search", { query: "  " }],
        ["conversation.search", { query: "面试", from: "2026-11-31" }],
        ["conversation.search", { query: "面试", from: "2026-11-22", to: "2026-11-20" }],
        ["conversation.search", { query: "面试", page: 0 }],
        ["conversation.search", { query: "面试", limit: 3 }],
        ["conversation.open", { conversationId: TALK, sequence: 0 }],
        ["conversation.open", { conversationId: TALK, sequence: 1, direction: "up" }],
        ["conversation.open", { conversationId: TALK, sequence: 1, direction: null }],
        ["conversation.open", { conversationId: "", sequence: 1 }],
      ] as const)
        await expect(call(capability, args)).rejects.toBeInstanceOf(ConversationToolInputError);
    } finally {
      await resource.repository.close();
    }
  });

  async function recallFixture(maximumTokens = 9_000, extra: readonly Row[] = []) {
    const resource = await fixture(RECALL_DIMENSIONS);
    resource.add(extra);
    resource.add([
      [BOOKS, 1, "owner", "private", "2026-11-18T10:00:00.000Z", "推荐一本好看的科幻小说"],
      [
        BOOKS,
        2,
        "agent",
        "private",
        "2026-11-18T10:00:06.000Z",
        "推荐你读刘慈欣的《三体》，第一部讲红岸基地，节奏很快。",
      ],
    ]);
    await resource.service.indexDue({ ...resource.scope, limit: 50 });
    const payloads = resource.repository.payloadStore(OWNER_ID, AGENT_ID);
    const protector = new DeterministicPayloadProtector();
    const slots: string[] = [];
    const failures: unknown[] = [];
    const recall = new ProductionConversationRecall({
      turns: resource.service,
      payloads,
      protector,
      embedWithin: (context, operation) => {
        slots.push(`${context.slot}:${context.skipWhenSlow === true ? "skip" : "retry"}`);
        return operation();
      },
      embedOutsideRun: (_context, operation) => {
        slots.push("outside a run");
        return operation();
      },
      maximumTokens,
      providerRequestMs: 30_000,
      timeZone: fixedTimeZone("Asia/Tokyo"),
      now: () => "2026-11-24T00:00:00.000Z",
      onFailure: (error) => failures.push(error),
    });
    let asked = 0;
    const ask = async (
      question: string,
      needed: RegExp,
      {
        threadId = NOW,
        threadInContextSince = null,
        complete = true,
      }: {
        readonly threadId?: ThreadId;
        readonly threadInContextSince?: string | null;
        readonly complete?: boolean;
      } = {},
    ) => {
      asked += 1;
      const queryRef = `payload-recall-query-${asked}`;
      await payloads.put(
        await protector.protect({
          ownerId: OWNER_ID,
          agentId: AGENT_ID,
          ref: queryRef,
          contentType: "text/plain",
          dataClassification: "private",
          plaintext: new TextEncoder().encode(question),
          createdAt: "2026-11-24T00:00:00.000Z",
        }),
      );
      const conversations = await recall.find({
        ownerId: OWNER_ID,
        agentId: AGENT_ID,
        runId: `run-recall-${asked}` as never,
        threadId,
        threadInContextSince,
        queryRef,
        dataClassification: "private",
        executionLease: { fencingToken: 1 } as never,
      });
      if (!conversations) throw new Error("Expected the old conversations to be searched");
      const chosen = conversations.turns.filter(({ lines }) =>
        lines.some(({ text }) => needed.test(text)),
      );
      const found = await conversations.attach(
        new Set(chosen.map(({ id }) => id)),
        complete && conversations.complete,
      );
      if (!found) return undefined;
      const payload = await payloads.get(found.payloadRef);
      if (!payload) throw new Error("Expected the recalled text to be stored");
      return {
        ...found,
        text: new TextDecoder().decode(await protector.unprotect({ payload })),
      };
    };
    return { resource, recall, payloads, protector, ask, slots, failures };
  }

  it("[ADR-0428-D10] finds the same old conversations before the round exists as the round itself finds", async () => {
    const { resource, recall, payloads, protector, slots, failures } = await recallFixture();
    try {
      const question = "电商公司的面试";
      await payloads.put(
        await protector.protect({
          ownerId: OWNER_ID,
          agentId: AGENT_ID,
          ref: "payload-asked-ahead",
          contentType: "text/plain",
          dataClassification: "private",
          plaintext: new TextEncoder().encode(question),
          createdAt: "2026-11-24T00:00:00.000Z",
        }),
      );
      const sentence = {
        ownerId: OWNER_ID,
        agentId: AGENT_ID,
        runId: "run-asked-ahead" as never,
        threadId: NOW,
        threadInContextSince: null,
        queryText: question,
        dataClassification: "private" as const,
      };
      const ahead = await recall.find({
        ...sentence,
        queryRef: "",
        signal: new AbortController().signal,
      });
      const aheadSlots = slots.splice(0);
      const inTheRound = await recall.find({
        ...sentence,
        queryRef: "payload-asked-ahead",
        executionLease: { fencingToken: 1 } as never,
      });
      expect(ahead?.turns.length).toBeGreaterThan(0);
      expect(ahead?.turns).toEqual(inTheRound?.turns);
      expect(new Set(aheadSlots)).toEqual(new Set(["outside a run"]));
      expect(slots).not.toContain("outside a run");
      expect(failures).toEqual([]);
      expect(await recall.find({ ...sentence, queryRef: "payload-asked-ahead" })).toBeUndefined();
    } finally {
      await resource.repository.close();
    }
  });

  it("[I-261222-tysi] hands back a batch of stored texts in the order asked, and nothing for one that is missing, deleted or someone else's", async () => {
    const resource = await fixture();
    try {
      const payloads = resource.repository.payloadStore(OWNER_ID, AGENT_ID);
      const batch = resource.repository.payloadBatch(OWNER_ID, AGENT_ID);
      const protector = new DeterministicPayloadProtector();
      for (const ref of ["batch-a", "batch-b", "batch-c"])
        await payloads.put(
          await protector.protect({
            ownerId: OWNER_ID,
            agentId: AGENT_ID,
            ref,
            contentType: "text/plain",
            dataClassification: "private",
            plaintext: new TextEncoder().encode(`原话 ${ref}`),
            createdAt: "2026-11-24T00:00:00.000Z",
          }),
        );
      await payloads.delete("batch-b");
      const refs = ["batch-c", "batch-missing", "batch-b", "batch-a", "batch-c"];
      const found = await batch.getMany(refs);
      expect(found.map((payload) => payload?.ref)).toEqual([
        "batch-c",
        undefined,
        undefined,
        "batch-a",
        "batch-c",
      ]);
      expect(found[3]).toEqual(await payloads.get("batch-a"));
      const [first] = found;
      if (!first) throw new Error("Expected the stored text");
      expect(new TextDecoder().decode(await protector.unprotect({ payload: first }))).toBe(
        "原话 batch-c",
      );
      const stranger = resource.repository.payloadBatch(
        createOwnerId("owner-conversation-turns-stranger"),
        AGENT_ID,
      );
      expect(await stranger.getMany(["batch-a"])).toEqual([undefined]);
      await expect(
        batch.getMany(Array.from({ length: 1001 }, () => "batch-a")),
      ).rejects.toMatchObject({ code: "PORT_INVALID_OPERATION" });
    } finally {
      await resource.repository.close();
    }
  });

  it("[I-261222-tysi] reads forty old turns in a handful of trips instead of one trip per message", async () => {
    const resource = await fixture();
    try {
      const turns = 40;
      resource.add(
        Array.from({ length: turns }, (_, index): Row[] => {
          const at = new Date(Date.parse("2026-10-01T00:00:00.000Z") + index * 60_000);
          return [
            [BOOKS, index * 2 + 1, "owner", "private", at.toISOString(), "想看科幻小说"],
            [BOOKS, index * 2 + 2, "agent", "private", at.toISOString(), `科幻小说 ${index}`],
          ];
        }).flat(),
      );
      await resource.service.indexDue({ ...resource.scope, limit: 100 });
      const trips = { spans: 0, texts: 0, single: 0 };
      const read: string[] = [];
      const threads = resource.repository.threadRepository();
      const service = new ConversationTurnService({
        store: resource.repository.conversationTurns(),
        threads: {
          read: threads.read,
          listMessages: (...input) => {
            trips.single += 1;
            return threads.listMessages(...input);
          },
          listMessageSpans: (query) => {
            trips.spans += 1;
            return threads.listMessageSpans(query);
          },
        },
        readTexts: ({ refs }) => {
          trips.texts += 1;
          read.push(...refs);
          return Promise.allSettled(refs.map(async (ref) => resource.texts.get(ref)));
        },
        embedder: resource.embedder,
        embeddableClassifications: ["public", "private", "sensitive"],
        minimumSimilarity: 0.5,
        timeZone: fixedTimeZone("Asia/Tokyo"),
        now: () => "2026-11-24T00:00:00.000Z",
      });
      const reachable = {
        ...resource.scope,
        excludeThreadId: NOW,
        allowedClassifications: [...ALL],
      };
      const candidates = await service.candidates({ ...reachable, query: "科幻小说", limit: 100 });
      expect(candidates.complete).toBe(true);
      const hits = await service.withNeighbours(candidates.hits, reachable);
      expect(
        hits.filter(({ lines }) => lines.some(({ text }) => text === "想看科幻小说")),
      ).toHaveLength(turns);
      const middle = hits.find(({ turn }) => turn.firstSequence === 21);
      expect(middle?.lines.map(({ sequence }) => sequence)).toEqual([21, 22]);
      expect(middle?.before?.map(({ sequence }) => sequence)).toEqual([19, 20]);
      expect(middle?.after?.map(({ sequence }) => sequence)).toEqual([23, 24]);
      expect(trips.single).toBe(0);
      expect(trips.spans + trips.texts).toBeLessThanOrEqual(8);
      expect(read).toHaveLength(new Set(read).size);
    } finally {
      await resource.repository.close();
    }
  });

  it("[自动原话] brings back what Himawari itself recommended in an old conversation, with day, conversation and sequence", async () => {
    const { resource, ask, slots, failures } = await recallFixture();
    try {
      const found = await ask("你上次推荐的那本科幻小说叫什么", /科幻/u);
      expect(failures).toEqual([]);
      expect(
        found?.turns.map(({ conversationId, sequence, day }) => [conversationId, sequence, day]),
      ).toEqual([[BOOKS, 1, "2026-11-18"]]);
      expect(found?.turns[0]?.preview).toBe("推荐一本好看的科幻小说");
      expect(found?.text.split("\n")).toEqual([
        CONVERSATION_RECALL_HEADER.text,
        "",
        `[2026-11-18 对话编号 ${BOOKS} 序号 1]`,
        "用户：推荐一本好看的科幻小说",
        "你：推荐你读刘慈欣的《三体》，第一部讲红岸基地，节奏很快。",
      ]);
      expect(slots).toEqual(["context-conversation-recall:v1:skip"]);
    } finally {
      await resource.repository.close();
    }
  });

  it("[自动原话] REVERSE: brings nothing when no old conversation is needed, or for the conversation the owner is in", async () => {
    const { resource, ask, failures } = await recallFixture();
    try {
      expect(await ask("好的", /没有一段用得上/u)).toBeUndefined();
      expect(
        await ask("你上次推荐的那本科幻小说叫什么", /科幻/u, { threadId: BOOKS }),
      ).toBeUndefined();
      expect(failures).toEqual([]);
    } finally {
      await resource.repository.close();
    }
  });

  it("[自动原话] in the one main conversation, brings back its own early words once they were compacted out, and REVERSE never repeats words still in context", async () => {
    const { resource, ask, failures } = await recallFixture();
    try {
      const compacted = await ask("你上次推荐的那本科幻小说叫什么", /科幻/u, {
        threadId: BOOKS,
        threadInContextSince: "2026-11-20T00:00:00.000Z",
      });
      expect(
        compacted?.turns.map(({ conversationId, sequence }) => [conversationId, sequence]),
      ).toEqual([[BOOKS, 1]]);
      expect(
        await ask("你上次推荐的那本科幻小说叫什么", /科幻/u, {
          threadId: BOOKS,
          threadInContextSince: "2026-11-17T00:00:00.000Z",
        }),
      ).toBeUndefined();
      expect(failures).toEqual([]);
    } finally {
      await resource.repository.close();
    }
  });

  const POTTERY_ROWS: readonly Row[] = [
    [POTTERY, 1, "owner", "private", "2026-11-08T03:00:00.000Z", "周末带孩子去陶艺工作室做陶艺"],
    [POTTERY, 2, "agent", "private", "2026-11-08T03:00:05.000Z", "听起来很好玩"],
    [POTTERY, 3, "agent", "private", "2026-11-13T23:00:00.000Z", "上周六的陶艺课孩子还想再去吗？"],
    [POTTERY, 4, "owner", "private", "2026-11-14T01:00:00.000Z", "想去，上次捏的狗脸杯子还在桌上"],
    [POTTERY, 5, "agent", "private", "2026-11-14T01:00:05.000Z", "太可爱了"],
    [POTTERY, 6, "owner", "private", "2026-11-15T01:00:00.000Z", "晚饭吃什么好"],
    [POTTERY, 7, "agent", "private", "2026-11-15T01:00:05.000Z", "咖喱饭不错"],
  ];

  it("[自动原话] brings the next turn along with the matched one, marks each line said on another day with its own day, and REVERSE leaves out the turn after that", async () => {
    const { resource, ask, failures } = await recallFixture(9_000, POTTERY_ROWS);
    try {
      const found = await ask("周末带孩子去陶艺工作室做陶艺", /做陶艺/u);
      expect(failures).toEqual([]);
      expect(
        found?.turns.map(({ conversationId, sequence }) => [conversationId, sequence]),
      ).toEqual([[POTTERY, 1]]);
      expect(found?.turns[0]?.preview).toBe("周末带孩子去陶艺工作室做陶艺");
      expect(found?.text.split("\n")).toEqual([
        CONVERSATION_RECALL_HEADER.text,
        "",
        `[2026-11-08 对话编号 ${POTTERY} 序号 1]`,
        "用户：周末带孩子去陶艺工作室做陶艺",
        "你：听起来很好玩",
        "（2026-11-14）你：上周六的陶艺课孩子还想再去吗？",
        "（2026-11-14）用户：想去，上次捏的狗脸杯子还在桌上",
        "（2026-11-14）你：太可爱了",
      ]);
      expect(found?.text).not.toContain("咖喱饭");
    } finally {
      await resource.repository.close();
    }
  });

  it("[参考了] asks the model to cite the segments it used in the same form the segment heads show, and maps a head that starts at an earlier neighbour back to the matched turn", async () => {
    expect(CONVERSATION_RECALL_HEADER.text).toContain(
      `${RECALL_CITATION_OPEN} abc${RECALL_CITATION_SEPARATOR}5${RECALL_CITATION_CLOSE}`,
    );
    const { resource, ask, failures } = await recallFixture(9_000, POTTERY_ROWS);
    try {
      const found = await ask("上次捏的狗脸杯子孩子还想再去吗", /陶艺|狗脸/u);
      expect(failures).toEqual([]);
      expect(found?.turns.map(({ sequence, shownFrom }) => [sequence, shownFrom])).toEqual([
        [1, undefined],
        [4, 1],
      ]);
      expect(found?.text).not.toContain(`对话编号 ${POTTERY} 序号 4]`);
      expect(found?.text).toContain(`[2026-11-08 对话编号 ${POTTERY} 序号 1]`);
      const { answer, cited } = splitRecallCitations(
        `杯子是狗脸的。\n${RECALL_CITATION_OPEN} ${POTTERY}${RECALL_CITATION_SEPARATOR}1${RECALL_CITATION_CLOSE}`,
      );
      expect(answer).toBe("杯子是狗脸的。");
      expect(
        citedRecalledTurns(found?.turns ?? [], cited).map(({ conversationId, sequence }) => [
          conversationId,
          sequence,
        ]),
      ).toEqual([
        [POTTERY, 1],
        [POTTERY, 4],
      ]);
      expect(
        citedRecalledTurns(found?.turns ?? [], [{ conversationId: BOOKS, sequence: 1 }]),
      ).toEqual([]);
    } finally {
      await resource.repository.close();
    }
  });

  it("[自动原话] shows the owner's words and the attached file's name in the preview, never the raw attachment tag", async () => {
    const tag =
      '<file name="スクリーンショット 2026-11-30 15.00.46.png" ref="payload:http:0131bb0c2f6a4d7e9a1b3c5d7e9f0a1b2c3d4e5f6a7b8c9d" bytes="482113" kind="image"/>';
    const { resource, ask, failures } = await recallFixture(20_000, [
      [
        POTTERY,
        1,
        "owner",
        "private",
        "2026-11-08T03:00:00.000Z",
        `周末带孩子去陶艺工作室做陶艺\n\n${tag}`,
      ],
      [POTTERY, 2, "agent", "private", "2026-11-08T03:00:05.000Z", "听起来很好玩"],
    ]);
    try {
      const found = await ask("周末带孩子去陶艺工作室做陶艺", /做陶艺/u);
      expect(failures).toEqual([]);
      expect(found?.turns.map(({ conversationId }) => conversationId)).toEqual([POTTERY]);
      expect(found?.turns[0]?.preview).toBe("周末带孩子去陶艺工作室做陶艺");
      expect(found?.turns[0]?.files).toEqual([
        { name: "スクリーンショット 2026-11-30 15.00.46.png", kind: "image" },
      ]);
      expect(found?.turns[0]?.preview).not.toContain("<file");
      expect(found?.text).toContain(tag);
    } finally {
      await resource.repository.close();
    }
  });

  it("[自动原话] REVERSE: a neighbouring turn still in the model's context is not brought again", async () => {
    const { resource, ask, failures } = await recallFixture(9_000, POTTERY_ROWS);
    try {
      const found = await ask("周末带孩子去陶艺工作室做陶艺", /做陶艺/u, {
        threadId: POTTERY,
        threadInContextSince: "2026-11-14T00:00:00.000Z",
      });
      expect(failures).toEqual([]);
      expect(found?.text).toContain("（2026-11-14）你：上周六的陶艺课孩子还想再去吗？");
      expect(found?.text).not.toContain("狗脸杯子");
    } finally {
      await resource.repository.close();
    }
  });

  it("[自动原话] REVERSE: a neighbouring turn never takes the room of another matched turn, and only fills room left over", async () => {
    const question = "周末带孩子去陶艺工作室做陶艺，再推荐一本好看的科幻小说";
    const both = await recallFixture(ROOM_FOR_TWO_TURNS, POTTERY_ROWS);
    try {
      const found = await both.ask(question, /做陶艺|科幻/u);
      expect(both.failures).toEqual([]);
      expect(recalledTokens(found?.text ?? "")).toBeLessThanOrEqual(ROOM_FOR_TWO_TURNS);
      expect(
        found?.turns.map(({ conversationId, sequence }) => [conversationId, sequence]),
      ).toEqual([
        [POTTERY, 1],
        [BOOKS, 1],
      ]);
      expect(found?.text).toContain("《三体》");
      expect(found?.text).not.toContain("狗脸杯子");
    } finally {
      await both.resource.repository.close();
    }
    const one = await recallFixture(ROOM_FOR_ONE_TURN, POTTERY_ROWS);
    try {
      const found = await one.ask(question, /做陶艺|科幻/u);
      expect(recalledTokens(found?.text ?? "")).toBeLessThanOrEqual(ROOM_FOR_ONE_TURN);
      expect(found?.turns.map(({ conversationId }) => conversationId)).toEqual([POTTERY]);
      expect(found?.text).toContain("（2026-11-14）用户：想去，上次捏的狗脸杯子还在桌上");
    } finally {
      await one.resource.repository.close();
    }
  });

  it("[ADR-0406-D2] counts a long answer by the opening it will show, so the same room holds more old turns, and REVERSE counted whole it holds fewer", async () => {
    const resource = await fixture(RECALL_DIMENSIONS);
    const topic = "周末带孩子去陶艺工作室做陶艺";
    const answer = `${topic}，`.repeat(30);
    resource.add(
      Array.from({ length: 6 }, (_, index): Row[] => {
        const day = `2026-11-${String(index + 1).padStart(2, "0")}`;
        return [
          [POTTERY, index * 2 + 1, "owner", "private", `${day}T03:00:00.000Z`, topic],
          [POTTERY, index * 2 + 2, "agent", "private", `${day}T03:00:05.000Z`, answer],
        ];
      }).flat(),
    );
    try {
      await resource.service.indexDue({ ...resource.scope, limit: 50 });
      const { hits } = await resource.service.candidates({
        ...resource.scope,
        query: topic,
        limit: 6,
        excludeThreadId: null,
        allowedClassifications: [...ALL],
      });
      const heldBy = (maximumTokens: number, answerOpeningTokens?: number) =>
        conversationRecallText(hits, {
          maximumTokens: HEADER_TOKENS + maximumTokens,
          timeZone: fixedTimeZone("Asia/Tokyo"),
          ...(answerOpeningTokens === undefined ? {} : { answerOpeningTokens }),
        })?.turns.length;
      const roomForThreeWhole = 3 * recalledTokens(topic + answer) + 150;
      expect(heldBy(roomForThreeWhole, Number.POSITIVE_INFINITY)).toBe(3);
      expect(heldBy(roomForThreeWhole)).toBe(6);
    } finally {
      await resource.repository.close();
    }
  });

  it("[ADR-0412-D2] offers the closest hundred old conversations with no similarity threshold, so one that shares no words can still be picked", async () => {
    const busy = Array.from({ length: 120 }, (_, index): Row[] => {
      const at = new Date(Date.parse("2026-10-01T00:00:00.000Z") + index * 60_000).toISOString();
      return [
        [POTTERY, index * 2 + 1, "owner", "private", at, `第${index}次说要去爬山`],
        [POTTERY, index * 2 + 2, "agent", "private", at, "好"],
      ];
    }).flat();
    const { resource, ask, failures } = await recallFixture(9_000);
    try {
      const reach = {
        ...resource.scope,
        excludeThreadId: null,
        allowedClassifications: [...ALL],
        limit: RECALL_CANDIDATES,
      };
      const few = await resource.service.candidates({ ...reach, query: "周末去哪爬山" });
      expect(few.hits.map(({ turn }) => turn.threadId)).toContain(BOOKS);
      expect((await ask("周末去哪爬山", /三体/u))?.text).toContain("《三体》");
      resource.add(busy);
      await resource.service.indexDue({ ...resource.scope, limit: 200 });
      const many = await resource.service.candidates({ ...reach, query: "周末去哪爬山" });
      expect(many.hits).toHaveLength(100);
      expect(many.hits.map(({ turn }) => turn.threadId)).not.toContain(BOOKS);
      expect(failures).toEqual([]);
    } finally {
      await resource.repository.close();
    }
  });

  it("[ADR-0412-D4] writes that the old conversations were not all looked through, with whatever was picked, and REVERSE says nothing of the kind when they were", async () => {
    const { resource, ask, failures } = await recallFixture();
    try {
      const part = await ask("你上次推荐的那本科幻小说叫什么", /科幻/u, { complete: false });
      expect(part?.text.split("\n\n").slice(0, 2)).toEqual([
        CONVERSATION_RECALL_HEADER.text,
        CONVERSATION_RECALL_UNFINISHED.text,
      ]);
      expect(part?.text).toContain("《三体》");
      const whole = await ask("你上次推荐的那本科幻小说叫什么", /科幻/u);
      expect(whole?.text).not.toContain(CONVERSATION_RECALL_UNFINISHED.text);
      resource.embedder.fail = true;
      const none = await ask("你上次推荐的那本科幻小说叫什么", /科幻/u);
      expect(none?.text).toBe(CONVERSATION_RECALL_UNFINISHED.text);
      expect(none?.turns).toEqual([]);
      expect(failures).toEqual([]);
    } finally {
      await resource.repository.close();
    }
  });

  it("[自动原话] keeps the recalled words within the token budget worked out from the model window", async () => {
    const { resource, ask } = await recallFixture(CONVERSATION_RECALL_BUDGET_PROBE);
    try {
      const found = await ask("你上次推荐的那本科幻小说叫什么", /科幻/u);
      expect(recalledTokens(found?.text ?? "")).toBeLessThanOrEqual(
        CONVERSATION_RECALL_BUDGET_PROBE,
      );
      expect(found?.text).toContain(`[2026-11-18 对话编号 ${BOOKS} 序号 1]\n用户：推荐`);
      expect(found?.text).not.toContain("《三体》");
      expect(found?.text.endsWith("…")).toBe(true);
    } finally {
      await resource.repository.close();
    }
  });
});

describe("conversation tool page budget", () => {
  it("[ADR-0286] gives each tool result two percent of the model window and never less than a small page", () => {
    expect(toolResultCharacters(1_000_000, 0.02)).toBe(20_000);
    expect(toolResultCharacters(128_000, 0.02)).toBe(2_560);
    expect(toolResultCharacters(undefined, 0.02)).toBe(2_000);
    expect(toolResultCharacters(10_000, 0.02)).toBe(2_000);
  });
});
