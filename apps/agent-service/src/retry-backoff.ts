import type { ModelRouteOutage } from "@himawari-agent/application";

export interface RetryBackoffSettings {
  readonly firstRetryMs: number;
  readonly longestRetryMs: number;
}

const JITTER_SHARE = 0.2;

function spreadOut(ms: number, random: () => number): number {
  return Math.round(ms * (1 + JITTER_SHARE * Math.min(Math.max(random(), 0), 1)));
}

export function retryDelayMs(
  failures: number,
  settings: RetryBackoffSettings,
  random: () => number = Math.random,
): number {
  const doublings = Math.min(Math.max(1, Math.trunc(failures)) - 1, 30);
  return spreadOut(
    Math.min(settings.longestRetryMs, settings.firstRetryMs * 2 ** doublings),
    random,
  );
}

export interface ModelOutageBreakerOptions {
  readonly settings: () => RetryBackoffSettings;
  readonly refresh?: () => Promise<void>;
  readonly random?: () => number;
}

export class ModelOutageBreaker {
  readonly #options: ModelOutageBreakerOptions;
  readonly #recovered = new Set<() => void>();
  #lastAt: string | null = null;
  #nextTrialAt = 0;

  constructor(options: ModelOutageBreakerOptions) {
    this.#options = options;
  }

  observe(outage: ModelRouteOutage | null): void {
    if (!outage) {
      if (!this.down()) return;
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
    this.#lastAt = outage.lastAt;
    const { firstRetryMs, longestRetryMs } = this.#options.settings();
    const lastAt = Date.parse(outage.lastAt);
    const lasted = lastAt - Date.parse(outage.since);
    this.#nextTrialAt =
      lastAt +
      spreadOut(
        Math.min(longestRetryMs, firstRetryMs + lasted),
        this.#options.random ?? Math.random,
      );
  }

  async settle(): Promise<void> {
    await this.#options.refresh?.();
  }

  down(): boolean {
    return this.#lastAt !== null;
  }

  allows(now: string): boolean {
    return !this.down() || Date.parse(now) >= this.#nextTrialAt;
  }

  nextTrialAt(): string | null {
    return this.down() ? new Date(this.#nextTrialAt).toISOString() : null;
  }

  onRecovered(listener: () => void): () => void {
    this.#recovered.add(listener);
    return () => this.#recovered.delete(listener);
  }
}
