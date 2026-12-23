import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  DurableMemoryService,
  type EmbeddingProfile,
  embeddingIdentity,
  LOCAL_ONNX_EMBEDDING_PROVIDER,
  type MemoryCategory,
  type MemoryIndexSearchResult,
  type MemoryIndexStorePort,
} from "@himawari-agent/application";
import {
  createAgentId,
  createMemoryGenerationId,
  createMemoryId,
  createOwnerId,
  createThreadId,
} from "@himawari-agent/domain";
import {
  AI_GATEWAY_BASE_URL,
  DEFAULT_RELEVANCE_TUNING,
  EgressEmbedder,
  type Embedder,
  embeddingUsageFor,
  HybridMemoryProvider,
  LOCAL_ONNX_BASE_URL,
  QWEN3_EMBEDDING_8B_DIMENSIONS,
} from "@himawari-agent/memory-engine";
import {
  applyMigrations,
  loadBundledMigrations,
  openQualifiedDatabase,
  SqliteProductStateRepository,
} from "@himawari-agent/persistence-sqlite";
import { LocalOnnxEmbeddingRuntime } from "@himawari-agent/platform-node";
import { testModelEgress } from "@himawari-agent/testing";
import {
  type RetrievalMetrics,
  type RetrievalOutcome,
  type RetrievalQuery,
  retrievalMetrics,
} from "./metrics.ts";

export const RETRIEVAL_DATASETS = {
  main: "evals/memory-retrieval/dataset.json",
  holdout: "evals/memory-retrieval/holdout.json",
  "long-mail": "evals/memory-retrieval/long-mail.json",
} as const;

export type RetrievalDatasetName = keyof typeof RETRIEVAL_DATASETS;

export const RETRIEVAL_ROUND_SCHEMA = "himawari-memory-retrieval-round.v2";

interface DatasetMemory {
  readonly id: string;
  readonly text: string;
  readonly category: MemoryCategory;
  readonly importancePermille: number;
  readonly entities: readonly string[];
}

interface Dataset {
  readonly schema: string;
  readonly today: string;
  readonly memories: readonly DatasetMemory[];
  readonly queries: readonly RetrievalQuery[];
}

export interface QuestionResult {
  readonly id: string;
  readonly kind: RetrievalQuery["kind"];
  readonly hit: boolean | null;
  readonly returned: readonly { readonly id: string; readonly score: number }[];
}

export interface RetrievalRun {
  readonly minimumSimilarity: number;
  readonly relevance: typeof DEFAULT_RELEVANCE_TUNING;
  readonly dedupeSameSource: boolean;
  readonly production: boolean;
  readonly metrics: RetrievalMetrics;
}

export interface RetrievalRound {
  readonly schema: typeof RETRIEVAL_ROUND_SCHEMA;
  readonly recordedAt: string;
  readonly commit: string;
  readonly dataset: string;
  readonly datasetSha256: string;
  readonly model: string;
  readonly provider: string;
  readonly embeddingIdentity: string;
  readonly queryChunks: boolean;
  readonly loadMs: number | null;
  readonly latencyMs: { readonly median: number | null; readonly p95: number | null };
  readonly rssMb: number;
  readonly selectedLimit: number;
  readonly memories: number;
  readonly queries: number;
  readonly usage: { requests: number; inputTokens: number; costMicros: number };
  readonly runs: readonly RetrievalRun[];
  readonly questions: readonly QuestionResult[];
}

export interface RetrievalEvaluation {
  readonly round: RetrievalRound;
  readonly outcomes: readonly (RetrievalRun & {
    readonly outcomes: readonly {
      readonly id: string;
      readonly text: string;
      readonly kind: RetrievalQuery["kind"];
      readonly expected: readonly string[];
      readonly returned: readonly { readonly id: string; readonly score: number }[];
    }[];
  })[];
  readonly candidates: Readonly<Record<string, MemoryIndexSearchResult>>;
}

