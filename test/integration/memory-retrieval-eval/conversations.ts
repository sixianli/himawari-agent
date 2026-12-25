import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  fixedTimeZone,
  type RecallPickPort,
  type RecallTalkLine,
} from "@himawari-agent/application";
import { createAgentId, createOwnerId, createThreadId } from "@himawari-agent/domain";
import { ConversationTurnService, RECALL_CANDIDATES } from "@himawari-agent/memory-engine";
import {
  openQualifiedDatabase,
  SqliteProductStateRepository,
} from "@himawari-agent/persistence-sqlite";
import { copyMigratedDatabase } from "@himawari-agent/persistence-sqlite/test-support";
import {
  currentCommit,
  evaluationEmbedder,
  percentile,
  RETRIEVAL_ROUND_SCHEMA,
  type RetrievalEvaluationOptions,
  type RetrievalRound,
} from "./evaluate.ts";
import { type RetrievalOutcome, type RetrievalQuery, retrievalMetrics } from "./metrics.ts";

export const CONVERSATIONS_DATASET = "evals/memory-retrieval/conversations.json";
export const FOLLOW_UPS_DATASET = "evals/memory-retrieval/follow-ups.json";
const COUNTED_RANKS = 5;

interface ConversationQuery extends RetrievalQuery {
  readonly before?: readonly RecallTalkLine[];
}

interface ConversationDataset {
  readonly today: string;
  readonly turns: readonly {
    readonly id: string;
    readonly owner: string;
    readonly agent: string;
  }[];
  readonly queries: readonly ConversationQuery[];
}

const OWNER_ID = createOwnerId("owner-conversation-recall-eval");
const AGENT_ID = createAgentId("agent-conversation-recall-eval");
const THREAD_ID = createThreadId("thread-conversation-recall-eval");

async function seededRepository(dataset: ConversationDataset, stateRoot: string) {
  const file = path.join(stateRoot, "product.sqlite");
  await copyMigratedDatabase(file);
  const database = openQualifiedDatabase(file);
  const texts = new Map<string, string>();
  const at = dataset.today;
  database.prepare("INSERT INTO owners (id, revision) VALUES (?, 0)").run(OWNER_ID);
  database
    .prepare("INSERT INTO agents (id, owner_id, revision) VALUES (?, ?, 0)")
    .run(AGENT_ID, OWNER_ID);
  database
    .prepare(
      `INSERT INTO threads (id, owner_id, agent_id, revision, status, created_at, updated_at)
      VALUES (?, ?, ?, 1, 'open', ?, ?)`,
    )
    .run(THREAD_ID, OWNER_ID, AGENT_ID, at, at);
  const insertPayload = database.prepare(
    `INSERT INTO payloads (
      ref, owner_id, agent_id, classification, storage_kind, ciphertext, content_digest,
      encryption_algorithm, key_ref, lifecycle_state, created_at, content_type
    ) VALUES (?, ?, ?, 'private', 'sqlite_blob', X'00', ?, 'fixture', 'fixture-key',
      'active', ?, 'text/plain')`,
  );
  const insertMessage = database.prepare(
    `INSERT INTO thread_messages (
      id, owner_id, agent_id, thread_id, revision, sequence, role, content_ref, classification,
      committed_at
    ) VALUES (?, ?, ?, ?, 0, ?, ?, ?, 'private', ?)`,
  );
  const ids = new Map<number, string>();
  dataset.turns.forEach((turn, index) => {
    ids.set(index * 2 + 1, turn.id);
    for (const [offset, role] of [
      [1, "owner"],
      [2, "agent"],
    ] as const) {
      const sequence = index * 2 + offset;
      const ref = `payload-conversation-${sequence}`;
      texts.set(ref, turn[role]);
      insertPayload.run(ref, OWNER_ID, AGENT_ID, `sha256:${ref}`, at);
      insertMessage.run(
        `message-conversation-${sequence}`,
        OWNER_ID,
        AGENT_ID,
        THREAD_ID,
        sequence,
        role,
        ref,
        at,
      );
    }
  });
  database.close();
  const repository = await SqliteProductStateRepository.open({
    stateRoot,
    databasePath: file,
    minimumFreeBytes: 0,
    now: () => at,
  });
  return { repository, texts, ids };
}

