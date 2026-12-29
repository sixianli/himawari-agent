import type {
  JudgmentPlanLimit,
  ProductConfiguration,
  RecallPickPort,
} from "@himawari-agent/application";
import { resolveConfiguredSecretRequirement } from "./production-model-composition.js";

const READ_EVERY_MS = 5 * 60_000;
const TRUST_READING_FOR_MS = 3 * READ_EVERY_MS;
const READ_TIMEOUT_MS = 10_000;
const MONTHLY_WINDOW = "Month";

export interface PlanWindow {
  readonly name: string;
  readonly used: number;
}

export type PlanUsageReader = (signal: AbortSignal) => Promise<readonly PlanWindow[]>;

export type PlanBrakeState =
  | { readonly on: false; readonly windows: readonly PlanWindow[] }
  | {
      readonly on: true;
      readonly reason: "limit_reached" | "unread";
      readonly windows: readonly PlanWindow[];
    };

const fields = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

export function planWindows(body: unknown, provider: string): readonly PlanWindow[] {
  const plans = fields(body)["data"];
  const plan = (Array.isArray(plans) ? plans : [])
    .map(fields)
    .filter((candidate) => candidate["provider"] === provider);
  const [only] = plan;
  if (plan.length !== 1 || !only || only["error"]) throw new Error("PLAN_USAGE_UNREAD");
  const windows = (Array.isArray(only["windows"]) ? only["windows"] : []).map((window) => {
    const { name, used } = fields(window);
    if (typeof name !== "string" || typeof used !== "number" || !(used >= 0))
      throw new Error("PLAN_USAGE_UNREAD");
    return { name, used };
  });
  if (!windows.some(({ name }) => name === MONTHLY_WINDOW)) throw new Error("PLAN_USAGE_UNREAD");
  return windows;
}

export function magpiePlanUsage(options: {
  readonly configuration: ProductConfiguration;
  readonly provider: string;
  readonly resolveSecret: (secretRef: string, secretVersion: string) => Promise<string>;
  readonly fetch?: typeof fetch;
}): PlanUsageReader {
  return async (signal) => {
    const primary = options.configuration.modelDescriptors.find(
      ({ role, provider }) => role === "primary" && provider === "magpie",
    );
    if (primary?.role !== "primary" || primary.baseUrl === undefined)
      throw new Error("PLAN_USAGE_UNREAD");
    const secret = resolveConfiguredSecretRequirement(options.configuration, primary.secretRef);
    if (secret === null) throw new Error("PLAN_USAGE_UNREAD");
    const key = (await options.resolveSecret(secret.secretRef, secret.secretVersion)).trim();
    const response = await (options.fetch ?? fetch)(
      `${primary.baseUrl.replace(/\/$/u, "")}/magpie/quotas`,
      { headers: { authorization: `Bearer ${key}` }, signal, redirect: "error" },
    );
    if (!response.ok) throw new Error("PLAN_USAGE_UNREAD");
    return planWindows(await response.json(), options.provider);
  };
}

export class PlanUsageBrake {
  readonly #limit: JudgmentPlanLimit;
  readonly #read: PlanUsageReader;
  readonly #now: () => number;
  readonly #onChange: (state: PlanBrakeState) => void;
  #windows: readonly PlanWindow[] = [];
  #readAt = Number.NEGATIVE_INFINITY;
  #told: string | undefined;
  #timer: ReturnType<typeof setInterval> | undefined;

  constructor(options: {
    readonly limit: JudgmentPlanLimit;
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
    const windows = this.#windows;
    if (this.#now() - this.#readAt > TRUST_READING_FOR_MS)
      return { on: true, reason: "unread", windows };
    return windows.some(({ used }) => used >= this.#limit.stopAtPercent)
      ? { on: true, reason: "limit_reached", windows }
      : { on: false, windows };
  }

  async refresh(): Promise<void> {
    try {
      this.#windows = await this.#read(AbortSignal.timeout(READ_TIMEOUT_MS));
      this.#readAt = this.#now();
    } catch {
      if (this.#now() - this.#readAt > TRUST_READING_FOR_MS) this.#windows = [];
    }
    const state = this.state();
    const telling = state.on ? state.reason : "off";
    if (telling === this.#told) return;
    this.#told = telling;
    this.#onChange(state);
  }
}

export function pickWhilePlanLasts(pick: RecallPickPort, brake: PlanUsageBrake): RecallPickPort {
  return {
    pick: async (request, signal) =>
      brake.state().on
        ? { memories: new Set(), turns: new Set(), complete: false }
        : pick.pick(request, signal),
  };
}