export interface RetrievalEvaluationOptions {
  readonly datasetPath: string;
  readonly datasetName: string;
  readonly profile: EmbeddingProfile;
  readonly thresholds: readonly number[];
  readonly queryChunks: boolean;
  readonly local?: { readonly stateRoot: string; readonly artifactSha256: string };
  readonly gateway?: { readonly apiKey: () => Promise<string>; readonly costLimitMicros: number };
}

const PRODUCTION_MEMORY_LIMIT = 20;
const OWNER_ID = createOwnerId("owner-memory-retrieval-eval");
const AGENT_ID = createAgentId("agent-memory-retrieval-eval");
const THREAD_ID = createThreadId("thread-memory-retrieval-eval");
const GENERATION_ID = createMemoryGenerationId("generation-memory-retrieval-eval");

class CachedEmbedder implements Embedder {
  readonly model: string;
  readonly dimensions: number;
  readonly #inner: Embedder;
  readonly #cache = new Map<string, Promise<Float32Array>>();

  constructor(inner: Embedder) {
    this.#inner = inner;
    this.model = inner.model;
    this.dimensions = inner.dimensions;
  }

  embedQuery(query: string): Promise<Float32Array> {
    return this.#cached(`query\u0000${query}`, () => this.#inner.embedQuery(query));
  }

  embedDocument(text: string): Promise<Float32Array> {
    return this.#cached(`document\u0000${text}`, () => this.#inner.embedDocument(text));
  }

  #cached(key: string, compute: () => Promise<Float32Array>): Promise<Float32Array> {
    let vector = this.#cache.get(key);
    if (!vector) {
      vector = compute();
      this.#cache.set(key, vector);
    }
    return vector;
  }
}

export function percentile(values: readonly number[], fraction: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * fraction))] ?? null;
}

function recordingIndex(
  index: MemoryIndexStorePort,
  recorded: Map<string, MemoryIndexSearchResult>,
): MemoryIndexStorePort {
  return {
    upsert: (document) => index.upsert(document),
    delete: (memoryId) => index.delete(memoryId),
    clearScope: (ownerId, agentId) => index.clearScope(ownerId, agentId),
    listUnindexed: (input) => index.listUnindexed(input),
    search: async (input) => {
      const result = await index.search(input);
      if (input.minimumSimilarity === 0) recorded.set(input.queryText, result);
      return result;
    },
  };
}

export interface EvaluationEmbedder {
  readonly embedder: Embedder;
  readonly identity: string;
  readonly usage: RetrievalRound["usage"];
  readonly latencies: readonly number[];
  readonly loadMs: number | null;
  readonly close: () => Promise<void>;
}

export async function evaluationEmbedder(
  options: Pick<RetrievalEvaluationOptions, "profile" | "local" | "gateway">,
): Promise<EvaluationEmbedder> {
  const { profile } = options;
  const local = profile.provider === LOCAL_ONNX_EMBEDDING_PROVIDER;
  if (local !== Boolean(options.local)) throw new Error("MEMORY_EVAL_PROVIDER_MISMATCH");
  if (!local && !options.gateway) throw new Error("MEMORY_EVAL_GATEWAY_REQUIRED");
  const dimensions = local ? (profile.dimensions[0] ?? 0) : QWEN3_EMBEDDING_8B_DIMENSIONS;
  const identity = embeddingIdentity({
    provider: profile.provider,
    model: profile.model,
    dimensions,
    ...(options.local ? { artifactSha256: options.local.artifactSha256 } : {}),
  });
  const usage = { requests: 0, inputTokens: 0, costMicros: 0 };
  const latencies: number[] = [];
  let runtime: LocalOnnxEmbeddingRuntime | undefined;
  let loadMs: number | null = null;
  if (options.local) {
    runtime = new LocalOnnxEmbeddingRuntime({
      stateRoot: options.local.stateRoot,
      profile,
      dimensions,
      artifactSha256: options.local.artifactSha256,
    });
    const started = performance.now();
    await runtime.start();
    loadMs = Math.round(performance.now() - started);
    if (runtime.state !== "ready") throw new Error(`MEMORY_EVAL_MODEL_NOT_READY ${runtime.state}`);
  }
  const settle = embeddingUsageFor(profile.provider);
  const inner = new EgressEmbedder({
    egress: testModelEgress(),
    baseUrl: local ? LOCAL_ONNX_BASE_URL : AI_GATEWAY_BASE_URL,
    profile,
    identity,
    dimensions,
    ...(runtime
      ? { fetch: runtime.fetch as typeof fetch }
      : { apiKey: (options.gateway as NonNullable<typeof options.gateway>).apiKey }),
  });
  inner.bindBoundary(async (_request, send) => {
    if (options.gateway && usage.costMicros >= options.gateway.costLimitMicros)
      throw new Error(`MEMORY_EVAL_COST_LIMIT_REACHED ${usage.costMicros}`);
    const started = performance.now();
    const response = await send();
    latencies.push(performance.now() - started);
    const settled = settle(response, profile.model, dimensions);
    usage.requests += 1;
    usage.inputTokens += settled.inputTokens;
    usage.costMicros += settled.reportedCostMicros ?? 0;
    return response;
  }, 60_000);
  return {
    embedder: new CachedEmbedder(inner),
    identity,
    usage,
    latencies,
    loadMs,
    close: async () => {
      await runtime?.close();
    },
  };
}

