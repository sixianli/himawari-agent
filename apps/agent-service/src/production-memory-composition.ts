import {
  type ConfiguredEmbeddingModelDescriptor,
  DEVICE_CONFIGURATION_DEFAULTS,
  DEVICE_HARD_LIMITS,
  type EmbeddingProfile,
  embeddingIdentity,
  embeddingProfileFor,
  LOCAL_ONNX_EMBEDDING_PROVIDER,
  type MemoryIndexStorePort,
  type ModelEgress,
  modelVisibleClassifications,
  type ProductConfiguration,
} from "@himawari-agent/application";
import {
  DEFAULT_RELEVANCE_TUNING,
  EgressEmbedder,
  type Embedder,
  type EmbeddingBoundary,
  HybridMemoryProvider,
  type HybridMemoryProviderOptions,
  LOCAL_ONNX_BASE_URL,
  prefetchingEmbedder,
  QueryPrefetch,
  type QueryPrefetchLimits,
  sharedQueryEmbedders,
} from "@himawari-agent/memory-engine";
import { LocalOnnxEmbeddingRuntime, type LocalOnnxLoader } from "@himawari-agent/platform-node";
import {
  type ProductionEmbeddingModelDescriptor,
  resolveConfiguredModelDescriptorSet,
} from "./production-model-composition.js";
import type { MailEmbeddingContext } from "./production-run-memory.js";

export interface ProductionMemoryCompositionOptions {
  readonly egress: ModelEgress;
  readonly configuration: ProductConfiguration;
  readonly index: MemoryIndexStorePort;
  readonly onVectorFailure: NonNullable<HybridMemoryProviderOptions["onVectorFailure"]>;
  readonly localRuntime?: LocalOnnxEmbeddingRuntime;
  readonly onRelevanceUnknown?: HybridMemoryProviderOptions["onRelevanceUnknown"];
}

export interface ProductionQueryPrefetch {
  readonly queue: QueryPrefetch;
  embedQuery(text: string): Promise<Float32Array>;
  estimateMicros(text: string): number;
}

export function outsideRunQueryPrefetch(
  prefetch: ProductionQueryPrefetch,
  embedOutsideRun: <T>(context: MailEmbeddingContext, operation: () => Promise<T>) => Promise<T>,
  now: () => string,
  requestTimeoutMs: number,
): ProductionQueryPrefetch {
  return Object.freeze({
    queue: prefetch.queue,
    estimateMicros: prefetch.estimateMicros,
    embedQuery: (text: string) =>
      embedOutsideRun(
        {
          deadlineAt: new Date(Date.parse(now()) + requestTimeoutMs).toISOString(),
          signal: AbortSignal.timeout(requestTimeoutMs),
          dataClassification: "private",
          costMicros: 0,
        },
        () => prefetch.embedQuery(text),
      ),
  });
}

export interface ProductionMemoryComposition {
  readonly descriptor: ProductionEmbeddingModelDescriptor;
  readonly profile: EmbeddingProfile;
  readonly identity: string;
  readonly localRuntime: LocalOnnxEmbeddingRuntime;
  readonly projection: HybridMemoryProvider;
  readonly conversationEmbedder: Embedder;
  readonly dedupeSameSource: boolean;
  readonly queryPrefetch?: ProductionQueryPrefetch;
  bindEmbeddingBoundary(
    boundary: EmbeddingBoundary,
    timeoutMs: number,
    searchCancelled?: (error: unknown) => boolean,
  ): void;
  close(): Promise<void>;
}

function embeddingDescriptor(
  configuration: ProductConfiguration,
): ConfiguredEmbeddingModelDescriptor {
  const descriptor = configuration.modelDescriptors.find(({ role }) => role === "embedding");
  if (!descriptor || descriptor.role !== "embedding") {
    throw new Error("MEMORY_EMBEDDING_DESCRIPTOR_MISSING");
  }
  return descriptor;
}

export function createProductionLocalEmbeddingRuntime(
  configuration: ProductConfiguration,
  load?: LocalOnnxLoader,
): LocalOnnxEmbeddingRuntime {
  const embedding = embeddingDescriptor(configuration);
  if (embedding.provider !== LOCAL_ONNX_EMBEDDING_PROVIDER)
    throw new TypeError("MEMORY_EMBEDDING_PROVIDER_UNSUPPORTED");
  if (embedding.disclosure !== "local_only" || embedding.secretRef !== null)
    throw new TypeError("MEMORY_LOCAL_EMBEDDING_POLICY");
  if (embedding.artifactSha256 === undefined)
    throw new TypeError("MEMORY_LOCAL_EMBEDDING_ARTIFACT_REQUIRED");
  return new LocalOnnxEmbeddingRuntime({
    stateRoot: configuration.stateRoot,
    profile: embeddingProfileFor(embedding),
    dimensions: embedding.dimensions,
    artifactSha256: embedding.artifactSha256,
    ...(load === undefined ? {} : { load }),
  });
}

