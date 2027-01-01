const RETRY_UNREAD_AFTER_MS = 60_000;

export interface PlanProvidersOptions {
  readonly usage: () => Promise<unknown>;
  readonly now: () => string;
  readonly onFailure: (error: unknown) => void;
}

const fields = (value: unknown): Readonly<Record<string, unknown>> =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : {};

function providersWithPlan(usage: unknown): readonly string[] {
  const plans = fields(usage)["data"];
  return (Array.isArray(plans) ? plans : []).flatMap((plan) => {
    const { provider } = fields(plan);
    return typeof provider === "string" ? [provider] : [];
  });
}

export class PlanProviders {
  readonly #options: PlanProvidersOptions;
  readonly #known = new Set<string>();
  #askedAt: number | undefined;
  #reported = true;

  constructor(options: PlanProvidersOptions) {
    this.#options = options;
  }

  covers(provider: string | null): boolean {
    if (provider === null || !this.#reported || this.#known.has(provider)) return true;
    if (
      this.#known.size === 0 &&
      this.#askedAt !== undefined &&
      Date.parse(this.#options.now()) - this.#askedAt >= RETRY_UNREAD_AFTER_MS
    )
      void this.refresh();
    return false;
  }

  async refresh(): Promise<void> {
    this.#askedAt = Date.parse(this.#options.now());
    try {
      const usage = await this.#options.usage();
      this.#reported = usage !== undefined;
      for (const provider of providersWithPlan(usage)) this.#known.add(provider);
    } catch (error) {
      this.#options.onFailure(error);
    }
  }
}
