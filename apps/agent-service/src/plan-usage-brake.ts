import type {
  JudgmentPlanLimit,
  ProductConfiguration,
  RecallPickPort,
} from "@himawari-agent/application";
import { readPlanUsage } from "./production-model-connections.js";

const READ_EVERY_MS = 5 * 60_000;
const TRUST_READING_FOR_MS = 3 * READ_EVERY_MS;
const READ_TIMEOUT_MS = 10_000;
const MONTHLY_WINDOW = "Month";

export interface PlanWindow {
  readonly name: string;
  readonly used: number;
}

export type PlanAccount = readonly PlanWindow[];

export type PlanUsageReader = (signal: AbortSignal) => Promise<readonly PlanAccount[]>;

export type PlanBrakeState =
  | { readonly on: false; readonly accounts: readonly PlanAccount[] }
  | {
      readonly on: true;
      readonly reason: "limit_reached" | "unread";
      readonly accounts: readonly PlanAccount[];
    };

export type PlanLimit = JudgmentPlanLimit & { readonly windows?: readonly string[] };

const fields = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

function accountWindows(account: Record<string, unknown>): PlanAccount | undefined {
  if (account["error"] || !Array.isArray(account["windows"])) return undefined;
  const windows: PlanWindow[] = [];
  for (const window of account["windows"]) {
    const { name, used } = fields(window);
    if (typeof name !== "string" || typeof used !== "number" || !(used >= 0)) return undefined;
    windows.push({ name, used });
  }
  return windows.some(({ name }) => name === MONTHLY_WINDOW) ? windows : undefined;
}

export function planAccounts(body: unknown, provider: string): readonly PlanAccount[] {
  const plans = fields(body)["data"];
  const accounts = (Array.isArray(plans) ? plans : [])
    .map(fields)
    .filter((candidate) => candidate["provider"] === provider)
    .flatMap((account) => {
      const windows = accountWindows(account);
      return windows ? [windows] : [];
    });
  if (accounts.length === 0) throw new Error("PLAN_USAGE_UNREAD");
  return accounts;
}

export function connectedPlanUsage(options: {
  readonly configuration: ProductConfiguration;
  readonly provider: string;
  readonly resolveSecret: (secretRef: string, secretVersion: string) => Promise<string>;
  readonly fetch?: typeof fetch;
}): PlanUsageReader {
  const { configuration, provider, ...reading } = options;
  return async (signal) =>
    planAccounts(await readPlanUsage(configuration, { ...reading, signal }), provider);
}

export class PlanUsageBrake {
  readonly #limit: PlanLimit;
  readonly #read: PlanUsageReader;
  readonly #now: () => number;
  readonly #onChange: (state: PlanBrakeState) => void;
  #accounts: readonly PlanAccount[] = [];
  #readAt = Number.NEGATIVE_INFINITY;
  #told: string | undefined;
  #timer: ReturnType<typeof setInterval> | undefined;

  constructor(options: {
    readonly limit: PlanLimit;
    readonly read: PlanUsageReader;
    readonly now?: () => number;
    readonly onChange?: (state: PlanBrakeState) => void;
  }) {
    this.#limit = options.limit;
    this.#read = options.read;
    this.#now = options.now ?? (() => performance.now());
    this.#onChange = options.onChange ?? (() => undefined);
  }

  start(): void {
    this.#timer ??= setInterval(() => void this.refresh(), READ_EVERY_MS).unref();
    void this.refresh();
  }

  stop(): void {
    clearInterval(this.#timer);
    this.#timer = undefined;
  }

  state(): PlanBrakeState {
    const { windows: counted, stopAtPercent } = this.#limit;
    const accounts = counted
      ? this.#accounts
          .map((windows) => windows.filter(({ name }) => counted.includes(name)))
          .filter((windows) => windows.length === counted.length)
      : this.#accounts;
    if (this.#now() - this.#readAt > TRUST_READING_FOR_MS || accounts.length === 0)
      return { on: true, reason: "unread", accounts };
    return accounts.every((windows) => windows.some(({ used }) => used >= stopAtPercent))
      ? { on: true, reason: "limit_reached", accounts }
      : { on: false, accounts };
  }

  async refresh(): Promise<void> {
    try {
      this.#accounts = await this.#read(AbortSignal.timeout(READ_TIMEOUT_MS));
      this.#readAt = this.#now();
    } catch {
      if (this.#now() - this.#readAt > TRUST_READING_FOR_MS) this.#accounts = [];
    }
    const state = this.state();
    const telling = state.on ? state.reason : "off";
    if (telling === this.#told) return;
    this.#told = telling;
    this.#onChange(state);
  }
}

export function usedByWindow(accounts: readonly PlanAccount[]): Record<string, string> {
  const used: Record<string, string> = {};
  for (const window of accounts.flat()) {
    const name = `used_${window.name.toLowerCase().replace(/[^a-z0-9]+/gu, "_")}`;
    used[name] = name in used ? `${used[name]},${window.used}` : `${window.used}`;
  }
  return used;
}

export function pickWhilePlanLasts(pick: RecallPickPort, brake: PlanUsageBrake): RecallPickPort {
  return {
    resting: () => brake.state().on,
    pick: async (request, signal) =>
      brake.state().on
        ? { memories: new Set(), turns: new Set(), complete: false }
        : pick.pick(request, signal),
  };
}
