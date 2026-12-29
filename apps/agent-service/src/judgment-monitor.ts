import type { HealthObservation, JudgmentFailure, JudgmentKind } from "@himawari-agent/application";

type DependencyHealth = HealthObservation["dependencies"][number];

export const JUDGMENT_DEPENDENCY = "judgment" as const;
export const JUDGMENT_FAILURES_BEFORE_NOTICE = 3;

export function judgmentReasonCode(failure: JudgmentFailure): string {
  if (failure.code === "REFUSED") return `MODEL_SERVICE_REFUSED_${failure.httpStatus}`;
  if (failure.code === "UNREACHABLE") return "MODEL_ROUTE_UNREACHABLE";
  return `JUDGMENT_${failure.code}`;
}

export class JudgmentMonitor {
  readonly #observe: (health: DependencyHealth) => void;
  readonly #failing = new Map<
    JudgmentKind,
    { readonly times: number; readonly reason: string; readonly countedAt: number }
  >();

  constructor(observe: (health: DependencyHealth) => void) {
    this.#observe = observe;
    this.#publish();
  }

  record(kind: JudgmentKind, failure: JudgmentFailure | null, askedAt: number): void {
    const before = this.#failing.get(kind);
    if (failure === null) this.#failing.delete(kind);
    else if (before === undefined || askedAt >= before.countedAt)
      this.#failing.set(kind, {
        times: (before?.times ?? 0) + 1,
        reason: judgmentReasonCode(failure),
        countedAt: performance.now(),
      });
    this.#publish();
  }

  #publish(): void {
    const reported = [...this.#failing].filter(
      ([, { times }]) => times >= JUDGMENT_FAILURES_BEFORE_NOTICE,
    );
    this.#observe({
      name: JUDGMENT_DEPENDENCY,
      required: false,
      status: reported.length > 0 ? "degraded" : "healthy",
      reasonCode: reported[0]?.[1].reason ?? null,
      affected: reported.map(([kind]) => kind),
    });
  }
}