async function repositoryFor(dataset: Dataset, stateRoot: string) {
  const database = openQualifiedDatabase(path.join(stateRoot, "product.sqlite"));
  applyMigrations(database, await loadBundledMigrations());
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
  for (const ref of [...dataset.memories.map(({ id }) => `payload-${id}`), "payload-query"])
    insertPayload.run(ref, OWNER_ID, AGENT_ID, `sha256:${ref}`, at);
  database
    .prepare(
      `INSERT INTO thread_checkpoint_jobs (
        id, generation_id, owner_id, agent_id, thread_id, revision, source_watermark,
        policy_version, status, attempt_count, requested_at
      ) VALUES ('checkpoint-memory-retrieval-eval', ?, ?, ?, ?, 1, 1,
        'memory-policy-v1', 'completed', 1, ?)`,
    )
    .run(GENERATION_ID, OWNER_ID, AGENT_ID, THREAD_ID, at);
  database
    .prepare(
      `INSERT INTO memory_generations (
        id, checkpoint_job_id, owner_id, agent_id, thread_id, status,
        model_descriptor_ref, policy_version, output_ref
      ) VALUES (?, 'checkpoint-memory-retrieval-eval', ?, ?, ?, 'completed',
        'model-memory-eval', 'memory-policy-v1', NULL)`,
    )
    .run(GENERATION_ID, OWNER_ID, AGENT_ID, THREAD_ID);
  database.close();
  return SqliteProductStateRepository.open({ stateRoot, minimumFreeBytes: 0, now: () => at });
}

export function currentCommit(directory: string): string {
  try {
    return execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: directory })
      .toString()
      .trim();
  } catch {
    return "unknown";
  }
}

