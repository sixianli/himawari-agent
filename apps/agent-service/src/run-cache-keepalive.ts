import {
  type ContextProjectionService,
  modelVisibleCeiling,
  type RuntimeRequest,
} from "@himawari-agent/application";
import type {
  CacheWarmOutcome,
  IdleCompactionOutcome,
  PiAgentRuntimeAdapter,
} from "@himawari-agent/runtime-pi";
import { ProductionCacheKeepalive } from "./production-cache-keepalive.js";
import type { RunContext } from "./run-context.js";

export interface CacheKeepaliveNeeds {
  readonly leaseOutsideARun: (
    purpose: string,
    threadId: string | null,
  ) => RuntimeRequest["executionLease"];
  readonly chat: () => PiAgentRuntimeAdapter;
  readonly resolvedProjection: ContextProjectionService;
  readonly cacheKeepaliveFailure: (error: unknown) => void;
}

export function createCacheKeepalive(
  running: RunContext,
  { leaseOutsideARun, chat, resolvedProjection, cacheKeepaliveFailure }: CacheKeepaliveNeeds,
): ProductionCacheKeepalive {
  const {
    ownerId,
    agentId,
    repository,
    payloads,
    protector,
    ids,
    clock,
    authority,
    fence,
    lease,
    options,
  } = running;
  return new ProductionCacheKeepalive({
    ownerId,
    agentId,
    store: repository.cacheKeepalive(),
    payloads,
    protector,
    ids,
    now: () => clock.now(),
    assertActive: () => authority.assertActive(),
    authority: () => ({ fence, lease }),
    executionLease: (threadId) => leaseOutsideARun("cache-keepalive", threadId),
    warm: (input): Promise<CacheWarmOutcome> => chat().warmCache(input),
    idleCompaction: {
      history: async (threadId) => {
        const latest = await repository
          .threadRepository()
          .readLatestRuntimeHistory(ownerId, agentId, threadId);
        return latest && resolvedProjection.loadHistory(latest.reference, modelVisibleCeiling());
      },
      compact: (input): Promise<IdleCompactionOutcome> => chat().compactWhileIdle(input),
      save: (base, messages) =>
        resolvedProjection.captureHistory({
          runId: base.runId,
          dataClassification: base.dataClassification,
          messages,
          base,
        }),
      cache: (input) => chat().cacheAfterCompaction(input),
      onOutcome: (observation) => options.onIdleCompaction?.(observation),
    },
    ...(options.mainModel ? { mainModel: options.mainModel } : {}),
    onFailure: cacheKeepaliveFailure,
  });
}
