import type { RuntimeRequest } from "@himawari-agent/application";
import { expect, it } from "vitest";
import {
  type MemoryBackgroundWork,
  type MemoryWorkRequest,
  ProductionMemoryBackground,
} from "../src/production-memory-background.js";

const request = {
  ownerId: "owner-background",
  agentId: "agent-background",
  runId: "run:background",
  threadId: null,
  modelRef: "fixture-model",
  dataClassification: "private",
  correlationId: "correlation-background",
} as unknown as MemoryWorkRequest;

function world(options: { paused?: () => boolean; fallback?: MemoryWorkRequest } = {}) {
  let now = Date.parse("2026-12-14T03:28:49.000Z");
  const timers: { run: () => void; at: number }[] = [];
  const failures: string[] = [];
  const settings = { checkEveryMs: 60_000, firstRetryMs: 60_000, longestRetryMs: 240_000 };
  const make = (work: MemoryBackgroundWork[]) =>
    new ProductionMemoryBackground({
      work,
      settings: () => settings,
      clock: { now: () => new Date(now).toISOString() },
      paused: async () => options.paused?.() ?? false,
      context: async (latest) => latest ?? options.fallback,
      onFailure: (name, error) => failures.push(`${name}:${(error as Error).message}`),
      setTimer: (run, ms) => {
        const timer = { run, at: now + ms };
        timers.push(timer);
        return { cancel: () => timers.splice(timers.indexOf(timer), 1) };
      },
    });
  return {
    make,
    failures,
    elapsedSeconds: () => (now - Date.parse("2026-12-14T03:28:49.000Z")) / 1000,
    nextTimerIn: () => Math.min(...timers.map(({ at }) => at)) - now,
    advance: async (background: ProductionMemoryBackground, ms: number) => {
      now += ms;
      for (const timer of timers.splice(0).filter(({ at }) => at <= now)) timer.run();
      await background.idle();
    },
  };
}

it("runs pending memory work at startup with no chat turn, using the owner's model", async () => {
  const seen: (string | null)[] = [];
  const test = world({ fallback: request });
  const background = test.make([
    { name: "memory-cascade", run: async (used) => void seen.push(used.runId), stop: () => {} },
  ]);

  background.start();
  await background.idle();

  expect(seen).toEqual(["run:background"]);
});

it("runs after a turn has ended, attributing the work to that turn", async () => {
  const seen: string[] = [];
  const test = world();
  const background = test.make([
    { name: "memory-cascade", run: async (used) => void seen.push(used.runId), stop: () => {} },
  ]);
  background.start();
  await background.idle();
  expect(seen).toEqual([]);

  background.wake({ ...request, runId: "run:latest" } as unknown as RuntimeRequest);
  await background.idle();

  expect(seen).toEqual(["run:latest"]);
});

it("retries failed work after a backoff that doubles up to the configured ceiling, and resets once it succeeds", async () => {
  let failing = 4;
  const ranAt: number[] = [];
  const test = world({ fallback: request });
  const background = test.make([
    {
      name: "memory-cascade",
      run: async () => {
        ranAt.push(test.elapsedSeconds());
        if (failing > 0) {
          failing -= 1;
          throw new Error("AI_GATEWAY_AUTH_REJECTED");
        }
      },
      stop: () => {},
    },
  ]);
  background.start();
  await background.idle();
  for (let minute = 0; minute < 14; minute += 1) await test.advance(background, 60_000);

  expect(ranAt.slice(0, 6)).toEqual([0, 60, 180, 420, 660, 720]);
  expect(test.failures).toHaveLength(4);
});

it("keeps one failing kind of work from holding back the others", async () => {
  const seen: string[] = [];
  const test = world({ fallback: request });
  const background = test.make([
    {
      name: "memory-dream",
      run: async () => {
        throw new Error("MEMORY_DREAM_FAILED");
      },
      stop: () => {},
    },
    { name: "memory-cascade", run: async () => void seen.push("cascade"), stop: () => {} },
  ]);

  background.start();
  await background.idle();
  background.wake();
  await background.idle();

  expect(seen).toEqual(["cascade", "cascade"]);
  expect(test.failures).toEqual(["memory-dream:MEMORY_DREAM_FAILED"]);
});

it("does nothing while memory is paused", async () => {
  let runs = 0;
  const test = world({ fallback: request, paused: () => true });
  const background = test.make([
    {
      name: "memory-cascade",
      run: async () => {
        runs += 1;
      },
      stop: () => {},
    },
  ]);

  background.start();
  await background.idle();

  expect(runs).toBe(0);
});

it("stops every kind of work and waits for the pass in flight when the service stops", async () => {
  const stopped: string[] = [];
  let release = () => {};
  let running = false;
  const test = world({ fallback: request });
  const background = test.make([
    {
      name: "memory-cascade",
      run: () =>
        new Promise<void>((resolve) => {
          running = true;
          release = resolve;
        }),
      stop: () => void stopped.push("cascade"),
    },
  ]);
  background.start();
  while (!running) await new Promise((resolve) => setTimeout(resolve, 1));
  let finished = false;
  const stopping = background.stop().then(() => {
    finished = true;
  });
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(stopped).toEqual(["cascade"]);
  expect(finished).toBe(false);

  release();
  await stopping;
  background.wake(request as unknown as RuntimeRequest);

  expect(finished).toBe(true);
  expect(test.failures).toEqual([]);
});
