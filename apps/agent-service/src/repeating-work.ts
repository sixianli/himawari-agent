export class RepeatingWork {
  readonly #options: {
    readonly run: () => Promise<unknown>;
    readonly intervalMs: number;
    readonly onFailure?: ((error: unknown) => void) | undefined;
  };
  #timer: ReturnType<typeof setTimeout> | undefined;
  #running: Promise<unknown> | undefined;
  #stopped = true;

  constructor(options: {
    readonly run: () => Promise<unknown>;
    readonly intervalMs: number;
    readonly onFailure?: ((error: unknown) => void) | undefined;
  }) {
    this.#options = options;
  }

  start(): void {
    if (!this.#stopped) return;
    this.#stopped = false;
    this.#schedule(0);
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = undefined;
    await this.#running;
  }

  #schedule(delayMs: number): void {
    if (this.#stopped) return;
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      this.#running = this.#round().finally(() => {
        this.#running = undefined;
        this.#schedule(this.#options.intervalMs);
      });
    }, delayMs);
    this.#timer.unref?.();
  }

  async #round(): Promise<void> {
    try {
      await this.#options.run();
    } catch (error) {
      try {
        this.#options.onFailure?.(error);
      } catch {}
    }
  }
}

export class WakeableSweep {
  readonly #options: {
    readonly sweep: () => Promise<number | undefined>;
    readonly onFailure: (error: unknown) => void;
    readonly afterFailureMs: number;
  };
  #timer: ReturnType<typeof setTimeout> | undefined;
  #sweeping: Promise<void> | undefined;
  #again = false;
  #stopped = false;

  constructor(options: {
    readonly sweep: () => Promise<number | undefined>;
    readonly onFailure: (error: unknown) => void;
    readonly afterFailureMs: number;
  }) {
    this.#options = options;
  }

  get stopped(): boolean {
    return this.#stopped;
  }

  wake(): void {
    if (this.#stopped) return;
    if (this.#sweeping) {
      this.#again = true;
      return;
    }
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#sweeping = this.#options
      .sweep()
      .catch((error: unknown) => {
        this.#options.onFailure(error);
        return this.#options.afterFailureMs;
      })
      .then((nextMs) => {
        this.#sweeping = undefined;
        if (this.#stopped) return;
        if (this.#again) {
          this.#again = false;
          this.wake();
        } else if (nextMs !== undefined) {
          this.#timer = setTimeout(() => this.wake(), nextMs);
          this.#timer.unref?.();
        }
      });
  }

  stopAccepting(): void {
    this.#stopped = true;
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = undefined;
  }

  async sweepEnded(): Promise<void> {
    await this.#sweeping;
  }

  close(): Promise<void> {
    this.stopAccepting();
    return this.sweepEnded();
  }
}