export async function createProductionMemoryCompositionFromConfiguration(
  options: ProductionMemoryCompositionOptions,
): Promise<ProductionMemoryComposition> {
  const embedding = embeddingDescriptor(options.configuration);
  if (!embedding.capabilities.includes("embedding"))
    throw new TypeError("MEMORY_EMBEDDING_CAPABILITY_REQUIRED");
  if (embedding.dimensions !== options.configuration.memory.dimensions)
    throw new TypeError("MEMORY_EMBEDDING_DIMENSIONS_MISMATCH");
  const profile = embeddingProfileFor(embedding);
  const identity = embeddingIdentity(embedding);
  const egressContext = {
    ownerId: options.configuration.ownerId,
    agentId: options.configuration.agentId,
    threadId: null,
    source: "embedding" as const,
    purpose: null,
  };
  const localRuntime =
    options.localRuntime ?? createProductionLocalEmbeddingRuntime(options.configuration);
  const embedder = new EgressEmbedder({
    egress: options.egress,
    egressContext,
    baseUrl: LOCAL_ONNX_BASE_URL,
    profile,
    identity,
    dimensions: embedding.dimensions,
    fetch: localRuntime.fetch as typeof fetch,
    admit: (priority) => localRuntime.assertAccepting(priority),
  });
  const minimumSimilarity =
    options.configuration.memory.minimumSimilarity ?? profile.chatMinimumSimilarity;
  let searchCancelled: (error: unknown) => boolean = () => false;
  const retrieval = options.configuration.memory.retrieval;
  const device = options.configuration.runPolicy?.device;
  const prefetchLimits: QueryPrefetchLimits = Object.freeze({
    ttlMs: (device?.prefetchSeconds ?? DEVICE_CONFIGURATION_DEFAULTS.prefetchSeconds) * 1000,
    entriesPerDevice:
      device?.limits["device.prefetch.cache.entries"] ??
      DEVICE_HARD_LIMITS["device.prefetch.cache.entries"].defaultValue,
    bytesPerDevice:
      device?.limits["device.prefetch.cache.bytes"] ??
      DEVICE_HARD_LIMITS["device.prefetch.cache.bytes"].defaultValue,
  });
  const queue = new QueryPrefetch({
    limits: () => prefetchLimits,
    now: () => Date.now(),
  });
  const queryPrefetch: ProductionQueryPrefetch = Object.freeze({
    queue,
    embedQuery: (text: string) => embedder.embedQuery(text),
    estimateMicros: () => 0,
  });
  const shared = sharedQueryEmbedders(prefetchingEmbedder(embedder, queue), {
    limits: () => ({ ttlMs: prefetchLimits.ttlMs, entries: prefetchLimits.entriesPerDevice }),
    now: () => Date.now(),
  });
  const projection = new HybridMemoryProvider({
    index: options.index,
    embedder: shared.leader,
    minimumSimilarity,
    queryChunkChars: profile.queryChunkChars,
    embeddableClassifications: modelVisibleClassifications(),
    now: () => new Date().toISOString(),
    onVectorFailure: (error, scope) => {
      if (!searchCancelled(error)) options.onVectorFailure(error, scope);
    },
    relevance: {
      keywordWeight: retrieval?.keywordWeight ?? DEFAULT_RELEVANCE_TUNING.keywordWeight,
      entityWeight: retrieval?.entityWeight ?? DEFAULT_RELEVANCE_TUNING.entityWeight,
      cutoffMargin: retrieval?.cutoffMargin ?? DEFAULT_RELEVANCE_TUNING.cutoffMargin,
    },
    ...(options.onRelevanceUnknown === undefined
      ? {}
      : { onRelevanceUnknown: options.onRelevanceUnknown }),
  });
  return Object.freeze({
    descriptor: resolveConfiguredModelDescriptorSet(options.configuration).embedding,
    profile,
    identity,
    localRuntime,
    projection,
    conversationEmbedder: shared.follower,
    dedupeSameSource: retrieval?.dedupeSameSource ?? true,
    queryPrefetch,
    bindEmbeddingBoundary: (
      boundary: EmbeddingBoundary,
      timeoutMs: number,
      cancelled?: (error: unknown) => boolean,
    ) => {
      embedder.bindBoundary(boundary, timeoutMs);
      if (cancelled) searchCancelled = cancelled;
    },
    close: async () => {
      await localRuntime.close();
    },
  });
}
