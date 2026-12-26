import {
  type ClockPort,
  INBOX_LOOP_DEFAULTS,
  type InboxConversation,
  type InboxStorePort,
  type PayloadProtectorPort,
  type PayloadStorePort,
  type StoredInboxEvent,
} from "@himawari-agent/application";
import {
  clip,
  INBOX_MAX_ATTEMPTS,
  type InboxScope,
  type InboxSource,
  type ProductionInbox,
} from "./production-inbox.js";
import {
  type ModelOutageBreaker,
  type RetryBackoffSettings,
  retryDelayMs,
} from "./retry-backoff.js";

const STORED_OUTCOME = /^[a-z][a-z0-9_]{0,31}$/u;

const storableResult = (result: {
  readonly outcome: string;
  readonly reasonCode: string;
  readonly runId: string | null;
}): boolean =>
  STORED_OUTCOME.test(result.outcome) &&
  result.reasonCode.length > 0 &&
  (result.runId === null || (result.runId.length > 0 && result.runId.length <= 256));

export interface InboxDeliveryEvent {
  readonly entry: StoredInboxEvent;
  readonly source: InboxSource;
  readonly summary: string;
}

export type InboxDeliveryResult =
  | {
      readonly status: "handled";
      readonly outcome: string;
      readonly reasonCode: string;
      readonly runId: string | null;
      readonly each?: Readonly<
        Record<string, { readonly outcome: string; readonly runId: string | null }>
      >;
      readonly unfinished?: {
        readonly entryIds: readonly string[];
        readonly reasonCode: string;
      };
    }
  | { readonly status: "retry"; readonly reasonCode: string; readonly runId?: string }
  | { readonly status: "yield" };

export interface InboxDelivery {
  deliver(input: {
    readonly threadId: string | null;
    readonly fromOwner: boolean;
    readonly events: readonly InboxDeliveryEvent[];
    readonly noteRun: (runId: string) => Promise<void>;
    readonly signal: AbortSignal;
  }): Promise<InboxDeliveryResult>;
  gaveUp?(input: { readonly entry: StoredInboxEvent; readonly runId: string }): Promise<void>;
  sweep?(): Promise<number | null>;
  settleProjects?(): Promise<void>;
}

export interface InboxWorkerOptions {
  readonly scope: InboxScope;
  readonly inbox: Pick<ProductionInbox, "limits" | "maintain" | "sources">;
  readonly store: InboxStorePort;
  readonly payloads: PayloadStorePort;
  readonly protector: PayloadProtectorPort;
  readonly clock: ClockPort;
  readonly delivery: InboxDelivery;
  readonly eventsPerRun?: number;
  readonly maxAttempts?: number;
  readonly retry?: () => RetryBackoffSettings;
  readonly random?: () => number;
  readonly model?: Pick<ModelOutageBreaker, "settle" | "down" | "allows">;
  readonly onFailure?: (entryId: string, error: unknown) => void;
}

const DEFAULT_RETRY: RetryBackoffSettings = Object.freeze({
  firstRetryMs: INBOX_LOOP_DEFAULTS.firstRetrySeconds * 1000,
  longestRetryMs: INBOX_LOOP_DEFAULTS.longestRetryMinutes * 60_000,
});

export interface InboxClaim {
  readonly threadId: string | null;
  readonly fromOwner: boolean;
  readonly entries: readonly StoredInboxEvent[];
}

export type InboxWorkStep =
  | {
      readonly status: "done";
      readonly entryIds: readonly string[];
      readonly result: "handled" | "retry" | "yield" | "failed";
    }
  | { readonly status: "aborted"; readonly entryIds: readonly string[] }
  | { readonly status: "unsettled"; readonly entryIds: readonly string[] };

export class ProductionInboxWorker {
  readonly #options: InboxWorkerOptions;
  readonly #inHand = new Set<string>();
  #restarted = false;
  #lookAgainInMs: number | null = null;
  #settling: Promise<void> | undefined;
  #settleAgain = false;

  constructor(options: InboxWorkerOptions) {
    this.#options = options;
  }

