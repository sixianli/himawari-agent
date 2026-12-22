import {
  type AuthorityFence,
  type CacheKeepaliveState,
  type CacheKeepaliveStopReason,
  type CacheKeepaliveStorePort,
  type DataClassification,
  isModelVisible,
  type ModelInvocationAdmissionResolver,
  type ModelInvocationIdentity,
  type PayloadProtectorPort,
  type PayloadStorePort,
  type RuntimeRequest,
} from "@himawari-agent/application";
import {
  type CacheKeepaliveSnapshot,
  type CacheWarmInput,
  type CacheWarmOutcome,
  cacheKeepaliveDelayMs,
  cacheKeepaliveLateAfterMs,
} from "@himawari-agent/runtime-pi";

type OwnerId = RuntimeRequest["ownerId"];
type AgentId = RuntimeRequest["agentId"];
type ThreadId = NonNullable<RuntimeRequest["threadId"]>;
type RunId = RuntimeRequest["runId"];
type ExecutionLease = RuntimeRequest["executionLease"];
type ProductAuthorityFence = ModelInvocationIdentity["authority"];

const UNMETERED_PERMIT = Object.freeze({
  assertActive: async () => undefined,
  markStarted: async () => undefined,
  releaseReserved: async () => undefined,
  settle: async () => undefined,
  settleRejected: async () => undefined,
  markUnknown: async () => undefined,
});

export interface ProductionCacheKeepaliveOptions {
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly store: CacheKeepaliveStorePort;
  readonly payloads: PayloadStorePort;
  readonly protector: PayloadProtectorPort;
  readonly ids: { next(namespace: string): string };
  readonly now: () => string;
  readonly assertActive: () => Promise<void>;
  readonly executionLease: (threadId: ThreadId) => ExecutionLease;
  readonly authority: () => {
    readonly fence: ProductAuthorityFence;
    readonly lease: AuthorityFence;
  };
  readonly warm: (input: CacheWarmInput) => Promise<CacheWarmOutcome>;
  readonly onFailure: (error: unknown) => void;
  readonly setTimer?: (run: () => Promise<void>, delayMs: number) => { cancel(): void };
}

function defaultTimer(run: () => Promise<void>, delayMs: number): { cancel(): void } {
  const timer = setTimeout(() => void run(), Math.min(Math.max(0, delayMs), 2_147_483_647));
  timer.unref?.();
  return { cancel: () => clearTimeout(timer) };
}

export class ProductionCacheKeepalive {
  readonly #options: ProductionCacheKeepaliveOptions;
  readonly #timers = new Map<string, { cancel(): void }>();
  readonly #setTimer: NonNullable<ProductionCacheKeepaliveOptions["setTimer"]>;
  #started = false;
  #stopped = false;
  readonly #pending = new Set<Promise<void>>();

  constructor(options: ProductionCacheKeepaliveOptions) {
    this.#options = options;
    this.#setTimer = options.setTimer ?? defaultTimer;
  }

