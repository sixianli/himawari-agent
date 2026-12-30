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
  type RuntimeHistoryReference,
  type RuntimeHistoryState,
  type RuntimeRequest,
} from "@himawari-agent/application";
import {
  type CacheKeepaliveSnapshot,
  type CacheWarmInput,
  type CacheWarmOutcome,
  cacheKeepaliveDelayMs,
  cacheKeepaliveLateAfterMs,
  type IdleCompactionInput,
  type IdleCompactionOutcome,
  parseCacheKeepaliveRequest,
} from "@himawari-agent/runtime-pi";

type OwnerId = RuntimeRequest["ownerId"];
type AgentId = RuntimeRequest["agentId"];
type ThreadId = NonNullable<RuntimeRequest["threadId"]>;
type RunId = RuntimeRequest["runId"];
type ExecutionLease = RuntimeRequest["executionLease"];
type ProductAuthorityFence = ModelInvocationIdentity["authority"];

export function requestOutsideARun(options: {
  readonly runId: RunId;
  readonly invocationId: string;
  readonly purpose: "cache-keepalive" | "idle-compaction" | "ask-ahead";
  readonly executionLease: ExecutionLease;
  readonly authority: ReturnType<ProductionCacheKeepaliveOptions["authority"]>;
  readonly now: () => string;
}): ModelInvocationAdmissionResolver {
  const { runId, invocationId, purpose, executionLease, authority, now } = options;
  return (scope) => ({
    context: { ownerId: scope.ownerId, agentId: scope.agentId, runId, executionLease },
    begin: async (input) => ({
      disposition: "fresh" as const,
      identity: Object.freeze<ModelInvocationIdentity>({
        ownerId: scope.ownerId,
        agentId: scope.agentId,
        runId,
        logicalSlot: input.logicalSlot,
        sequence: 1,
        invocationId,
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
        budgetAccountId: purpose,
        budgetOperationKey: runId,
        authority: authority.fence,
        authorityLease: authority.lease,
        executionLease,
        status: "reserved",
        reservedAt: now(),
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
}

const UNMETERED_PERMIT = Object.freeze({
  assertActive: async () => undefined,
  markStarted: async () => undefined,
  releaseReserved: async () => undefined,
  settle: async () => undefined,
  settleRejected: async () => undefined,
  markUnknown: async () => undefined,
});

export interface IdleCompactionObservation {
  readonly runId: string;
  readonly when: "idle" | "ahead";
  readonly outcome: "compacted" | "abandoned" | "failed";
  readonly promptTokens: number;
  readonly promptTokensAfter?: number;
  readonly reason?: string;
}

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
  readonly idleCompaction: {
    readonly history: (threadId: ThreadId) => Promise<RuntimeHistoryState | undefined>;
    readonly compact: (input: IdleCompactionInput) => Promise<IdleCompactionOutcome>;
    readonly save: (
      base: RuntimeHistoryReference,
      messages: readonly unknown[],
    ) => Promise<unknown>;
    readonly cache: (
      input: CacheWarmInput & { readonly history: readonly unknown[] },
    ) => Promise<CacheKeepaliveSnapshot | undefined>;
    readonly onOutcome: (observation: IdleCompactionObservation) => void;
  };
  readonly mainModel?: {
    consider(): Promise<void>;
    afterCompaction(compactedOn: string): Promise<boolean>;
  };
  readonly onFailure: (error: unknown) => void;
  readonly setTimer?: (run: () => Promise<void>, delayMs: number) => { cancel(): void };
}

function defaultTimer(run: () => Promise<void>, delayMs: number): { cancel(): void } {
  const timer = setTimeout(() => void run(), Math.min(Math.max(0, delayMs), 2_147_483_647));
  timer.unref?.();
  return { cancel: () => clearTimeout(timer) };
}

export interface CompactionPause {
  stillWriting(runIds: readonly string[]): boolean;
  end(): void;
}

function count(counts: Map<string, number>, key: string, change: 1 | -1): void {
  const next = (counts.get(key) ?? 0) + change;
  if (next > 0) counts.set(key, next);
  else counts.delete(key);
}

type KeptRequest = Pick<CacheKeepaliveState, "threadId" | "modelRef" | "promptTokens">;

interface LatestRequest {
  readonly state: KeptRequest;
  readonly payloadRef: string;
  readonly dataClassification: DataClassification;
  readonly request: CacheKeepaliveSnapshot["request"];
}

interface AheadCompaction {
  readonly abort: AbortController;
  readonly runId: string;
  readonly promptTokens: number;
  latest: LatestRequest;
  swapping: boolean;
  messagesLater?: (history: readonly unknown[]) => readonly unknown[] | undefined;
}

export class ProductionCacheKeepalive {
  readonly #options: ProductionCacheKeepaliveOptions;
  readonly #timers = new Map<string, { cancel(): void }>();
  readonly #turnsRunning = new Map<string, number>();
  readonly #runsInTurn = new Map<string, number>();
  readonly #newestTurn = new Map<string, object>();
  readonly #compacting = new Map<string, AbortController>();
  readonly #ahead = new Map<string, AheadCompaction>();
  #pauses = 0;
  readonly #setTimer: NonNullable<ProductionCacheKeepaliveOptions["setTimer"]>;
  #started = false;
  #stopped = false;
  readonly #pending = new Set<Promise<void>>();

  constructor(options: ProductionCacheKeepaliveOptions) {
    this.#options = options;
    this.#setTimer = options.setTimer ?? defaultTimer;
  }

  turnStarted(request: Pick<RuntimeRequest, "threadId" | "runId">): () => void {
    const { threadId, runId } = request;
    if (threadId === null) return () => undefined;
    count(this.#turnsRunning, threadId, 1);
    count(this.#runsInTurn, runId, 1);
    this.#compacting.get(threadId)?.abort();
    const turn = {};
    this.#newestTurn.set(threadId, turn);
    return () => {
      count(this.#turnsRunning, threadId, -1);
      count(this.#runsInTurn, runId, -1);
      if (this.#newestTurn.get(threadId) !== turn) return;
      this.#newestTurn.delete(threadId);
      this.#swapBetweenTurns(threadId);
    };
  }

  pauseCompaction(): CompactionPause {
    this.#pauses += 1;
    for (const compacting of this.#compacting.values()) compacting.abort();
    for (const threadId of [...this.#ahead.keys()]) this.#dropAhead(threadId);
    return {
      stillWriting: (runIds) =>
        this.#compacting.size > 0 || runIds.some((runId) => this.#runsInTurn.has(runId)),
      end: () => {
        this.#pauses -= 1;
      },
    };
  }

  async keptWarmUntil(
    request: Pick<RuntimeRequest, "ownerId" | "agentId" | "threadId">,
  ): Promise<number | undefined> {
    const { ownerId, agentId } = this.#options;
    if (request.threadId === null || request.ownerId !== ownerId || request.agentId !== agentId)
      return undefined;
    const kept = (await this.#options.store.active({ ownerId, agentId })).find(
      (state) => state.threadId === request.threadId,
    );
    return kept === undefined ? undefined : Date.parse(kept.sentAt) + kept.retentionMs;
  }

  async historyStillCached(): Promise<boolean> {
    if (this.#turnsRunning.size > 0) return true;
    const { ownerId, agentId, store, now } = this.#options;
    const at = Date.parse(now());
    return (await store.active({ ownerId, agentId })).some(
      ({ sentAt, retentionMs }) => Date.parse(sentAt) + retentionMs > at,
    );
  }

  async remember(
    request: Pick<RuntimeRequest, "ownerId" | "agentId" | "threadId" | "dataClassification">,
    snapshot: CacheKeepaliveSnapshot,
  ): Promise<void> {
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
    const latest: LatestRequest = {
      state: {
        threadId: request.threadId,
        modelRef: snapshot.modelRef,
        promptTokens: snapshot.promptTokens,
      },
      payloadRef: payload.ref,
      dataClassification: request.dataClassification,
      request: snapshot.request,
    };
    if (snapshot.compactAhead) this.#compactAhead(latest);
    else this.#dropAhead(request.threadId);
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
    for (const compacting of this.#compacting.values()) compacting.abort();
    for (const { abort } of this.#ahead.values()) abort.abort();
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
        return this.#track(this.#fire(state));
      }, delayMs),
    );
  }

  #track(started: Promise<void>): Promise<void> {
    const work = started.catch(this.#options.onFailure).finally(() => this.#pending.delete(work));
    this.#pending.add(work);
    return work;
  }

  #dropAhead(threadId: string): void {
    this.#ahead.get(threadId)?.abort.abort();
    this.#ahead.delete(threadId);
  }

  #compactAhead(latest: LatestRequest): void {
    if (this.#stopped || this.#pauses > 0) return;
    const { threadId, promptTokens } = latest.state;
    const writing = this.#ahead.get(threadId);
    if (writing !== undefined) {
      writing.latest = latest;
      return;
    }
    const input = this.#idleRequest(
      "idle-compaction",
      latest.state,
      latest.dataClassification,
      latest.request,
    );
    const ahead: AheadCompaction = {
      abort: new AbortController(),
      runId: input.runId,
      promptTokens,
      latest,
      swapping: false,
    };
    this.#ahead.set(threadId, ahead);
    void this.#track(
      this.#writeAhead(ahead, input).catch((error: unknown) => {
        this.#forget(ahead);
        throw error;
      }),
    );
  }

  #forget(ahead: AheadCompaction): void {
    const { threadId } = ahead.latest.state;
    if (this.#ahead.get(threadId) === ahead) this.#ahead.delete(threadId);
  }

  #observeAhead(
    { runId, promptTokens }: AheadCompaction,
    outcome: IdleCompactionObservation["outcome"],
    details: Pick<IdleCompactionObservation, "promptTokensAfter" | "reason"> = {},
  ): void {
    this.#options.idleCompaction.onOutcome({
      runId,
      when: "ahead",
      outcome,
      promptTokens,
      ...details,
    });
  }

  async #writeAhead(ahead: AheadCompaction, input: CacheWarmInput): Promise<void> {
    const { history, compact } = this.#options.idleCompaction;
    const saved = await history(input.threadId);
    if (saved?.reference === undefined) {
      this.#forget(ahead);
      return;
    }
    const result = await compact({
      ...input,
      signal: ahead.abort.signal,
      ahead: true,
      history: saved.messages,
      promptTokens: ahead.promptTokens,
    });
    if (result.outcome === "compacted" && !ahead.abort.signal.aborted) {
      ahead.messagesLater = result.messagesLater;
      if (!this.#newestTurn.has(input.threadId)) await this.#swap(ahead);
      return;
    }
    this.#forget(ahead);
    if (result.outcome === "failed") this.#observeAhead(ahead, "failed", { reason: result.reason });
    else if (result.outcome !== "not_needed") this.#observeAhead(ahead, "abandoned");
  }

  #swapBetweenTurns(threadId: string): void {
    const ahead = this.#ahead.get(threadId);
    if (ahead?.messagesLater === undefined || this.#stopped) return;
    void this.#track(this.#swap(ahead));
  }

  async #swap(ahead: AheadCompaction): Promise<void> {
    if (ahead.swapping) return;
    ahead.swapping = true;
    const threadId = ahead.latest.state.threadId as ThreadId;
    const abort = new AbortController();
    this.#compacting.set(threadId, abort);
    try {
      const { history, save } = this.#options.idleCompaction;
      const saved = await history(threadId);
      if (saved?.reference === undefined || this.#newestTurn.has(threadId)) return;
      const messages = ahead.messagesLater?.(saved.messages);
      if (messages === undefined) {
        this.#forget(ahead);
        return;
      }
      await this.#options.assertActive();
      if (ahead.abort.signal.aborted) return;
      await save(saved.reference, messages);
      const { latest } = ahead;
      const next = await this.#cacheShorter(
        latest.state,
        latest.dataClassification,
        latest.request,
        messages,
        latest.request.keepWarm ?? true,
        abort.signal,
        () =>
          this.#options.store.stop({
            ownerId: this.#options.ownerId,
            agentId: this.#options.agentId,
            threadId,
            payloadRef: latest.payloadRef,
            at: this.#options.now(),
            reason: "superseded",
          }),
      );
      this.#observeAhead(ahead, "compacted", next ? { promptTokensAfter: next } : {});
    } finally {
      if (this.#compacting.get(threadId) === abort) this.#compacting.delete(threadId);
      ahead.swapping = false;
    }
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
    await this.#options.mainModel?.consider();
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
    const keepWarm = parseCacheKeepaliveRequest(request).keepWarm ?? true;
    if (keepWarm) {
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
    }
    const threadId = state.threadId as ThreadId;
    const free = this.#pauses === 0 && !this.#turnsRunning.has(threadId);
    if (state.warmCount === 0 && free && !this.#ahead.has(threadId)) {
      const settled = await this.#compact(
        state,
        stored.dataClassification as DataClassification,
        request,
        keepWarm,
        () => stop("superseded"),
      );
      if (settled) return;
    }
    if (!keepWarm) {
      await stop("cannot_replay");
      return;
    }
    let outcome: CacheWarmOutcome;
    try {
      outcome = await this.#options.warm(
        this.#idleRequest(
          "cache-keepalive",
          state,
          stored.dataClassification as DataClassification,
          request,
        ),
      );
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

  async #compact(
    state: CacheKeepaliveState,
    dataClassification: DataClassification,
    request: unknown,
    keepWarm: boolean,
    stopKeeping: () => Promise<boolean>,
  ): Promise<boolean> {
    const threadId = state.threadId as ThreadId;
    const { history, compact, save, onOutcome } = this.#options.idleCompaction;
    const abort = new AbortController();
    this.#compacting.set(threadId, abort);
    try {
      const saved = await history(threadId);
      if (saved?.reference === undefined) return false;
      const input = this.#idleRequest("idle-compaction", state, dataClassification, request);
      const observed = (
        outcome: IdleCompactionObservation["outcome"],
        details: Pick<IdleCompactionObservation, "promptTokensAfter" | "reason"> = {},
      ) =>
        onOutcome({
          runId: input.runId,
          when: "idle",
          outcome,
          promptTokens: state.promptTokens,
          ...details,
        });
      const result = await compact({
        ...input,
        signal: abort.signal,
        history: saved.messages,
        promptTokens: state.promptTokens,
      });
      if (result.outcome === "not_needed") return false;
      if (result.outcome === "failed") {
        observed("failed", { reason: result.reason });
        return false;
      }
      if (result.outcome !== "compacted" || abort.signal.aborted) {
        observed("abandoned");
        return true;
      }
      await this.#options.assertActive();
      await save(saved.reference, result.messages);
      const next = await this.#cacheShorter(
        state,
        dataClassification,
        request,
        result.messages,
        keepWarm,
        abort.signal,
        stopKeeping,
      );
      observed("compacted", next ? { promptTokensAfter: next } : {});
      return true;
    } finally {
      if (this.#compacting.get(threadId) === abort) this.#compacting.delete(threadId);
    }
  }

  async #cacheShorter(
    state: KeptRequest,
    dataClassification: DataClassification,
    request: unknown,
    messages: readonly unknown[],
    keepWarm: boolean,
    signal: AbortSignal,
    stopKeeping: () => Promise<boolean>,
  ): Promise<number | undefined> {
    const switched =
      !signal.aborted &&
      ((await this.#options.mainModel?.afterCompaction(state.modelRef)) ?? false);
    const next =
      signal.aborted || switched || !keepWarm
        ? undefined
        : await this.#options.idleCompaction.cache({
            ...this.#idleRequest("cache-keepalive", state, dataClassification, request),
            signal,
            history: messages,
          });
    if (signal.aborted) return next?.promptTokens;
    if (next === undefined) await stopKeeping();
    else
      await this.remember(
        {
          ownerId: this.#options.ownerId,
          agentId: this.#options.agentId,
          threadId: state.threadId as ThreadId,
          dataClassification,
        },
        next,
      );
    return next?.promptTokens;
  }

  #idleRequest(
    purpose: "cache-keepalive" | "idle-compaction",
    state: KeptRequest,
    dataClassification: DataClassification,
    request: unknown,
  ): CacheWarmInput {
    const threadId = state.threadId as ThreadId;
    const runId = `${purpose}:${this.#options.ids.next(purpose)}` as RunId;
    const executionLease = this.#options.executionLease(threadId);
    const admission = requestOutsideARun({
      runId,
      invocationId: runId,
      purpose,
      executionLease,
      authority: this.#options.authority(),
      now: this.#options.now,
    });
    return {
      ownerId: this.#options.ownerId,
      agentId: this.#options.agentId,
      threadId,
      runId,
      executionLease,
      dataClassification,
      modelRef: state.modelRef,
      request,
      admission,
    };
  }
}
