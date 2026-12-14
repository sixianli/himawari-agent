import type { ClockPort, RuntimeRequest } from "@himawari-agent/application";

export type MemoryWorkRequest = Pick<
  RuntimeRequest,
  "ownerId" | "agentId" | "runId" | "threadId" | "modelRef" | "dataClassification" | "correlationId"
>;

export interface MemoryBackgroundSettings {
  readonly checkEveryMs: number;
  readonly firstRetryMs: number;
  readonly longestRetryMs: number;
}

export const DEFAULT_MEMORY_BACKGROUND_SETTINGS: MemoryBackgroundSettings = Object.freeze({
  checkEveryMs: 60_000,
  firstRetryMs: 60_000,
  longestRetryMs: 60 * 60_000,
});

export interface MemoryBackgroundWork {
  readonly name: string;
  run(request: MemoryWorkRequest): Promise<unknown>;
  stop(): void;
}

export interface ProductionMemoryBackgroundOptions {
  readonly work: readonly MemoryBackgroundWork[];
  readonly settings: () => MemoryBackgroundSettings;
  readonly clock: ClockPort;
  readonly paused: () => Promise<boolean>;
  readonly context: (
    latest: MemoryWorkRequest | undefined,
  ) => Promise<MemoryWorkRequest | undefined>;
  readonly onFailure: (name: string, error: unknown) => void;
  readonly setTimer?: (run: () => void, ms: number) => { cancel(): void };
}

interface Backoff {
  readonly failures: number;
  readonly retryAt: number;
}

function systemTimer(run: () => void, ms: number): { cancel(): void } {
  const handle = setTimeout(run, ms);
  handle.unref?.();
  return { cancel: () => clearTimeout(handle) };
}

export class ProductionMemoryBackground {
  readonly #options: ProductionMemoryBackgroundOptions;
  readonly #backoff = new Map<string, Backoff>();
  #latest: MemoryWorkRequest | undefined;
  #running: Promise<void> | undefined;
  #again = false;
  #timer: { cancel(): void } | undefined;
  #started = false;
  #stopping = false;

  constructor(options: ProductionMemoryBackgroundOptions) {
    this.#options = options;
  }

  start(): void {
    if (this.#started || this.#stopping) return;
    this.#started = true;
    this.#kick();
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
    this.#running = this.#pass().finally(() => {
      this.#running = undefined;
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
    const now = Date.parse(this.#options.clock.now());
    const settings = this.#options.settings();
    let wait = settings.checkEveryMs;
    for (const { retryAt } of this.#backoff.values()) wait = Math.min(wait, retryAt - now);
    this.#timer = (this.#options.setTimer ?? systemTimer)(() => this.#kick(), Math.max(0, wait));
  }

  async #pass(): Promise<void> {
    try {
      if (await this.#options.paused()) return;
      const request = await this.#options.context(this.#latest);
      if (!request) return;
      for (const work of this.#options.work) {
        if (this.#stopping) return;
        const now = Date.parse(this.#options.clock.now());
        const backoff = this.#backoff.get(work.name);
        if (backoff && backoff.retryAt > now) continue;
        try {
          await work.run(request);
          this.#backoff.delete(work.name);
        } catch (error) {
          if (this.#stopping) return;
          const settings = this.#options.settings();
          const failures = (backoff?.failures ?? 0) + 1;
          const delay = Math.min(
            settings.longestRetryMs,
            settings.firstRetryMs * 2 ** Math.min(failures - 1, 30),
          );
          this.#backoff.set(work.name, { failures, retryAt: now + delay });
          this.#options.onFailure(work.name, error);
        }
      }
    } catch (error) {
      this.#options.onFailure("memory-background", error);
    }
  }
}