  #report(entryId: string, error: unknown): void {
    try {
      this.#options.onFailure?.(entryId, error);
    } catch {}
  }

  get lookAgainInMs(): number | null {
    return this.#lookAgainInMs;
  }

  async lookAgain(): Promise<void> {
    this.#lookAgainInMs =
      (await this.#options.delivery.sweep?.().catch((error: unknown) => {
        this.#report("", error);
        return null;
      })) ?? null;
  }

  #settleProjects(): void {
    const { delivery } = this.#options;
    if (!delivery.settleProjects) return;
    if (this.#settling) {
      this.#settleAgain = true;
      return;
    }
    this.#settling = delivery
      .settleProjects()
      .catch((error: unknown) => this.#report("", error))
      .finally(() => {
        this.#settling = undefined;
        if (!this.#settleAgain) return;
        this.#settleAgain = false;
        this.#settleProjects();
      });
  }

  async finishSettling(): Promise<void> {
    while (this.#settling) {
      this.#settleAgain = false;
      await this.#settling;
    }
  }

  async claim(skip: readonly InboxConversation[] = []): Promise<InboxClaim | undefined> {
    const { store, scope, clock } = this.#options;
    await this.#options.inbox
      .maintain({ inHand: [...this.#inHand] })
      .catch((error: unknown) => this.#report("", error));
    await this.lookAgain();
    this.#settleProjects();
    if (!this.#restarted) {
      await store.releaseRunning({
        ...scope,
        sourceKinds: this.#options.inbox.sources
          .list()
          .filter((source) => source.contentInThread)
          .map((source) => source.kind),
        now: clock.now(),
      });
      this.#restarted = true;
    }
    const fromOwnerOnly = this.#options.model ? !this.#options.model.allows(clock.now()) : false;
    const limit = this.#options.eventsPerRun ?? INBOX_LOOP_DEFAULTS.eventsPerRun;
    const entries = await store.claimBatch({
      ...scope,
      now: clock.now(),
      limit,
      skip,
      ...(fromOwnerOnly ? { fromOwnerOnly } : {}),
    });
    const first = entries[0];
    if (!first) return undefined;
    return Object.freeze({ threadId: first.threadId, fromOwner: first.fromOwner, entries });
  }

  async handle(
    claim: InboxClaim,
    signal: AbortSignal = new AbortController().signal,
  ): Promise<InboxWorkStep> {
    const ids = claim.entries.map((entry) => entry.id);
    for (const id of ids) this.#inHand.add(id);
    try {
      return await this.#handle(claim, signal);
    } finally {
      for (const id of ids) this.#inHand.delete(id);
    }
  }

  async #handle(claim: InboxClaim, signal: AbortSignal): Promise<InboxWorkStep> {
    const { store, scope, clock } = this.#options;
    const ids = claim.entries.map((entry) => entry.id);
    const maxAttempts = this.#options.maxAttempts ?? INBOX_MAX_ATTEMPTS;
    const settle = async (
      entryIds: readonly string[],
      to: "done" | "failed",
      outcome: string | null,
      reasonCode: string,
      runId: string | null,
    ) => {
      if (entryIds.length === 0) return;
      await store.finish({
        ...scope,
        ids: entryIds,
        to,
        outcome,
        reasonCode: reasonCode.slice(0, 64),
        runId,
        now: clock.now(),
      });
    };
    const putBack = async (
      entries: readonly StoredInboxEvent[],
      reasonCode: string,
      keepRun: boolean,
      runId?: string,
    ) => {
      const model = this.#options.model;
      if (model) {
        await model.settle().catch((error: unknown) => this.#report(ids[0] ?? "", error));
        if (model.down()) {
          await store.release({
            ...scope,
            ids: entries.map((entry) => entry.id),
            failed: false,
            keepRun,
            retryAt: null,
            now: clock.now(),
          });
          return;
        }
      }
      const settings = this.#options.retry?.() ?? DEFAULT_RETRY;
      const now = clock.now();
      for (const entry of entries) {
        const failures = entry.failures + 1;
        if (failures >= maxAttempts) {
          await settle([entry.id], "failed", null, reasonCode, null);
          const lastRun = runId ?? entry.runId;
          if (lastRun !== null)
            await this.#options.delivery
              .gaveUp?.({ entry, runId: lastRun })
              .catch((error: unknown) => this.#report(entry.id, error));
          continue;
        }
        const retryAt = new Date(
          Date.parse(now) + retryDelayMs(failures, settings, this.#options.random),
        ).toISOString();
        await store.release({ ...scope, ids: [entry.id], failed: true, keepRun, retryAt, now });
      }
    };
    try {
      const events: InboxDeliveryEvent[] = [];
      for (const entry of claim.entries) {
        const source = this.#options.inbox.sources.get(entry.sourceKind);
        if (!source) {
          await settle([entry.id], "failed", null, "source_unregistered", null);
          continue;
        }
        let summary = source.contentInThread ? "" : await this.#summary(entry);
        if (summary === undefined && source.reread) {
          const again = await source.reread(entry.sourceRef, signal);
          if (again.kind === "gone") {
            await settle([entry.id], "done", "silent", "source_gone", null);
            continue;
          }
          if (again.kind === "unreadable") {
            await putBack([entry], "source_unreadable", false);
            continue;
          }
          summary = clip(again.summary, this.#options.inbox.limits.summaryCharacters);
        }
        if (summary === undefined) {
          await settle([entry.id], "failed", null, "summary_missing", null);
          continue;
        }
        events.push({ entry, source, summary });
      }
      if (events.length === 0) return { status: "done", entryIds: ids, result: "failed" };
      const deliveredIds = events.map((event) => event.entry.id);
      const result = await this.#options.delivery.deliver({
        threadId: claim.threadId,
        fromOwner: claim.fromOwner,
        events,
        noteRun: async (runId) => {
          await store.noteRun({ ...scope, ids: deliveredIds, runId, now: clock.now() });
        },
        signal,
      });
      if (result.status === "handled") {
        const recorded = (to: Parameters<typeof settle>): Promise<boolean> =>
          settle(...to).then(
            () => true,
            (error: unknown) => {
              this.#report(deliveredIds[0] ?? "", error);
              return false;
            },
          );
        const groups = new Map<string, { result: typeof result; ids: string[] }>();
        const unfinished = new Set(result.unfinished?.entryIds ?? []);
        for (const id of deliveredIds) {
          if (unfinished.has(id)) continue;
          const own = result.each?.[id];
          const each = own ? { ...result, outcome: own.outcome, runId: own.runId } : result;
          const key = JSON.stringify([each.outcome, each.runId]);
          const group = groups.get(key) ?? { result: each, ids: [] };
          group.ids.push(id);
          groups.set(key, group);
        }
        for (const group of groups.values()) {
          const settled: Parameters<typeof settle> = storableResult(group.result)
            ? [group.ids, "done", group.result.outcome, group.result.reasonCode, group.result.runId]
            : [group.ids, "done", null, "result_invalid", null];
          if (!storableResult(group.result))
            this.#report(group.ids[0] ?? "", new Error("Inbox delivery result is invalid"));
          if (!(await recorded(settled)) && !(await recorded(settled)))
            return { status: "unsettled", entryIds: ids };
        }
        if (result.unfinished)
          await putBack(
            claim.entries.filter(({ id }) => unfinished.has(id)),
            result.unfinished.reasonCode,
            false,
            result.runId ?? undefined,
          );
        return { status: "done", entryIds: ids, result: "handled" };
      }
      if (result.status === "yield") {
        await store.release({
          ...scope,
          ids: deliveredIds,
          failed: false,
          retryAt: null,
          now: clock.now(),
        });
        return { status: "done", entryIds: ids, result: "yield" };
      }
      await putBack(claim.entries, result.reasonCode, false, result.runId);
      return { status: "done", entryIds: ids, result: "retry" };
    } catch (error) {
      this.#report(ids[0] ?? "", error);
      if (signal.aborted) {
        await store
          .release({
            ...scope,
            ids,
            failed: false,
            keepRun: true,
            retryAt: null,
            now: clock.now(),
          })
          .catch((releaseError: unknown) => this.#report(ids[0] ?? "", releaseError));
        return { status: "aborted", entryIds: ids };
      }
      try {
        await putBack(claim.entries, "delivery_failed", true);
        return { status: "done", entryIds: ids, result: "retry" };
      } catch (settleError) {
        this.#report(ids[0] ?? "", settleError);
        return { status: "unsettled", entryIds: ids };
      }
    }
  }

  async #summary(entry: StoredInboxEvent): Promise<string | undefined> {
    if (entry.summaryRef === null) return undefined;
    const payload = await this.#options.payloads.get(entry.summaryRef as never);
    if (!payload) return undefined;
    return new TextDecoder("utf-8", { fatal: false }).decode(
      await this.#options.protector.unprotect({ ...this.#options.scope, payload }),
    );
  }
}

type InboxLoopWorker = Pick<ProductionInboxWorker, "claim" | "handle"> &
  Partial<Pick<ProductionInboxWorker, "lookAgain" | "lookAgainInMs" | "finishSettling">>;

const FIRST_LOOK_AFTER_FAILURE_MS = 1_000;

export class InboxLoop {
  readonly #worker: InboxLoopWorker;
  readonly #intervalMs: number;
  readonly #onFailure: (error: unknown) => void;
  readonly #inflight = new Set<Promise<void>>();
  #timer: ReturnType<typeof setTimeout> | undefined;
  #controller: AbortController | undefined;
  #ticking: Promise<void> | undefined;
  #again = false;
  #dueAt = 0;
  #failedLooks = 0;

  constructor(options: {
    readonly worker: InboxLoopWorker;
    readonly intervalMs: number;
    readonly onFailure: (error: unknown) => void;
  }) {
    this.#worker = options.worker;
    this.#intervalMs = options.intervalMs;
    this.#onFailure = options.onFailure;
  }

  start(): void {
    if (this.#controller) return;
    this.#controller = new AbortController();
    this.wake();
  }

  wake(): void {
    const controller = this.#controller;
    if (!controller || controller.signal.aborted) return;
    if (this.#ticking) {
      this.#again = true;
      return;
    }
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#ticking = this.#tick(controller.signal).finally(() => {
      this.#ticking = undefined;
      if (this.#again) {
        this.#again = false;
        this.wake();
      }
    });
  }

  #fail(error: unknown): void {
    try {
      this.#onFailure(error);
    } catch {}
  }

  async #tick(signal: AbortSignal): Promise<void> {
    const started: InboxConversation[] = [];
    for (;;) {
      if (signal.aborted) return;
      let claim: InboxClaim | undefined;
      try {
        claim = await this.#worker.claim(started);
        this.#failedLooks = 0;
      } catch (error) {
        this.#failedLooks += 1;
        this.#fail(error);
        break;
      }
      if (!claim) break;
      const handling: Promise<void> = this.#worker
        .handle(claim, signal)
        .then(
          (step) => step.status === "done" && step.result === "yield",
          (error: unknown) => {
            this.#fail(error);
            return false;
          },
        )
        .then((yielded) => {
          this.#inflight.delete(handling);
          if (!yielded) this.wake();
          else return this.#worker.lookAgain?.().then(() => this.#lookLater(signal));
        });
      this.#inflight.add(handling);
      started.push({ threadId: claim.threadId, fromOwner: claim.fromOwner });
    }
    this.#lookLater(signal);
  }

  #lookLater(signal: AbortSignal): void {
    if (signal.aborted) return;
    const delayMs = Math.min(
      this.#intervalMs,
      this.#worker.lookAgainInMs ?? this.#intervalMs,
      this.#failedLooks === 0
        ? this.#intervalMs
        : retryDelayMs(this.#failedLooks, {
            firstRetryMs: FIRST_LOOK_AFTER_FAILURE_MS,
            longestRetryMs: this.#intervalMs,
          }),
    );
    const dueAt = Date.now() + delayMs;
    if (this.#timer) {
      if (this.#dueAt <= dueAt) return;
      clearTimeout(this.#timer);
    }
    this.#dueAt = dueAt;
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      this.wake();
    }, delayMs);
    this.#timer.unref?.();
  }

  async stop(): Promise<void> {
    this.#controller?.abort();
    this.#controller = undefined;
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = undefined;
    await this.#ticking?.catch(() => undefined);
    await Promise.all([...this.#inflight]);
    await this.#worker.finishSettling?.();
  }
}
