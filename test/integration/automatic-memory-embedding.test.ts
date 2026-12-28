import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  claimFromRunExecutionLease,
  DurableMemoryService,
  embeddingIdentity,
  fixedTimeZone,
  JINA_V5_SMALL_INT8_PROFILE,
  ModelInvocationAdmissionService,
} from "@himawari-agent/application";
import {
  createAgentId,
  createAuthorityLeaseId,
  createDeploymentId,
  createMemoryGenerationId,
  createMemoryId,
  createOwnerId,
  createRunExecutionLeaseId,
  createRunId,
  createThreadId,
  type ProductAuthorityFence,
} from "@himawari-agent/domain";
import {
  ConversationTurnService,
  EgressEmbedder,
  HybridMemoryProvider,
  indexTerms,
  LOCAL_ONNX_BASE_URL,
  queryParts,
  sharedQueryEmbedders,
} from "@himawari-agent/memory-engine";
import {
  openQualifiedDatabase,
  SqliteProductStateRepository,
} from "@himawari-agent/persistence-sqlite";
import { copyMigratedDatabase } from "@himawari-agent/persistence-sqlite/test-support";
import { DeterministicPayloadProtector, testModelEgress } from "@himawari-agent/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ProductionConversationRecall } from "../../apps/agent-service/src/production-conversation-recall.ts";
import {
  createProductionRunMemory,
  embeddingAdmissionDescriptor,
} from "../../apps/agent-service/src/production-run-memory.ts";
import { useSqliteContractExecution } from "./sqlite-contract-execution.fixture.ts";

const OWNER_ID = createOwnerId("owner-automatic-embedding");
const AGENT_ID = createAgentId("agent-automatic-embedding");
const RUN_ID = createRunId("run-automatic-embedding");
const PAST = createThreadId("thread-automatic-embedding-past");
const GENERATION_ID = createMemoryGenerationId("generation-automatic-embedding");
const LEASE_ID = createAuthorityLeaseId("lease-automatic-embedding");
const EXECUTION_LEASE_ID = createRunExecutionLeaseId("execution-automatic-embedding");
const NOW = "2026-12-22T00:00:00.000Z";
const FAR_FUTURE = "2999-12-31T23:59:59.999Z";
const AUTHORITY: ProductAuthorityFence = {
  deploymentId: createDeploymentId("deployment-automatic-embedding"),
  authorityEpoch: 1,
  fencingToken: 1,
};
const PROFILE = JINA_V5_SMALL_INT8_PROFILE;
const AUTOMATIC_LOOKUP_MS = 3_000;
const DIMENSIONS = PROFILE.dimensions[0] ?? 0;
const FIRST = "星期四晚上在横滨陶艺教室做花瓶。";
const LAST = "驹泽公园的跑步活动改到周日早上。";
const LONG_TEXT = [FIRST, `${"谢谢各位一直以来的支持".repeat(28)}。`, LAST].join("\n");
const PARTS = queryParts(LONG_TEXT, PROFILE.queryChunkChars);

function termVector(text: string): Float32Array {
  const vector = new Float32Array(DIMENSIONS);
  for (const term of indexTerms(text)) {
    let hash = 0;
    for (const character of term) hash = (hash * 31 + (character.codePointAt(0) ?? 0)) >>> 0;
    vector[hash % DIMENSIONS] = (vector[hash % DIMENSIONS] ?? 0) + 1;
  }
  return vector;
}