export async function evaluateRetrieval(
  options: RetrievalEvaluationOptions,
): Promise<RetrievalEvaluation> {
  const raw = await readFile(options.datasetPath, "utf8");
  const dataset = JSON.parse(raw) as Dataset;
  const { profile } = options;
  const { embedder, identity, usage, latencies, loadMs, close } = await evaluationEmbedder(options);
  const stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-memory-retrieval-eval-"));
  const repository = await repositoryFor(dataset, stateRoot);
  const candidates = new Map<string, MemoryIndexSearchResult>();
  try {
    const texts = new Map(dataset.memories.map((memory) => [`payload-${memory.id}`, memory.text]));
    const content = {
      readText: async (ref: string) => {
        const text = texts.get(ref);
        if (text === undefined) throw new Error(`MEMORY_EVAL_CONTENT_MISSING ${ref}`);
        return text;
      },
    };
    const service = (minimumSimilarity: number) =>
      new DurableMemoryService({
        state: repository.productMemoryState(),
        jobs: repository.memoryProjectionJobs(),
        provider: new HybridMemoryProvider({
          index: recordingIndex(repository.memoryIndex(), candidates),
          embedder,
          embeddableClassifications: ["public", "private"],
          minimumSimilarity,
          now: () => dataset.today,
          ...(options.queryChunks ? { queryChunkChars: profile.queryChunkChars } : {}),
        }),
        content,
        workerId: "memory-retrieval-eval",
        dedupeSameSource: true,
        now: () => dataset.today,
        maximumProjectionAttempts: 1,
        projectionLeaseMs: 60_000,
      });
    const ingest = service(profile.chatMinimumSimilarity);
    for (const memory of dataset.memories)
      await ingest.applyProposal(
        {
          decision: "create",
          memory: {
            id: createMemoryId(memory.id),
            ownerId: OWNER_ID,
            agentId: AGENT_ID,
            contentRef: `payload-${memory.id}`,
            dataClassification: "private",
            sourceThreadId: THREAD_ID,
            sourceRefs: [`message-${memory.id}`],
            inference: false,
            confidencePermille: 1000,
            policyVersion: "memory-policy-v1",
            attributes: {
              category: memory.category,
              importancePermille: memory.importancePermille,
              entities: [...memory.entities],
              validFrom: null,
              validTo: null,
              supersededBy: null,
              evidenceVerified: true,
              origin: "owner",
            },
          },
        },
        GENERATION_ID,
      );
    await ingest.runProjectionBatch(dataset.memories.length + 5);

    const runs: RetrievalEvaluation["outcomes"][number][] = [];
    for (const minimumSimilarity of options.thresholds) {
      const search = service(minimumSimilarity);
      const outcomes: RetrievalOutcome[] = [];
      for (const query of dataset.queries) {
        texts.set("payload-query", query.text);
        const found = await search.search({
          ownerId: OWNER_ID,
          agentId: AGENT_ID,
          queryRef: "payload-query",
          policy: {
            limit: PRODUCTION_MEMORY_LIMIT,
            allowedClassifications: ["public", "private"],
          },
        });
        outcomes.push({
          query,
          returned: found.map(({ memory, score }) => ({ id: memory.id, score })),
        });
      }
      runs.push({
        minimumSimilarity,
        relevance: DEFAULT_RELEVANCE_TUNING,
        dedupeSameSource: true,
        production: minimumSimilarity === profile.chatMinimumSimilarity,
        metrics: retrievalMetrics(outcomes),
        outcomes: outcomes.map(({ query, returned }) => ({
          id: query.id,
          text: query.text,
          kind: query.kind,
          expected: query.expected,
          returned,
        })),
      });
    }
    if (usage.requests === 0) throw new Error("MEMORY_EVAL_NO_EMBEDDING_REQUESTS");
    const production = runs.find((run) => run.production);
    const round: RetrievalRound = {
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
      selectedLimit: PRODUCTION_MEMORY_LIMIT,
      memories: dataset.memories.length,
      queries: dataset.queries.length,
      usage,
      runs: runs.map(({ outcomes: _outcomes, ...summary }) => summary),
      questions: (production?.outcomes ?? []).map(({ id, kind, expected, returned }) => ({
        id,
        kind,
        hit: expected.length === 0 ? null : returned.some((item) => expected.includes(item.id)),
        returned: returned.map(({ id: memoryId, score }) => ({
          id: memoryId,
          score: Math.round(score * 10_000) / 10_000,
        })),
      })),
    };
    return { round, outcomes: runs, candidates: Object.fromEntries(candidates) };
  } finally {
    await close();
    await repository.close();
    await rm(stateRoot, { recursive: true, force: true });
  }
}

export async function writeEvaluation(
  output: string,
  evaluation: RetrievalEvaluation,
): Promise<void> {
  await mkdir(output, { recursive: true });
  await writeFile(
    path.join(output, "round.json"),
    `${JSON.stringify(evaluation.round, null, 2)}\n`,
  );
  await writeFile(
    path.join(output, "outcomes.json"),
    `${JSON.stringify(evaluation.outcomes, null, 2)}\n`,
  );
  await writeFile(
    path.join(output, "candidates.json"),
    `${JSON.stringify(evaluation.candidates, null, 2)}\n`,
  );
}
