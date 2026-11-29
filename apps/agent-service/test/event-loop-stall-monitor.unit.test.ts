import { describe, expect, it } from "vitest";
import {
  type EventLoopStall,
  startEventLoopStallMonitor,
} from "../src/event-loop-stall-monitor.js";

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("event loop stall monitor", () => {
  it("[I-261129] reports how long the main thread was held when synchronous work blocks it", async () => {
    const stalls: EventLoopStall[] = [];
    const monitor = startEventLoopStallMonitor({
      thresholdMs: 100,
      report: (stall) => stalls.push(stall),
    });
    await wait(120);
    const until = Date.now() + 600;
    while (Date.now() < until);
    await wait(120);
    monitor.stop();
    expect(stalls).toHaveLength(1);
    expect(stalls[0]?.stalledMs).toBeGreaterThanOrEqual(450);
    expect(stalls[0]?.thresholdMs).toBe(100);
  });

  it("[I-261129] REVERSE: stays silent while the main thread only waits", async () => {
    const stalls: EventLoopStall[] = [];
    const monitor = startEventLoopStallMonitor({
      thresholdMs: 100,
      report: (stall) => stalls.push(stall),
    });
    await wait(400);
    monitor.stop();
    expect(stalls).toEqual([]);
  });
});