  async remember(request: RuntimeRequest, snapshot: CacheKeepaliveSnapshot): Promise<void> {
    if (request.threadId === null) return;
    const { ownerId, agentId } = this.#options;
    if (request.ownerId !== ownerId || request.agentId !== agentId) return;
    const payload = await this.#options.protector.protect({
      ownerId,
      agentId,
      ref: this.#options.ids.next("cache-keepalive-request"),
      dataClassification: request.dataClassification,
      contentType: "application/json",
      plaintext: new TextEncoder().encode(JSON.stringify(snapshot.request)),
      createdAt: this.#options.now(),
    });
    await this.#options.store.remember({
      ownerId,
      agentId,
      threadId: request.threadId,
      modelRef: snapshot.modelRef,
      provider: snapshot.provider,
      model: snapshot.model,
      retentionMs: snapshot.retentionMs,
      promptTokens: snapshot.promptTokens,
      sentAt: snapshot.sentAt,
      nextAt: snapshot.nextAt,
      rewriteCostMicros: snapshot.rewriteCostMicros,
      payload,
    });
    if (this.#started) await this.#reschedule();
  }

  async start(): Promise<void> {
    if (this.#started || this.#stopped) return;
    this.#started = true;
    await this.#reschedule();
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    for (const timer of this.#timers.values()) timer.cancel();
    this.#timers.clear();
    await Promise.allSettled([...this.#pending]);
  }

  async #reschedule(): Promise<void> {
    const states = await this.#options.store.active({
      ownerId: this.#options.ownerId,
      agentId: this.#options.agentId,
    });
    for (const timer of this.#timers.values()) timer.cancel();
    this.#timers.clear();
    if (this.#stopped) return;
    for (const state of states) this.#schedule(state);
  }

  #schedule(state: CacheKeepaliveState): void {
    const delayMs = Date.parse(state.nextAt) - Date.parse(this.#options.now());
    this.#timers.set(
      state.threadId,
      this.#setTimer(() => {
        this.#timers.delete(state.threadId);
        const work = this.#fire(state)
          .catch(this.#options.onFailure)
          .finally(() => this.#pending.delete(work));
        this.#pending.add(work);
        return work;
      }, delayMs),
    );
  }

  async #fire(state: CacheKeepaliveState): Promise<void> {
    if (this.#stopped || state.payloadRef === null) return;
    const payloadRef = state.payloadRef;
    const stop = (reason: CacheKeepaliveStopReason) =>
      this.#options.store.stop({
        ownerId: this.#options.ownerId,
        agentId: this.#options.agentId,
        threadId: state.threadId,
        payloadRef,
        at: this.#options.now(),
        reason,
      });
    const lateAfterMs = cacheKeepaliveLateAfterMs(state.retentionMs);
    const now = this.#options.now();
    if (lateAfterMs === undefined || Date.parse(now) > Date.parse(state.sentAt) + lateAfterMs) {
      await stop("expired");
      return;
    }
    if (state.spentMicros >= state.rewriteCostMicros) {
      await stop("spent_more_than_a_rewrite");
      return;
    }
    await this.#options.assertActive();
    const stored = await this.#options.payloads.get(payloadRef);
    if (stored === undefined || !isModelVisible(stored.dataClassification)) {
      await stop("cannot_replay");
      return;
    }
    const request = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(
        await this.#options.protector.unprotect({
          ownerId: this.#options.ownerId,
          agentId: this.#options.agentId,
          payload: stored,
        }),
      ),
    ) as unknown;
    const threadId = state.threadId as ThreadId;
    const runId = `cache-keepalive:${this.#options.ids.next("cache-keepalive")}` as RunId;
    const executionLease = this.#options.executionLease(threadId);
    const { fence, lease } = this.#options.authority();
    const admission: ModelInvocationAdmissionResolver = (scope) => ({
      context: { ownerId: scope.ownerId, agentId: scope.agentId, runId, executionLease },
      begin: async (input) => ({
        disposition: "fresh" as const,
        identity: Object.freeze<ModelInvocationIdentity>({
          ownerId: scope.ownerId,
          agentId: scope.agentId,
          runId,
          logicalSlot: input.logicalSlot,
          sequence: 1,
          invocationId: runId,
          modelRef: input.modelRef,
          provider: input.provider,
          model: input.model,
          modelVersion: input.modelVersion,
          dataClassification: input.dataClassification,
          source: input.source,
          ordinal: input.ordinal,
          pricing: input.pricing,
          pricingFingerprint: "",
          estimatedCostMicros: input.estimatedCostMicros,
          budgetAccountId: "cache-keepalive",
          budgetOperationKey: runId,
          authority: fence,
          authorityLease: lease,
          executionLease,
          status: "reserved",
          reservedAt: this.#options.now(),
          startedAt: null,
          observedAt: null,
          settledAt: null,
          releasedAt: null,
          actualCostMicros: null,
          reasonCode: null,
        }),
        permit: UNMETERED_PERMIT,
      }),
    });
    let outcome: CacheWarmOutcome;
    try {
      outcome = await this.#options.warm({
        ownerId: this.#options.ownerId,
        agentId: this.#options.agentId,
        threadId,
        runId,
        executionLease,
        dataClassification: stored.dataClassification as DataClassification,
        modelRef: state.modelRef,
        request,
        admission,
      });
    } catch (error) {
      await stop("failed");
      throw error;
    }
    const sentAt = this.#options.now();
    const delayMs = cacheKeepaliveDelayMs(state.retentionMs);
    if (outcome.costMicros !== undefined && delayMs !== undefined) {
      const counted = await this.#options.store.warmed({
        ownerId: this.#options.ownerId,
        agentId: this.#options.agentId,
        threadId: state.threadId,
        payloadRef,
        sentAt,
        nextAt: new Date(Date.parse(sentAt) + delayMs).toISOString(),
        costMicros: outcome.costMicros,
      });
      if (!counted) return;
    }
    if (outcome.outcome === "stop" || delayMs === undefined) {
      await stop(outcome.outcome === "stop" ? outcome.reason : "cannot_replay");
      return;
    }
    if (!this.#stopped) await this.#reschedule();
  }
}
