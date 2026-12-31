import type { ClockPort, RuntimeRequest } from "@himawari-agent/application";
import { type ModelOutageBreaker, retryDelayMs } from "./retry-backoff.js";

export type MemoryWorkRequest = Pick<
  RuntimeRequest,
  "ownerId" | "agentId" | "runId" | "threadId" | "modelRef" | "dataClassification" | "correlationId"
>;

export type MemoryWorkScope = Pick<MemoryWorkRequest, "ownerId" | "agentId">;

export interface MemoryBackgroundSettings {
  readonly checkEveryMs: number;
  readonly firstRetryMs: number;
  readonly longestRetryMs: number;
  readonly lateAfterChecks: number;
}

export const DEFAULT_MEMORY_BACKGROUND_SETTINGS: MemoryBackgroundSettings = Object.freeze({
  checkEveryMs: 60_000,
  firstRetryMs: 60_000,
  longestRetryMs: 60 * 60_000,
  lateAfterChecks: 2,
});

export type MemoryWorkName = "memory-episode" | "memory-dream" | "memory-cascade";

export type MemoryWorkBacklog =
  | {
      readonly kind: "queue";
      readonly count: number;
      readonly oldestAt: string | null;
      readonly more: boolean;
    }
  | {
      readonly kind: "dream";
      readonly state: "off" | "waiting" | "due";
      readonly dueSince: string | null;
      readonly ownerMessagesSince: number;
      readonly ownerMessagesNeeded: number;
    };

export interface MemoryBackgroundWork<Name extends string = MemoryWorkName> {
  readonly name: Name;
  run(request: MemoryWorkRequest): Promise<unknown>;
  held?(): Promise<boolean>;
  backlog(scope: MemoryWorkScope): Promise<MemoryWorkBacklog>;
  stop(): void;
}

export interface MemoryWorkFailure {
  readonly code: string;
  readonly charged: boolean;
}

export interface MemoryBackgroundRetry<Name extends string = MemoryWorkName> {
  readonly name: Name;
  readonly failures: number;
  readonly failedAt: string;
  readonly retryAt: string;
  readonly code: string;
  readonly charged: boolean;
}

export interface MemoryBackgroundState<Name extends string = MemoryWorkName> {
  readonly started: boolean;
  readonly stopping: boolean;
  readonly startedAt: string | null;
  readonly passStartedAt: string | null;
  readonly working: Name | null;
  readonly lastPassAt: string | null;
  readonly nextPassAt: string | null;
  readonly retries: readonly MemoryBackgroundRetry<Name>[];
  readonly held: readonly Name[];
}

export interface ProductionMemoryBackgroundOptions<Name extends string = MemoryWorkName> {
  readonly work: readonly MemoryBackgroundWork<Name>[];
  readonly settings: () => MemoryBackgroundSettings;
  readonly clock: ClockPort;
  readonly paused: () => Promise<boolean>;
  readonly context: (
    latest: MemoryWorkRequest | undefined,
  ) => Promise<MemoryWorkRequest | undefined>;
  readonly onFailure: (name: string, error: unknown) => void;
  readonly onHold?: (name: Name, held: boolean) => void;
  readonly describeFailure: (error: unknown) => MemoryWorkFailure;
  readonly model?: Pick<ModelOutageBreaker, "allows">;
  readonly random?: () => number;
  readonly setTimer?: (run: () => void, ms: number) => { cancel(): void };
}

interface Backoff {
  readonly failures: number;
  readonly failedAt: number;
  readonly retryAt: number;
  readonly failure: MemoryWorkFailure;
}

function systemTimer(run: () => void, ms: number): { cancel(): void } {
  const handle = setTimeout(run, ms);
  handle.unref?.();
  return { cancel: () => clearTimeout(handle) };
}

export class ProductionMemoryBackground<Name extends string = MemoryWorkName> {
  readonly #options: ProductionMemoryBackgroundOptions<Name>;
  readonly #backoff = new Map<Name, Backoff>();
  readonly #held = new Map<Name, boolean>();
  #latest: MemoryWorkRequest | undefined;
  #running: Promise<void> | undefined;
  #again = false;
  #timer: { cancel(): void } | undefined;
  #started = false;
  #stopping = false;
  #startedAt: number | null = null;
  #passStartedAt: number | null = null;
  #working: Name | null = null;
  #lastPassAt: number | null = null;
  #nextPassAt: number | null = null;

