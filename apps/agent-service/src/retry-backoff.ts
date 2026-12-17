import type { ModelRouteOutage } from "@himawari-agent/application";

export interface RetryBackoffSettings {
  readonly firstRetryMs: number;
  readonly longestRetryMs: number;
}

const JITTER_SHARE = 0.2;

export function retryDelayMs(
  failures: number,
  settings: RetryBackoffSettings,
  random: () => number = Math.random,
): number {
  const doublings = Math.min(Math.max(1, Math.trunc(failures)) - 1, 30);
  const base = Math.min(settings.longestRetryMs, settings.firstRetryMs * 2 ** doublings);
  const spread = Math.min(Math.max(random(), 0), 1);
  return Math.round(base * (1 + JITTER_SHARE * spread));
}

export interface ModelOutageBreakerOptions {
  readonly settings: () => RetryBackoffSettings;
  readonly refresh?: () => Promise<void>;
  readonly random?: () => number;
}

export class ModelOutageBreaker {
  readonly #options: ModelOutageBreakerOptions;
  readonly #recovered = new Set<() => void>();
  #refusals = 0;
  #lastAt: string | null = null;
  #nextTrialAt = 0;

  constructor(options: ModelOutageBreakerOptions) {
    this.#options = options;
  }

  observe(outage: ModelRouteOutage | null): void {
    if (!outage) {
      if (this.#refusals === 0) return;
      this.#refusals = 0;
      this.#lastAt = null;
      this.#nextTrialAt = 0;
      for (const listener of this.#recovered) {
        try {
          listener();
        } catch {}
      }
      return;
    }
    if (outage.lastAt === this.#lastAt) return;
    this.#refusals += 1;
    this.#lastAt = outage.lastAt;
    this.#nextTrialAt =
      Date.parse(outage.lastAt) +
      retryDelayMs(this.#refusals, this.#options.settings(), this.#options.random);
  }

  async settle(): Promise<void> {
    await this.#options.refresh?.();
  }

  down(): boolean {
    return this.#refusals > 0;
  }

  allows(now: string): boolean {
    return this.#refusals === 0 || Date.parse(now) >= this.#nextTrialAt;
  }

  nextTrialAt(): string | null {
    return this.#refusals === 0 ? null : new Date(this.#nextTrialAt).toISOString();
  }

  onRecovered(listener: () => void): () => void {
    this.#recovered.add(listener);
    return () => this.#recovered.delete(listener);
  }
}
