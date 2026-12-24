export const FAILURE_ISOLATION_ERROR_CODES = Object.freeze({
  BUDGET_EXHAUSTED: "ISOLATED_FAILURE_BUDGET_EXHAUSTED",
  CONFIGURATION_INVALID: "FAILURE_ISOLATION_CONFIGURATION_INVALID",
} as const);

export type FailureSource =
  | "run_execution"
  | "run_reconciliation"
  | "run_claim"
  | "tool_result_recovery"
  | "record_failure"
  | "sandbox_resource_recovery"
  | "memory_projection";

export interface IsolatedFailure {
  readonly source: FailureSource;
  readonly code: string;
  readonly recent: number;
  readonly maximum: number;
}

export interface FailureIsolationOptions {
  readonly sharedResourcesHealthy: () => Promise<void>;
  readonly maximumFailures: number;
  readonly mostRunsAtOnce?: () => number;
  readonly windowMs: number;
  readonly nowMs: () => number;
  readonly onIsolated?: (failure: IsolatedFailure) => void;
  readonly onRecentChanged?: (recent: number) => void;
}

export class IsolatedFailureBudgetExhaustedError extends Error {
  readonly code = FAILURE_ISOLATION_ERROR_CODES.BUDGET_EXHAUSTED;

  constructor(cause: unknown) {
    super(FAILURE_ISOLATION_ERROR_CODES.BUDGET_EXHAUSTED, { cause });
    this.name = "IsolatedFailureBudgetExhaustedError";
  }
}

const MACHINE_CODE = /^[A-Z][A-Z0-9_]{2,127}$/;

function machineFailureCode(error: unknown): string | undefined {
  if (error === null || typeof error !== "object") return undefined;
  if ("code" in error && typeof error.code === "string" && MACHINE_CODE.test(error.code))
    return error.code;
  if (error instanceof Error && MACHINE_CODE.test(error.message)) return error.message;
  return undefined;
}

function positive(value: number, field: string): number {
  if (!Number.isSafeInteger(value) || value <= 0)
    throw Object.assign(new Error(FAILURE_ISOLATION_ERROR_CODES.CONFIGURATION_INVALID), {
      code: FAILURE_ISOLATION_ERROR_CODES.CONFIGURATION_INVALID,
      field,
    });
  return value;
}

export class FailureIsolation {
  readonly #options: FailureIsolationOptions;
  #recent: number[] = [];
  #expiry: ReturnType<typeof setTimeout> | undefined;
  #reported = 0;

  constructor(options: FailureIsolationOptions) {
    positive(options.maximumFailures, "maximumFailures");
    positive(options.windowMs, "windowMs");
    this.#options = options;
  }

  recentFailures(): number {
    this.#prune();
    return this.#recent.length;
  }

  async isolate(error: unknown, source: FailureSource): Promise<void> {
    try {
      await this.#options.sharedResourcesHealthy();
    } catch {
      throw error;
    }
    this.#prune();
    this.#recent.push(this.#options.nowMs());
    const recent = this.#recent.length;
    this.#report();
    const maximum = Math.max(
      this.#options.maximumFailures,
      (this.#options.mostRunsAtOnce?.() ?? 0) + 1,
    );
    if (recent > maximum) throw new IsolatedFailureBudgetExhaustedError(error);
    try {
      this.#options.onIsolated?.({
        source,
        code: machineFailureCode(error) ?? "UNCLASSIFIED",
        recent,
        maximum,
      });
    } catch {}
  }

  stop(): void {
    if (this.#expiry) clearTimeout(this.#expiry);
    this.#expiry = undefined;
  }

  #prune(): void {
    const oldest = this.#options.nowMs() - this.#options.windowMs;
    this.#recent = this.#recent.filter((at) => at > oldest);
  }

  #report(): void {
    if (this.#recent.length !== this.#reported) {
      this.#reported = this.#recent.length;
      try {
        this.#options.onRecentChanged?.(this.#reported);
      } catch {}
    }
    if (this.#expiry) clearTimeout(this.#expiry);
    this.#expiry = undefined;
    const first = this.#recent[0];
    if (first === undefined) return;
    const delay = Math.max(1, first + this.#options.windowMs - this.#options.nowMs() + 1);
    this.#expiry = setTimeout(() => {
      this.#expiry = undefined;
      this.#prune();
      this.#report();
    }, delay);
    this.#expiry.unref?.();
  }
}

export function failOnEveryError(error: unknown): Promise<void> {
  return Promise.reject(error);
}
