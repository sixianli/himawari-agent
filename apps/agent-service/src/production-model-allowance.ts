export interface ModelSpend {
  readonly at: number;
  readonly micros: number;
}

export interface ModelAllowanceOptions {
  readonly quotas: () => Promise<unknown>;
  readonly elsewhere: (since: number, until: number) => Promise<readonly ModelSpend[]>;
  readonly now: () => string;
  readonly onFailure: (error: unknown) => void;
}

interface AllowanceWindow {
  readonly remaining: number;
  readonly resetsAt: number;
  readonly wholeMicros: number | null;
}

const MICROS_PER_USD = 1_000_000;
const READ_AGAIN_AFTER_MS = 60_000;
const SPEND_READ_AGAIN_AFTER_MS = 60 * 60_000;
export const USUAL_SPEND_SPAN_MS = 7 * 24 * 60 * 60_000;
const KEPT_WHEN_USUAL_IS_UNKNOWN = 20;
const KEPT_AT_MOST = 50;

const fields = (value: unknown): Readonly<Record<string, unknown>> =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : {};

const number = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

function windowOf(value: unknown): readonly AllowanceWindow[] {
  const { remaining, used, resetsAt, holds } = fields(value);
  const left = number(remaining) ?? (number(used) === null ? null : 100 - (used as number));
  const back = typeof resetsAt === "string" ? Date.parse(resetsAt) : Number.NaN;
  if (left === null || !Number.isFinite(back)) return [];
  const whole = number(fields(holds)["cost"]);
  return [
    {
      remaining: left,
      resetsAt: back,
      wholeMicros: whole !== null && whole > 0 ? whole * MICROS_PER_USD : null,
    },
  ];
}

function accountsOf(quotas: unknown, provider: string): readonly (readonly AllowanceWindow[])[] {
  const cards = fields(quotas)["data"];
  if (!Array.isArray(cards)) return [];
  return cards.flatMap((card) => {
    const { provider: owner, windows } = fields(card);
    if (owner !== provider || !Array.isArray(windows)) return [];
    const known = windows.flatMap(windowOf);
    return known.length > 0 ? [known] : [];
  });
}

export function busiestSpend(spends: readonly ModelSpend[], spanMs: number): number {
  const total = spends.reduce((sum, { micros }) => sum + micros, 0);
  if (spanMs >= USUAL_SPEND_SPAN_MS) return (total * spanMs) / USUAL_SPEND_SPAN_MS;
  const inOrder = spends.toSorted((left, right) => left.at - right.at);
  let from = 0;
  let within = 0;
  let most = 0;
  for (const { at, micros } of inOrder) {
    within += micros;
    while ((inOrder[from] as ModelSpend).at <= at - spanMs) {
      within -= (inOrder[from] as ModelSpend).micros;
      from += 1;
    }
    most = Math.max(most, within);
  }
  return most;
}

export class ModelAllowance {
  readonly #options: ModelAllowanceOptions;
  #provider: string | null = null;
  #quotas: { readonly at: number; readonly read: Promise<unknown> } | undefined;
  #spends: { readonly at: number; readonly read: Promise<readonly ModelSpend[]> } | undefined;

  constructor(options: ModelAllowanceOptions) {
    this.#options = options;
  }

  answered({ provider }: { readonly provider: string | null }): void {
    if (provider !== null) this.#provider = provider;
  }

  async backAt(): Promise<string | null> {
    const provider = this.#provider;
    if (provider === null) return null;
    const now = Date.parse(this.#options.now());
    const accounts = accountsOf(await this.#readQuotas(now), provider);
    if (accounts.length === 0) return null;
    const spends = await this.#readSpends(now);
    const back = accounts.map((windows) =>
      windows
        .filter(
          (window) => window.resetsAt > now && window.remaining <= this.#kept(window, spends, now),
        )
        .reduce((latest, { resetsAt }) => Math.max(latest, resetsAt), 0),
    );
    const soonest = Math.min(...back);
    return soonest === 0 ? null : new Date(soonest).toISOString();
  }

  #kept(window: AllowanceWindow, spends: readonly ModelSpend[], now: number): number {
    if (window.wholeMicros === null) return KEPT_WHEN_USUAL_IS_UNKNOWN;
    const usual = busiestSpend(spends, window.resetsAt - now);
    return Math.min(KEPT_AT_MOST, (usual / window.wholeMicros) * 100);
  }

  #readQuotas(now: number): Promise<unknown> {
    if (this.#quotas === undefined || now - this.#quotas.at >= READ_AGAIN_AFTER_MS)
      this.#quotas = {
        at: now,
        read: this.#options.quotas().catch((error: unknown) => {
          this.#options.onFailure(error);
          return undefined;
        }),
      };
    return this.#quotas.read;
  }

  #readSpends(now: number): Promise<readonly ModelSpend[]> {
    if (this.#spends === undefined || now - this.#spends.at >= SPEND_READ_AGAIN_AFTER_MS)
      this.#spends = {
        at: now,
        read: this.#options.elsewhere(now - USUAL_SPEND_SPAN_MS, now).catch((error: unknown) => {
          this.#options.onFailure(error);
          return [];
        }),
      };
    return this.#spends.read;
  }
}
