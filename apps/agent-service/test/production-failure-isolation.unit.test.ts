import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { logUnhandledRejections } from "../src/process-failure-logging.js";
import { FailureIsolation } from "../src/production-failure-isolation.js";
import { isolatedFailureBudget } from "../src/tenant-failure-isolation.js";

describe("failure isolation", () => {
  it("isolates while the shared resources are healthy, reports the count, and forgets failures after the window", async () => {
    vi.useFakeTimers();
    try {
      let now = 0;
      const recent: number[] = [];
      const isolation = new FailureIsolation({
        sharedResourcesHealthy: async () => undefined,
        maximumFailures: 2,
        windowMs: 10_000,
        nowMs: () => now,
        onRecentChanged: (count) => recent.push(count),
      });
      await isolation.isolate(new Error("RUN_ONE"), "run_execution");
      now = 5_000;
      await isolation.isolate(new Error("RUN_TWO"), "run_execution");
      expect(isolation.recentFailures()).toBe(2);
      now = 10_001;
      await vi.advanceTimersByTimeAsync(10_001);
      expect(isolation.recentFailures()).toBe(1);
      now = 15_001;
      await vi.advanceTimersByTimeAsync(5_000);
      expect(isolation.recentFailures()).toBe(0);
      expect(recent).toEqual([1, 2, 1, 0]);
      isolation.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it("returns the original failure when a shared resource is unhealthy and counts nothing", async () => {
    const isolated = vi.fn();
    const isolation = new FailureIsolation({
      sharedResourcesHealthy: async () => {
        throw new Error("AGENT_WORKER_UNAVAILABLE");
      },
      maximumFailures: 5,
      windowMs: 1000,
      nowMs: () => 0,
      onIsolated: isolated,
    });
    const original = new Error("PORT_DUPLICATE");
    await expect(isolation.isolate(original, "run_execution")).rejects.toBe(original);
    expect(isolation.recentFailures()).toBe(0);
    expect(isolated).not.toHaveBeenCalled();
    isolation.stop();
  });

  it("stops isolating once one more failure than the budget arrives inside the window", async () => {
    const isolation = new FailureIsolation({
      sharedResourcesHealthy: async () => undefined,
      maximumFailures: 1,
      windowMs: 60_000,
      nowMs: () => 0,
    });
    await isolation.isolate(new Error("RUN_ONE"), "run_execution");
    await expect(isolation.isolate(new Error("RUN_TWO"), "run_claim")).rejects.toMatchObject({
      code: "ISOLATED_FAILURE_BUDGET_EXHAUSTED",
    });
    isolation.stop();
  });

  it("[ADR-0369] one outage that fails everything running at once does not stop the service; one failure more does", async () => {
    const isolated: number[] = [];
    const isolation = new FailureIsolation({
      sharedResourcesHealthy: async () => undefined,
      maximumFailures: 4,
      mostRunsAtOnce: () => 7,
      windowMs: 60_000,
      nowMs: () => 0,
      onIsolated: ({ maximum }) => isolated.push(maximum),
    });
    for (let failed = 0; failed < 8; failed += 1)
      await isolation.isolate(new Error("PROVIDER_DOWN"), "run_execution");
    expect(isolated).toEqual(Array(8).fill(8));
    await expect(
      isolation.isolate(new Error("PROVIDER_DOWN"), "run_execution"),
    ).rejects.toMatchObject({ code: "ISOLATED_FAILURE_BUDGET_EXHAUSTED" });
    isolation.stop();
  });

  it("derives the default budget from concurrency and the run deadline, and lets configuration override it", () => {
    expect(
      isolatedFailureBudget({
        concurrency: { totalRuns: 3, foregroundReserved: 1, perCategory: {} },
        deadlines: { runMs: 300_000, workerRequestMs: 1000, providerRequestMs: 1000 },
      }),
    ).toEqual({ maximumFailures: 4, windowMs: 300_000 });
    expect(
      isolatedFailureBudget({
        concurrency: {
          totalRuns: 3,
          foregroundReserved: 1,
          perCategory: {},
          isolatedFailures: { maximum: 9, windowMs: 60_000 },
        },
        deadlines: { runMs: 300_000, workerRequestMs: 1000, providerRequestMs: 1000 },
      }),
    ).toEqual({ maximumFailures: 9, windowMs: 60_000 });
  });

  it("logs an unhandled rejection with its code and stack frames instead of leaving it to crash the process", () => {
    const listeners = new Map<string, (reason: unknown) => void>();
    const output = new PassThrough();
    let written = "";
    output.on("data", (chunk) => {
      written += String(chunk);
    });
    logUnhandledRejections(
      {
        on: ((event: string, listener: (reason: unknown) => void) => {
          listeners.set(event, listener);
          return process;
        }) as NodeJS.Process["on"],
      },
      output,
    );
    listeners.get("unhandledRejection")?.(new Error("PUSH_DELIVERY_FAILED"));
    const line = JSON.parse(written.trim());
    expect(line).toMatchObject({
      event: "process.unhandled_rejection",
      code: "PUSH_DELIVERY_FAILED",
    });
    expect(line.frames.length).toBeGreaterThan(0);
  });
});
