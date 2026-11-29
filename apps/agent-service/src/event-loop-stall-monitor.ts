export interface EventLoopStall {
  readonly stalledMs: number;
  readonly thresholdMs: number;
}

export function startEventLoopStallMonitor(options: {
  readonly thresholdMs: number;
  readonly report: (stall: EventLoopStall) => void;
  readonly now?: () => number;
}): { stop(): void } {
  if (!Number.isSafeInteger(options.thresholdMs) || options.thresholdMs < 2)
    throw new TypeError("EVENT_LOOP_STALL_THRESHOLD_INVALID");
  const now = options.now ?? (() => performance.now());
  const tickMs = Math.max(1, Math.floor(options.thresholdMs / 2));
  let last = now();
  const timer = setInterval(() => {
    const current = now();
    const stalledMs = Math.round(current - last - tickMs);
    last = current;
    if (stalledMs < options.thresholdMs) return;
    try {
      options.report({ stalledMs, thresholdMs: options.thresholdMs });
    } catch {
      return;
    }
  }, tickMs);
  timer.unref();
  return { stop: () => clearInterval(timer) };
}