  constructor(options: ProductionMemoryBackgroundOptions<Name>) {
    this.#options = options;
  }

  start(): void {
    if (this.#started || this.#stopping) return;
    this.#started = true;
    this.#startedAt = this.#now();
    this.#kick();
  }

  get work(): readonly MemoryBackgroundWork<Name>[] {
    return this.#options.work;
  }

  state(): MemoryBackgroundState<Name> {
    const iso = (at: number | null) => (at === null ? null : new Date(at).toISOString());
    return Object.freeze({
      started: this.#started,
      stopping: this.#stopping,
      startedAt: iso(this.#startedAt),
      passStartedAt: iso(this.#passStartedAt),
      working: this.#working,
      lastPassAt: iso(this.#lastPassAt),
      nextPassAt: this.#running ? null : iso(this.#nextPassAt),
      retries: Object.freeze(
        [...this.#backoff.entries()].map(([name, backoff]) =>
          Object.freeze({
            name,
            failures: backoff.failures,
            failedAt: new Date(backoff.failedAt).toISOString(),
            retryAt: new Date(backoff.retryAt).toISOString(),
            code: backoff.failure.code,
            charged: backoff.failure.charged,
          }),
        ),
      ),
      held: Object.freeze([...this.#held].flatMap(([name, held]) => (held ? [name] : []))),
    });
  }

  async #waitsForExam(work: MemoryBackgroundWork<Name>): Promise<boolean> {
    if (!work.held) return false;
    const held = await work.held();
    if (this.#held.get(work.name) !== held) {
      this.#held.set(work.name, held);
      this.#options.onHold?.(work.name, held);
    }
    if (held) this.#backoff.delete(work.name);
    return held;
  }

  #now(): number {
    return Date.parse(this.#options.clock.now());
  }

  wake(request?: MemoryWorkRequest): void {
    if (request) this.#latest = request;
    if (!this.#started || this.#stopping) return;
    this.#kick();
  }

  idle(): Promise<void> {
    return this.#running ?? Promise.resolve();
  }

  async stop(): Promise<void> {
    this.#stopping = true;
    this.#timer?.cancel();
    this.#timer = undefined;
    for (const work of this.#options.work) work.stop();
    await this.#running;
  }

  #kick(): void {
    if (this.#running) {
      this.#again = true;
      return;
    }
    this.#timer?.cancel();
    this.#timer = undefined;
    this.#nextPassAt = null;
    this.#passStartedAt = this.#now();
    this.#running = this.#pass().finally(() => {
      this.#running = undefined;
      this.#passStartedAt = null;
      this.#working = null;
      this.#lastPassAt = this.#now();
      if (this.#stopping) return;
      if (this.#again) {
        this.#again = false;
        this.#kick();
        return;
      }
      this.#schedule();
    });
  }

  #schedule(): void {
    const now = this.#now();
    const settings = this.#options.settings();
    let wait = settings.checkEveryMs;
    for (const { retryAt } of this.#backoff.values()) wait = Math.min(wait, retryAt - now);
    this.#nextPassAt = now + Math.max(0, wait);
    this.#timer = (this.#options.setTimer ?? systemTimer)(() => this.#kick(), Math.max(0, wait));
  }

  async #pass(): Promise<void> {
    try {
      if (await this.#options.paused()) return;
      if (this.#options.model && !this.#options.model.allows(this.#options.clock.now())) return;
      const request = await this.#options.context(this.#latest);
      if (!request) return;
      for (const work of this.#options.work) {
        if (this.#stopping) return;
        const now = this.#now();
        const backoff = this.#backoff.get(work.name);
        if (backoff && backoff.retryAt > now) continue;
        this.#working = work.name;
        try {
          if (await this.#waitsForExam(work)) continue;
          await work.run(request);
          this.#backoff.delete(work.name);
        } catch (error) {
          if (this.#stopping) return;
          const settings = this.#options.settings();
          const failures = (backoff?.failures ?? 0) + 1;
          const delay = retryDelayMs(
            failures,
            { firstRetryMs: settings.firstRetryMs, longestRetryMs: settings.longestRetryMs },
            this.#options.random,
          );
          const failedAt = this.#now();
          this.#backoff.set(work.name, {
            failures,
            failedAt,
            retryAt: failedAt + delay,
            failure: this.#options.describeFailure(error),
          });
          this.#options.onFailure(work.name, error);
        }
      }
    } catch (error) {
      this.#options.onFailure("memory-background", error);
    }
  }
}
