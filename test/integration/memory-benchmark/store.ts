import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  DurableMemoryService,
  fixedTimeZone,
  modelVisibleCeiling,
  modelVisibleClassifications,
  OwnerProfileService,
  type RecallPickPort,
  type RuntimeRequest,
} from "@himawari-agent/application";
import { createAgentId, createOwnerId, createRunId, createThreadId } from "@himawari-agent/domain";
import {
  ConversationTurnService,
  conversationRecallText,
  conversationRecallTokens,
  type Embedder,
  HybridMemoryProvider,
  RECALL_CANDIDATES,
} from "@himawari-agent/memory-engine";
import {
  openQualifiedDatabase,
  SqliteProductStateRepository,
} from "@himawari-agent/persistence-sqlite";
import { openMigratedDatabase } from "@himawari-agent/persistence-sqlite/test-support";
import { createReferenceAdapterSet } from "@himawari-agent/testing";
import type { MemoryModelCall } from "../../../apps/agent-service/src/memory-model-call.ts";
import {
  conversationToolDescriptors,
  DEFAULT_TOOL_RESULT_SHARE,
  ProductionConversationTools,
  toolResultCharacters,
} from "../../../apps/agent-service/src/production-conversation-tools.ts";
import {
  DEFAULT_DREAM_SETTINGS,
  ProductionMemoryDream,
} from "../../../apps/agent-service/src/production-memory-dream.ts";
import {
  DEFAULT_MEMORY_WRITE_CHARACTERS,
  DEFAULT_MEMORY_WRITES_PER_RUN,
  ProductionMemoryWriter,
} from "../../../apps/agent-service/src/production-memory-write.ts";
import type { BenchmarkStore } from "./datasets.ts";

export const PRODUCTION_RELATED_MEMORY_LIMIT = 20;
export const BENCHMARK_TIME_ZONE = "UTC";
export const PRODUCTION_CONTEXT_WINDOW = 1_000_000;
const PRODUCTION_RECALL_SIZE = {
  maximumTokens: conversationRecallTokens(PRODUCTION_CONTEXT_WINDOW),
};

export interface ConversationToolOutcome {
  readonly output: Record<string, unknown>;
  readonly sessionIds: readonly string[];
}

export type CaptureModel = (prompt: string, call: MemoryModelCall) => Promise<string>;

export interface RelatedMemory {
  readonly id: string;
  readonly text: string;
  readonly recordedAt: string;
  readonly sessionIds: readonly string[];
}

export interface StoreStatistics {
  readonly turns: number;
  readonly ownerTurns: number;
  readonly captureFailures: number;
  readonly audits: Readonly<Record<string, number>>;
  readonly activeMemories: number;
  readonly indexedTurns: number;
  readonly ingestMs: number;
  readonly indexMs: number;
  readonly phaseMs: Readonly<Record<"search" | "capture" | "model" | "projection", number>>;
}

export interface RecallSize {
  readonly maximumTokens: number;
  readonly answerOpeningTokens?: number;
}

export interface RecalledTurns {
  readonly text: string;
  readonly sessionIds: readonly string[];
}

export interface IngestedStore {
  readonly store: BenchmarkStore;
  readonly statistics: StoreStatistics;
  readonly failures: readonly string[];
  profileText(now: string): Promise<string>;
  related(query: string, now: string): Promise<readonly RelatedMemory[]>;
  recalledTurns(
    query: string,
    now: string,
    pick: RecallPickPort,
    size?: RecallSize,
  ): Promise<RecalledTurns | null>;
  storedSessionIds(): Promise<ReadonlySet<string>>;
  conversationTool(
    name: string,
    args: Record<string, unknown>,
    callId: string,
  ): Promise<ConversationToolOutcome>;
  close(): Promise<void>;
}

export function conversationTools() {
  return conversationToolDescriptors().flatMap((descriptor) =>
    "parameters" in descriptor && "description" in descriptor
      ? [
          {
            type: "function" as const,
            function: {
              name: descriptor.name,
              description: descriptor.description,
              parameters: descriptor.parameters as Record<string, unknown>,
            },
          },
        ]
      : [],
  );
}

