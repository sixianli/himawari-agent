import type { SqliteTimedOperation } from "@himawari-agent/persistence-sqlite";
import type { HttpGatewayFinishedRequest } from "@himawari-agent/platform-node";

export const SERVICE_SPEED_INTERVAL_MS = 5 * 60_000;
export const SLOW_REQUEST_MILLISECONDS = 2_000;

export interface ServiceSpeed {
  readonly seconds: number;
  readonly database: readonly string[];
  readonly requests: readonly string[];
  readonly mainThread?: string;
}

export interface MainThreadDelay {
  readonly max: number;
  percentile(share: number): number;
  reset(): void;
}

const tenths = (value: number) => Math.round(value * 10) / 10;

function within(sorted: readonly number[], share: number): number {
  return sorted[Math.max(0, Math.ceil(sorted.length * share) - 1)] ?? 0;
}

export class ServiceSpeedBook {
  readonly #now: () => number;
  readonly #mainThread: MainThreadDelay | undefined;
  #since: number;
  #database = new Map<
    string,
    { count: number; runMs: number; longestRunMs: number; waitMs: number; longestWaitMs: number }
  >();
  #requests = new Map<string, number[]>();

  constructor(now: () => number = () => performance.now(), mainThread?: MainThreadDelay) {
    this.#now = now;
    this.#mainThread = mainThread;
    this.#since = now();
  }

  database({ lane, operation, queueWaitMs, runMs }: SqliteTimedOperation): void {
    const name = `${lane} ${operation}`;
    const kept = this.#database.get(name) ?? {
      count: 0,
      runMs: 0,
      longestRunMs: 0,
      waitMs: 0,
      longestWaitMs: 0,
    };
    kept.count += 1;
    kept.runMs += runMs;
    kept.longestRunMs = Math.max(kept.longestRunMs, runMs);
    kept.waitMs += queueWaitMs;
    kept.longestWaitMs = Math.max(kept.longestWaitMs, queueWaitMs);
    this.#database.set(name, kept);
  }

  request({ method, path, operation, outcome, totalMs }: HttpGatewayFinishedRequest): void {
    if (outcome !== "answered") return;
    const name = [method, path, operation].filter(Boolean).join(" ");
    const kept = this.#requests.get(name);
    if (kept) kept.push(totalMs);
    else this.#requests.set(name, [totalMs]);
  }

  startOver(): ServiceSpeed {
    const endedAt = this.#now();
    const speed: ServiceSpeed = {
      seconds: Math.round((endedAt - this.#since) / 1000),
      database: [...this.#database]
        .sort(([, left], [, right]) => right.runMs - left.runMs)
        .map(
          ([name, kept]) =>
            `${name} count=${kept.count} runMs=${tenths(kept.runMs)} longestRunMs=${tenths(kept.longestRunMs)} waitMs=${tenths(kept.waitMs)} longestWaitMs=${tenths(kept.longestWaitMs)}`,
        ),
      requests: [...this.#requests].map(([name, kept]) => {
        const sorted = kept.sort((left, right) => left - right);
        return `${name} count=${sorted.length} p50Ms=${within(sorted, 0.5)} p95Ms=${within(sorted, 0.95)} longestMs=${sorted.at(-1) ?? 0}`;
      }),
      ...(this.#mainThread
        ? {
            mainThread: `p99Ms=${tenths(this.#mainThread.percentile(99) / 1e6)} longestMs=${tenths(this.#mainThread.max / 1e6)}`,
          }
        : {}),
    };
    this.#mainThread?.reset();
    this.#since = endedAt;
    this.#database = new Map();
    this.#requests = new Map();
    return speed;
  }
}