export async function evaluateConversationRecall(
  options: RetrievalEvaluationOptions & {
    readonly pick?: RecallPickPort;
    readonly only?: readonly string[];
  },
): Promise<RetrievalRound> {
  const raw = await readFile(options.datasetPath, "utf8");
  const dataset = JSON.parse(raw) as ConversationDataset;
  const { profile } = options;
  const { embedder, identity, usage, latencies, loadMs, close } = await evaluationEmbedder(options);
  const stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-conversation-recall-eval-"));
  const { repository, texts, ids } = await seededRepository(dataset, stateRoot);
  try {
    const service = new ConversationTurnService({
      store: repository.conversationTurns(),
      threads: repository.threadRepository(),
      readText: async ({ ref }) => texts.get(ref),
      embedder,
      embeddableClassifications: ["public", "private"],
      minimumSimilarity: profile.chatMinimumSimilarity,
      ...(options.queryChunks ? { queryChunkChars: profile.queryChunkChars } : {}),
      timeZone: fixedTimeZone("Asia/Tokyo"),
      now: () => dataset.today,
    });
    let indexed = 0;
    do
      indexed = await service.indexDue({
        ownerId: OWNER_ID,
        agentId: AGENT_ID,
        limit: dataset.turns.length,
      });
    while (indexed > 0);
    const outcomes: RetrievalOutcome[] = [];
    const unanswered: string[] = [];
    const asked = dataset.queries.filter(
      ({ id, expected }) =>
        (options.pick !== undefined || expected.length > 0) && (options.only?.includes(id) ?? true),
    );
    for (const query of asked) {
      const { hits, complete } = await service.candidates({
        ownerId: OWNER_ID,
        agentId: AGENT_ID,
        query: query.text,
        excludeThreadId: null,
        allowedClassifications: ["public", "private"],
        limit: RECALL_CANDIDATES,
      });
      if (!complete) throw new Error(`MEMORY_EVAL_CANDIDATES_INCOMPLETE ${query.id}`);
      const picked = await options.pick?.pick({
        said: query.text,
        before: query.before ?? [],
        memories: [],
        turns: hits.map(({ turn, lines }) => ({
          id: turn.id,
          day: turn.startedAt.slice(0, 10),
          lines: lines.map(({ role, text }) => ({
            from: role === "owner" ? "user" : "himawari",
            text,
          })),
        })),
      });
      if (picked?.complete === false) unanswered.push(query.id);
      outcomes.push({
        query,
        returned: hits
          .filter(({ turn }) => picked?.turns.has(turn.id) ?? true)
          .map(({ turn, score }) => ({ id: ids.get(turn.firstSequence) ?? turn.id, score })),
      });
    }
    if (usage.requests === 0) throw new Error("MEMORY_EVAL_NO_EMBEDDING_REQUESTS");
    return {
      schema: RETRIEVAL_ROUND_SCHEMA,
      recordedAt: new Date().toISOString(),
      commit: currentCommit(path.dirname(options.datasetPath)),
      dataset: options.datasetName,
      datasetSha256: createHash("sha256").update(raw).digest("hex"),
      model: profile.model,
      provider: profile.provider,
      embeddingIdentity: identity,
      queryChunks: options.queryChunks,
      loadMs,
      latencyMs: { median: percentile(latencies, 0.5), p95: percentile(latencies, 0.95) },
      rssMb: Math.round(process.memoryUsage().rss / 1_000_000),
      selectedLimit: COUNTED_RANKS,
      memories: dataset.turns.length,
      queries: asked.length,
      usage,
      runs: [
        {
          minimumSimilarity: 0,
          relevance: null,
          dedupeSameSource: false,
          production: true,
          metrics: retrievalMetrics(outcomes),
        },
      ],
      unanswered,
      questions: outcomes.map(({ query, returned }) => ({
        id: query.id,
        kind: query.kind,
        hit:
          query.expected.length === 0
            ? null
            : returned.slice(0, COUNTED_RANKS).some(({ id }) => query.expected.includes(id)),
        returned: returned.map(({ id, score }) => ({
          id,
          score: Math.round(score * 10_000) / 10_000,
        })),
      })),
    };
  } finally {
    await close();
    await repository.close();
    await rm(stateRoot, { recursive: true, force: true });
  }
}