const captureTag = (kind: string, value: string) =>
  [...createHash("sha256").update(`${kind}\0${value}`).digest("hex").slice(0, 8)]
    .map((digit) => String.fromCharCode(97 + Number.parseInt(digit, 16)))
    .join("");

function nextDayStart(at: string): string {
  const day = new Date(Date.parse(at));
  return new Date(
    Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate() + 1),
  ).toISOString();
}

function stableErrorCode(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.slice(0, 160);
}

export async function ingestStore(input: {
  readonly store: BenchmarkStore;
  readonly embedder: Embedder;
  readonly minimumSimilarity: number;
  readonly generate: CaptureModel;
  readonly conversationsOnly?: boolean;
  readonly stopIf?: () => Error | undefined;
  readonly onTurn?: (done: number, total: number) => void;
}): Promise<IngestedStore> {
  const { store } = input;
  const started = performance.now();
  const ownerId = createOwnerId("owner-benchmark");
  const agentId = createAgentId("agent-benchmark");
  const threadId = createThreadId("thread-benchmark");
  const first = store.turns[0]?.at ?? new Date(0).toISOString();
  const clock = { value: first };
  const now = () => clock.value;
  const stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-memory-benchmark-"));
  const databasePath = path.join(stateRoot, "product.sqlite");
  const setup = await openMigratedDatabase(databasePath);
  setup.prepare("INSERT INTO owners (id, revision) VALUES (?, 0)").run(ownerId);
  setup
    .prepare("INSERT INTO agents (id, owner_id, revision) VALUES (?, ?, 0)")
    .run(agentId, ownerId);
  setup
    .prepare(
      `INSERT INTO threads (id, owner_id, agent_id, revision, status, created_at, updated_at)
      VALUES (?, ?, ?, 1, 'open', ?, ?)`,
    )
    .run(threadId, ownerId, agentId, first, first);
  setup.close();
  const repository = await SqliteProductStateRepository.open({
    stateRoot,
    minimumFreeBytes: 0,
    now,
  });
  const rows = openQualifiedDatabase(databasePath);
  const insertMessage = rows.prepare(
    `INSERT INTO thread_messages (
      id, owner_id, agent_id, thread_id, revision, sequence, role, content_ref,
      classification, committed_at
    ) VALUES (?, ?, ?, ?, 0, ?, ?, ?, 'private', ?)`,
  );
  const insertTrigger = rows.prepare(
    `INSERT INTO triggers (
      id, owner_id, agent_id, thread_id, idempotency_key, source_type, source_id,
      payload_ref, source_proof_ref, occurred_at
    ) VALUES (?, ?, ?, ?, ?, 'user_message', ?, ?, 'proof', ?)`,
  );
  const insertRun = rows.prepare(
    `INSERT INTO runs (
      id, owner_id, agent_id, thread_id, session_id, trigger_id, revision,
      status, created_at, updated_at
    ) VALUES (?, ?, ?, ?, 'session', ?, 1, 'completed', ?, ?)`,
  );
  const protector = createReferenceAdapterSet().payloadProtector;
  const payloads = repository.payloadStore(ownerId, agentId);
  const textCache = new Map<string, string>();
  const readRef = async (ref: string): Promise<string | undefined> => {
    const cached = textCache.get(ref);
    if (cached !== undefined) return cached;
    const payload = await payloads.get(ref as never);
    if (!payload) return undefined;
    const text = new TextDecoder().decode(await protector.unprotect({ payload }));
    textCache.set(ref, text);
    return text;
  };
  const provider = new HybridMemoryProvider({
    index: repository.memoryIndex(),
    embedder: input.embedder,
    embeddableClassifications: ["public", "private", "sensitive"],
    minimumSimilarity: input.minimumSimilarity,
    now,
  });
  const memory = new DurableMemoryService({
    state: repository.productMemoryState(),
    jobs: repository.memoryProjectionJobs(),
    provider,
    content: {
      readText: async (ref) => {
        const text = await readRef(ref);
        if (text === undefined) throw new Error("BENCH_PAYLOAD_MISSING");
        return text;
      },
    },
    workerId: "memory-benchmark",
    now,
  });
  const sessionOfRef = new Map<string, string>();
  const audits: Record<string, number> = {};
  const failures: string[] = [];
  const allowed = modelVisibleClassifications();
  const search = (query: string) =>
    memory.search({
      ownerId,
      agentId,
      queryRef: "benchmark-query",
      queryText: query,
      policy: { limit: PRODUCTION_RELATED_MEMORY_LIMIT, allowedClassifications: [...allowed] },
    });
  const project = async () => {
    for (let round = 0; round < 20; round += 1)
      if ((await memory.runProjectionBatch(50)).length === 0) return;
  };
  const writer = new ProductionMemoryWriter({
    timeZone: fixedTimeZone(BENCHMARK_TIME_ZONE),
    configuration: { ownerId, agentId },
    memory,
    state: repository.productMemoryState(),
    book: repository.memoryBook(),
    ledger: repository.decisionLedger(),
    threads: repository.threadRepository(),
    payloads,
    protector,
    clock: { now },
    limits: {
      maximumCharacters: DEFAULT_MEMORY_WRITE_CHARACTERS,
      maximumWritesPerRun: DEFAULT_MEMORY_WRITES_PER_RUN,
    },
  });
  const dream = new ProductionMemoryDream({
    settings: () => DEFAULT_DREAM_SETTINGS,
    contextWindow: PRODUCTION_CONTEXT_WINDOW,
    store: repository.memoryChangeBatches(),
    state: repository.productMemoryState(),
    writer,
    externalOrigins: async () => [],
    search: async (_request, query, limit) =>
      (await search(query)).slice(0, limit).map(({ memory: found }) => ({
        productMemoryId: found.id,
      })),
    book: repository.memoryBook(),
    payloads,
    protector,
    clock: { now },
    timeZone: fixedTimeZone(BENCHMARK_TIME_ZONE),
    assertActive: async () => {},
    claimant: () => "lease:memory-benchmark",
    externalTag: async () => captureTag,
    generate: async (_request, prompt, call) => timed("model", () => input.generate(prompt, call)),
    onFailure: (error) => failures.push(stableErrorCode(error)),
  });
  const dreamDue = async (runId: string) => {
    if (input.conversationsOnly) return false;
    const result = await timed("capture", () =>
      dream
        .runDue({
          ownerId,
          agentId,
          runId: createRunId(runId),
          threadId,
          modelRef: "benchmark-dream",
          dataClassification: "private",
        } as unknown as RuntimeRequest)
        .catch((error: unknown) => {
          failures.push(stableErrorCode(error));
          return undefined;
        }),
    );
    if (!result) return false;
    for (const [action, count] of Object.entries(result.written))
      audits[`written_${action}`] = (audits[`written_${action}`] ?? 0) + count;
    for (const [reason, count] of Object.entries(result.skipped))
      audits[`skipped_${reason}`] = (audits[`skipped_${reason}`] ?? 0) + count;
    await timed("projection", project);
    return true;
  };
  let ownerTurns = 0;
  const phaseMs = { search: 0, capture: 0, model: 0, projection: 0 };
  const timed = async <T>(phase: keyof typeof phaseMs, work: () => Promise<T>): Promise<T> => {
    const begun = performance.now();
    try {
      return await work();
    } finally {
      phaseMs[phase] += performance.now() - begun;
    }
  };
  for (const [index, turn] of store.turns.entries()) {
    const stop = input.stopIf?.();
    if (stop) {
      rows.close();
      await repository.close();
      await rm(stateRoot, { recursive: true, force: true });
      throw stop;
    }
    const previous = store.turns[index - 1]?.at;
    if (previous !== undefined && turn.at.slice(0, 10) !== previous.slice(0, 10)) {
      clock.value = nextDayStart(previous);
      while (await dreamDue(`run-dream-day-${index}`));
    }
    clock.value = turn.at;
    const sequence = index + 1;
    const role = turn.speaker === "owner" ? "owner" : "agent";
    const contentRef = `payload-${sequence}`;
    const runId = role === "owner" ? createRunId(`run-${sequence}`) : null;
    await payloads.put(
      await protector.protect({
        ownerId,
        agentId,
        ref: contentRef as never,
        dataClassification: "private",
        contentType: "text/plain",
        plaintext: new TextEncoder().encode(turn.text),
        createdAt: turn.at,
      }),
    );
    textCache.set(contentRef, turn.text);
    sessionOfRef.set(contentRef, turn.sessionId);
    insertMessage.run(
      `message-${sequence}`,
      ownerId,
      agentId,
      threadId,
      sequence,
      role,
      contentRef,
      turn.at,
    );
    if (runId === null) continue;
    ownerTurns += 1;
    insertTrigger.run(
      `trigger-${runId}`,
      ownerId,
      agentId,
      threadId,
      `idempotency-${runId}`,
      `message-${sequence}`,
      contentRef,
      turn.at,
    );
    insertRun.run(runId, ownerId, agentId, threadId, `trigger-${runId}`, turn.at, turn.at);
    await dreamDue(runId);
    input.onTurn?.(index + 1, store.turns.length);
  }
  rows.close();
  clock.value = nextDayStart(store.turns.at(-1)?.at ?? first);
  while (await dreamDue("run-dream-final"));
  const turnIndex = new ConversationTurnService({
    store: repository.conversationTurns(),
    threads: repository.threadRepository(),
    readTexts: ({ refs }) => Promise.allSettled(refs.map(readRef)),
    embedder: input.embedder,
    embeddableClassifications: ["public", "private", "sensitive"],
    minimumSimilarity: input.minimumSimilarity,
    onIndexFailure: (error) => failures.push(`conversation-turn:${stableErrorCode(error)}`),
    onEmbeddingFailure: (error) => failures.push(`conversation-turn:${stableErrorCode(error)}`),
    timeZone: fixedTimeZone(BENCHMARK_TIME_ZONE),
    now,
  });
  const indexStarted = performance.now();
  let indexedTurns = 0;
  for (;;) {
    const indexed = await turnIndex.indexDue({ ownerId, agentId, limit: 100 });
    if (indexed === 0) break;
    indexedTurns += indexed;
  }
  const indexMs = performance.now() - indexStarted;
  const pageCharacters = toolResultCharacters(PRODUCTION_CONTEXT_WINDOW, DEFAULT_TOOL_RESULT_SHARE);
  const conversation = new ProductionConversationTools({
    ownerId,
    agentId,
    turns: turnIndex,
    pageCharacters,
    embedWithin: (_invocation, _slot, operation) => operation(),
    timeZone: fixedTimeZone(BENCHMARK_TIME_ZONE),
  });
  const capabilityOf = new Map(
    conversationToolDescriptors().map(({ name, capabilityRef }) => [name, capabilityRef]),
  );
  const profileTexts = new Map<string, string>();
  const profile = new OwnerProfileService({
    state: repository.productMemoryState(),
    pins: repository.memoryBook(),
    reminders: repository.memoryReminders(),
    readText: (record) => readRef(record.contentRef),
    storeText: async ({ ref, text }) => {
      profileTexts.set(ref, text);
    },
    digest: (text) => createHash("sha256").update(text).digest("hex"),
    timeZone: fixedTimeZone(BENCHMARK_TIME_ZONE),
    ownerName: async () => store.ownerName,
  });
  const active = await repository.productMemoryState().listActive(ownerId, agentId);
  const sessionsOf = (sourceRefs: readonly string[]) => [
    ...new Set(sourceRefs.flatMap((ref) => sessionOfRef.get(ref) ?? [])),
  ];
  return {
    store,
    failures,
    statistics: {
      turns: store.turns.length,
      ownerTurns,
      captureFailures: failures.length,
      audits,
      activeMemories: active.length,
      indexedTurns,
      ingestMs: Math.round(performance.now() - started),
      indexMs: Math.round(indexMs),
      phaseMs: Object.fromEntries(
        Object.entries(phaseMs).map(([phase, ms]) => [phase, Math.round(ms)]),
      ) as StoreStatistics["phaseMs"],
    },
    profileText: async (at) => {
      clock.value = at;
      profileTexts.clear();
      const composed = await profile.compose({
        ownerId,
        agentId,
        maxClassification: modelVisibleCeiling(),
        now: at,
      });
      return composed.blocks
        .map(({ payloadRef }) => profileTexts.get(payloadRef) ?? "")
        .filter((text) => text.length > 0)
        .join("\n\n");
    },
    related: async (query, at) => {
      clock.value = at;
      const found = await search(query);
      return Promise.all(
        found.map(async ({ memory: record }) => ({
          id: record.id,
          text: (await readRef(record.contentRef)) ?? "",
          recordedAt: record.updatedAt,
          sessionIds: sessionsOf(record.sourceRefs),
        })),
      );
    },
    recalledTurns: async (query, at, pick, size = PRODUCTION_RECALL_SIZE) => {
      clock.value = at;
      const reachable = {
        ownerId,
        agentId,
        excludeThreadId: null,
        allowedClassifications: allowed,
      };
      const found = await turnIndex.candidates({ ...reachable, query, limit: RECALL_CANDIDATES });
      const picked = await pick.pick({
        said: query,
        before: [],
        memories: [],
        turns: found.hits.map(({ turn, lines }) => ({
          id: turn.id,
          day: turn.startedAt.slice(0, 10),
          lines: lines.map(({ role, text }) => ({
            from: role === "owner" ? "user" : "himawari",
            text,
          })),
        })),
      });
      if (!found.complete || !picked.complete) throw new Error("BENCH_RECALL_INCOMPLETE");
      const hits = await turnIndex.withNeighbours(
        found.hits.filter(({ turn }) => picked.turns.has(turn.id)),
        reachable,
      );
      const shown = conversationRecallText(hits, {
        ...size,
        timeZone: fixedTimeZone(BENCHMARK_TIME_ZONE),
      });
      if (!shown) return null;
      const sequences = hits
        .filter(({ turn }) =>
          shown.turns.some(
            ({ conversationId, sequence }) =>
              conversationId === turn.threadId && sequence === turn.firstSequence,
          ),
        )
        .flatMap(({ lines }) => lines.map(({ sequence }) => sequence));
      return {
        text: shown.text,
        sessionIds: [
          ...new Set(
            sequences.flatMap((sequence) => sessionOfRef.get(`payload-${sequence}`) ?? []),
          ),
        ],
      };
    },
    storedSessionIds: async () =>
      new Set(
        (await repository.productMemoryState().listActive(ownerId, agentId)).flatMap((record) =>
          sessionsOf(record.sourceRefs),
        ),
      ),
    conversationTool: async (name, args, callId) => {
      const capabilityRef = capabilityOf.get(name);
      if (!capabilityRef) return { output: { error: "UNKNOWN_TOOL" }, sessionIds: [] };
      try {
        const result = await conversation.run({
          runId: createRunId("run-benchmark-answer"),
          toolCallId: callId,
          capabilityRef,
          capabilityHandleRef: null,
          arguments: args as never,
          dataClassification: "private",
        });
        type Shown = { readonly lines?: readonly { readonly sequence: number }[] };
        const output = result.output as Shown & { readonly turns?: readonly Shown[] };
        const sequences = [...(output.turns ?? []), output].flatMap((part) =>
          (part.lines ?? []).map(({ sequence }) => sequence),
        );
        return {
          output: result.output,
          sessionIds: [
            ...new Set(
              sequences.flatMap((sequence) => sessionOfRef.get(`payload-${sequence}`) ?? []),
            ),
          ],
        };
      } catch (error) {
        return { output: { error: stableErrorCode(error) }, sessionIds: [] };
      }
    },
    close: async () => {
      await repository.close();
      await rm(stateRoot, { recursive: true, force: true });
    },
  };
}