describe("embedding one automatic lookup through the real invocation records", () => {
  useSqliteContractExecution("direct");
  const directories: string[] = [];
  const closers: (() => Promise<void>)[] = [];
  afterEach(async () => {
    vi.restoreAllMocks();
    await Promise.all(closers.splice(0).map((close) => close()));
    await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
  });

  async function fixture(answer: (input: string, signal: AbortSignal) => Promise<void>) {
    const stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-automatic-embedding-"));
    directories.push(stateRoot);
    const file = path.join(stateRoot, "product.sqlite");
    await copyMigratedDatabase(file);
    const database = openQualifiedDatabase(file);
    const insert = (sql: string, ...values: readonly (string | number)[]) =>
      database.prepare(sql).run(...values);
    insert("INSERT INTO owners (id, revision) VALUES (?, 0)", OWNER_ID);
    insert("INSERT INTO agents (id, owner_id, revision) VALUES (?, ?, 0)", AGENT_ID, OWNER_ID);
    insert(
      `INSERT INTO deployments
        (id, owner_id, agent_id, revision, status, authority_epoch, fencing_token)
        VALUES (?, ?, ?, 0, 'active', 1, 1)`,
      AUTHORITY.deploymentId,
      OWNER_ID,
      AGENT_ID,
    );
    insert(
      `INSERT INTO authority_leases
        (id, owner_id, agent_id, deployment_id, holder_id, authority_epoch, fencing_token,
          acquired_at, expires_at)
        VALUES (?, ?, ?, ?, 'holder-automatic-embedding', 1, 1, ?, ?)`,
      LEASE_ID,
      OWNER_ID,
      AGENT_ID,
      AUTHORITY.deploymentId,
      NOW,
      FAR_FUTURE,
    );
    insert(
      `INSERT INTO threads (id, owner_id, agent_id, revision, status, created_at, updated_at)
        VALUES (?, ?, ?, 1, 'open', ?, ?)`,
      PAST,
      OWNER_ID,
      AGENT_ID,
      NOW,
      NOW,
    );
    const texts = new Map<string, string>([
      ["payload-query", LONG_TEXT],
      ["payload-pottery", "主人每星期四晚上去横滨的陶艺教室做花瓶"],
      ["payload-running", "主人周日早上常去驹泽公园参加跑步活动"],
      ["payload-turn-1", "驹泽公园跑步活动周日早上几点集合"],
      ["payload-turn-2", "早上七点在驹泽公园正门集合。"],
    ]);
    for (const ref of texts.keys())
      insert(
        `INSERT INTO payloads (
          ref, owner_id, agent_id, classification, storage_kind, ciphertext, content_digest,
          encryption_algorithm, key_ref, lifecycle_state, created_at, content_type
        ) VALUES (?, ?, ?, 'private', 'sqlite_blob', X'00', ?, 'fixture', 'fixture-key',
          'active', ?, 'text/plain')`,
        ref,
        OWNER_ID,
        AGENT_ID,
        `sha256:${ref}`,
        NOW,
      );
    for (const [sequence, role] of [
      [1, "owner"],
      [2, "agent"],
    ] as const)
      insert(
        `INSERT INTO thread_messages (
          id, owner_id, agent_id, thread_id, revision, sequence, role, content_ref,
          classification, committed_at
        ) VALUES (?, ?, ?, ?, 0, ?, ?, ?, 'private', ?)`,
        `message-automatic-embedding-${sequence}`,
        OWNER_ID,
        AGENT_ID,
        PAST,
        sequence,
        role,
        `payload-turn-${sequence}`,
        NOW,
      );
    insert(
      `INSERT INTO thread_checkpoint_jobs (
        id, generation_id, owner_id, agent_id, thread_id, revision, source_watermark,
        policy_version, status, attempt_count, requested_at
      ) VALUES ('checkpoint-automatic-embedding', ?, ?, ?, ?, 1, 1, 'memory-policy-v1',
        'completed', 1, ?)`,
      GENERATION_ID,
      OWNER_ID,
      AGENT_ID,
      PAST,
      NOW,
    );
    insert(
      `INSERT INTO memory_generations (
        id, checkpoint_job_id, owner_id, agent_id, thread_id, status, model_descriptor_ref,
        policy_version, output_ref
      ) VALUES (?, 'checkpoint-automatic-embedding', ?, ?, ?, 'completed', 'model-memory',
        'memory-policy-v1', NULL)`,
      GENERATION_ID,
      OWNER_ID,
      AGENT_ID,
      PAST,
    );
    insert(
      `INSERT INTO triggers (
        id, owner_id, agent_id, thread_id, idempotency_key, source_type, source_id, payload_ref,
        source_proof_ref, occurred_at
      ) VALUES ('trigger-automatic-embedding', ?, ?, NULL, 'trigger-automatic-embedding',
        'schedule', 'automatic-embedding', 'payload-query', 'proof-automatic-embedding', ?)`,
      OWNER_ID,
      AGENT_ID,
      NOW,
    );
    insert(
      `INSERT INTO runs (
        id, owner_id, agent_id, thread_id, session_id, trigger_id, revision, status, created_at,
        updated_at
      ) VALUES (?, ?, ?, NULL, 'session-automatic-embedding', 'trigger-automatic-embedding', 1,
        'accepted', ?, ?)`,
      RUN_ID,
      OWNER_ID,
      AGENT_ID,
      NOW,
      NOW,
    );
    database.close();
    const repository = await SqliteProductStateRepository.open({
      stateRoot,
      databasePath: file,
      minimumFreeBytes: 0,
      now: () => NOW,
    });
    closers.push(() => repository.close());

    const asked: string[] = [];
    const embedder = new EgressEmbedder({
      egress: testModelEgress(),
      baseUrl: LOCAL_ONNX_BASE_URL,
      profile: PROFILE,
      identity: embeddingIdentity({
        provider: PROFILE.provider,
        model: PROFILE.model,
        dimensions: DIMENSIONS,
        artifactSha256: "0".repeat(64),
      }),
      dimensions: DIMENSIONS,
      fetch: (async (_url: string, init: RequestInit) => {
        const { input } = JSON.parse(String(init.body)) as { input: string };
        asked.push(input);
        await answer(input, init.signal as AbortSignal);
        return Response.json({
          object: "list",
          model: PROFILE.model,
          data: [
            {
              object: "embedding",
              index: 0,
              embedding: Buffer.from(termVector(input).buffer).toString("base64"),
            },
          ],
          usage: { prompt_tokens: 8, total_tokens: 8, cost: 0 },
          providerMetadata: { local: { runtime: "onnxruntime-node" } },
        });
      }) as typeof fetch,
    });
    const shared = sharedQueryEmbedders(embedder, {
      limits: () => ({ ttlMs: 60_000, entries: 20 }),
      now: () => Date.now(),
    });
    const memories = new DurableMemoryService({
      state: repository.productMemoryState(),
      jobs: repository.memoryProjectionJobs(),
      provider: new HybridMemoryProvider({
        index: repository.memoryIndex(),
        embedder: shared.leader,
        embeddableClassifications: ["public", "private"],
        minimumSimilarity: PROFILE.chatMinimumSimilarity,
        queryChunkChars: PROFILE.queryChunkChars,
        now: () => NOW,
      }),
      content: { readText: async (ref) => texts.get(ref) ?? "" },
      workerId: "automatic-embedding",
      now: () => NOW,
      maximumProjectionAttempts: 1,
      projectionLeaseMs: 60_000,
    });
    const turns = new ConversationTurnService({
      store: repository.conversationTurns(),
      threads: repository.threadRepository(),
      readTexts: async ({ refs }) => Promise.allSettled(refs.map(async (ref) => texts.get(ref))),
      embedder: shared.follower,
      embeddableClassifications: ["public", "private"],
      minimumSimilarity: PROFILE.chatMinimumSimilarity,
      queryChunkChars: PROFILE.queryChunkChars,
      timeZone: fixedTimeZone("Asia/Tokyo"),
      now: () => NOW,
    });
    embedder.bindBoundary(async (_request, send) => send(), 30_000);
    for (const id of ["pottery", "running"])
      await memories.applyProposal(
        {
          decision: "create",
          memory: {
            id: createMemoryId(id),
            ownerId: OWNER_ID,
            agentId: AGENT_ID,
            contentRef: `payload-${id}`,
            dataClassification: "private",
            sourceThreadId: PAST,
            sourceRefs: [`message-${id}`],
            inference: false,
            confidencePermille: 1000,
            policyVersion: "memory-policy-v1",
          },
        },
        GENERATION_ID,
      );
    await memories.runProjectionBatch(5);
    await turns.indexDue({ ownerId: OWNER_ID, agentId: AGENT_ID, limit: 5 });
    asked.length = 0;

    const lease = { leaseId: LEASE_ID, fencingToken: 1 };
    const dispatch = repository.runDispatch(
      OWNER_ID,
      AGENT_ID,
      AUTHORITY,
      lease,
      "automatic-embedding",
    );
    const claimed = await dispatch.claim({
      runId: RUN_ID,
      expectedRunRevision: 1,
      expectedLeaseRevision: 0,
      executionLeaseId: EXECUTION_LEASE_ID,
      claimedAt: NOW,
      expiresAt: FAR_FUTURE,
    });
    const executionLease = claimFromRunExecutionLease(claimed);
    const configuration = {
      ownerId: OWNER_ID,
      agentId: AGENT_ID,
      deadlines: { providerRequestMs: 30_000 },
      memory: { dimensions: DIMENSIONS },
      secretReferences: [],
      modelDescriptors: [
        {
          ref: "model-embedding",
          role: "embedding",
          provider: PROFILE.provider,
          model: PROFILE.model,
          version: "fixture",
          capabilities: ["embedding"],
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          disclosure: "trusted_remote",
          secretRef: "none",
        },
      ],
    } as never;
    const admission = new ModelInvocationAdmissionService({
      ownerId: OWNER_ID,
      agentId: AGENT_ID,
      runId: RUN_ID,
      executionLease,
      dispatch,
      invocations: repository.modelInvocationIdentityPort(OWNER_ID, AGENT_ID, AUTHORITY, lease),
      clock: { now: () => NOW },
      registry: [embeddingAdmissionDescriptor(configuration)],
    });
    const protector = new DeterministicPayloadProtector();
    const payloads = repository.payloadStore(OWNER_ID, AGENT_ID);
    const memory = createProductionRunMemory({
      configuration,
      projection: { bindEmbeddingBoundary: (...bound) => embedder.bindBoundary(bound[0], 30_000) },
      payloads,
      memory: memories,
      admission: async () => admission,
      budget: repository.modelBudgetPort(OWNER_ID, AGENT_ID, AUTHORITY, lease),
      assertActive: async () => {},
      now: () => NOW,
    });
    const recall = new ProductionConversationRecall({
      turns,
      payloads,
      protector,
      embedWithin: (context, operation) => memory.embedWithin(context, operation),
      maximumTokens: 9_000,
      providerRequestMs: 30_000,
      timeZone: fixedTimeZone("Asia/Tokyo"),
      now: () => NOW,
    });
    const request = {
      ownerId: OWNER_ID,
      agentId: AGENT_ID,
      runId: RUN_ID,
      executionLease,
      dataClassification: "private" as const,
      queryRef: "payload-query" as never,
      deadlineAt: FAR_FUTURE,
    };
    return {
      asked,
      search: async () =>
        (await memory.search({ ...request, queryTerms: [], limit: 5 })).map(({ id }) => id).sort(),
      recall: async () => {
        const found = await recall.find({
          ...request,
          queryText: LONG_TEXT,
          threadId: null,
          threadInContextSince: null,
        });
        const recalled = await found?.attach(
          new Set(found.turns.map(({ id }) => id)),
          found.complete,
        );
        return {
          sequences: recalled?.turns.map(({ sequence }) => sequence),
          complete: found?.complete,
        };
      },
    };
  }

  it("[ADR-0389] gives every part of a long text its own vector, so what the last part is about is found too", async () => {
    const f = await fixture(async () => {});
    expect(await f.search()).toEqual(["pottery", "running"]);
    expect(PARTS).toHaveLength(3);
    expect(f.asked).toHaveLength(3);
  });

  it("[ADR-0389] embeds the same text once in a round, and finding past conversations uses those vectors", async () => {
    const f = await fixture(async () => {});
    await f.search();
    expect(await f.recall()).toEqual({ sequences: [1], complete: true });
    expect(PARTS.map((part) => f.asked.filter((input) => input.endsWith(part)).length)).toEqual([
      1, 1, 1,
    ]);
    expect(f.asked).toHaveLength(3);
  });

  it("[ADR-0389] stops embedding after three seconds in total and still uses the parts already done", async () => {
    let stuck = false;
    let nowMs = 0;
    const allowances: { readonly ms: number; readonly controller: AbortController }[] = [];
    const f = await fixture(async (input, signal) => {
      if (!stuck) return;
      if (input.endsWith(FIRST)) {
        nowMs += 1_500;
        return;
      }
      nowMs += allowances.at(-1)?.ms ?? 0;
      for (const { controller } of allowances)
        controller.abort(new DOMException("allowance used up", "TimeoutError"));
      signal.throwIfAborted();
    });
    vi.spyOn(performance, "now").mockImplementation(() => nowMs);
    vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
      const controller = new AbortController();
      if (ms <= AUTOMATIC_LOOKUP_MS) allowances.push({ ms, controller });
      return controller.signal;
    });
    stuck = true;
    expect(await f.search()).toEqual(["pottery"]);
    expect(await f.recall()).toEqual({ sequences: [1], complete: false });
    expect([...new Set(allowances.map(({ ms }) => ms))]).toEqual([AUTOMATIC_LOOKUP_MS, 1_500]);
    expect(f.asked).toHaveLength(2);
  });
});
