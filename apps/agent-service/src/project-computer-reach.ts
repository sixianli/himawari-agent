import { UserComputerError } from "@himawari-agent/runtime-sandbox/computers";

export interface ReachOptions {
  readonly now: () => number;
  readonly retryMs?: number | undefined;
  readonly unreachableMs?: number | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly waits?: boolean | undefined;
  readonly onWaiting?: ((code: string) => void) | undefined;
}

const RETRY_MS = 2_000;
const UNREACHABLE_MS = 10 * 60_000;
const WAITING_CODES = new Set(["COMPUTER_WAITING_FOR_MEMORY", "COMPUTER_WAITING_FOR_DISK"]);
const RETRIED_CODES = new Set(["COMPUTER_UNAVAILABLE", "COMPUTER_START_FAILED"]);

const paused = (milliseconds: number, signal: AbortSignal | undefined) =>
  new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, milliseconds);
    if (signal?.aborted) done();
    else signal?.addEventListener("abort", done, { once: true });
  });

export async function reachComputer<Result>(
  work: () => Promise<Result>,
  options: ReachOptions,
): Promise<Result> {
  const { signal } = options;
  let unreachableSince: number | undefined;
  for (;;) {
    signal?.throwIfAborted();
    try {
      return await work();
    } catch (error) {
      signal?.throwIfAborted();
      if (!(error instanceof UserComputerError)) throw error;
      const waiting = options.waits === true && WAITING_CODES.has(error.code);
      if (!waiting && !RETRIED_CODES.has(error.code)) throw error;
      const now = options.now();
      unreachableSince = waiting ? undefined : (unreachableSince ?? now);
      if (
        unreachableSince !== undefined &&
        now - unreachableSince >= (options.unreachableMs ?? UNREACHABLE_MS)
      )
        throw error;
      options.onWaiting?.(error.code);
      await paused(options.retryMs ?? RETRY_MS, signal);
    }
  }
}
