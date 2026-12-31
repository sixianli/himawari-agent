import type { RuntimeRequest } from "@himawari-agent/application";
import { expect, it } from "vitest";
import {
  type MemoryBackgroundWork,
  type MemoryWorkRequest,
  ProductionMemoryBackground,
} from "../src/production-memory-background.js";
import { ModelOutageBreaker } from "../src/retry-backoff.js";

const emptyBacklog = async () =>
  ({ kind: "queue", count: 0, oldestAt: null, more: false }) as const;

const request = {
  ownerId: "owner-background",
  agentId: "agent-background",
  runId: "run:background",
  threadId: null,
  modelRef: "fixture-model",
  dataClassification: "private",
  correlationId: "correlation-background",
} as unknown as MemoryWorkRequest;

function world(
  options: {
    paused?: () => boolean;
    fallback?: MemoryWorkRequest;
    model?: ModelOutageBreaker;
    onHold?: (name: string, held: boolean) => void;
  } = {},
) {
  let now = Date.parse("2026-12-14T03:28:49.000Z");
  const timers: { run: () => void; at: number }[] = [];
  const failures: string[] = [];
  const settings = {
    checkEveryMs: 60_000,
    firstRetryMs: 60_000,
    longestRetryMs: 240_000,
    lateAfterChecks: 2,
  };
  const make = (work: MemoryBackgroundWork[]) =>
    new ProductionMemoryBackground({
      work,
      settings: () => settings,
      clock: { now: () => new Date(now).toISOString() },
      random: () => 0,
      ...(options.model ? { model: options.model } : {}),
      paused: async () => options.paused?.() ?? false,
      context: async (latest) => latest ?? options.fallback,
      ...(options.onHold ? { onHold: options.onHold } : {}),
      onFailure: (name, error) => failures.push(`${name}:${(error as Error).message}`),
      describeFailure: (error) => ({
        code: (error as Error).message,
        charged: !(error as Error).message.startsWith("FREE_"),
      }),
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
    {
      name: "memory-cascade",
      run: async (used) => void seen.push(used.runId),
      backlog: emptyBacklog,
      stop: () => {},
    },
  ]);

  background.start();
  await background.idle();

  expect(seen).toEqual(["run:background"]);
});

it("runs after a turn has ended, attributing the work to that turn", async () => {
  const seen: string[] = [];
  const test = world();
  const background = test.make([
    {
      name: "memory-cascade",
      run: async (used) => void seen.push(used.runId),
      backlog: emptyBacklog,
      stop: () => {},
    },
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
      backlog: emptyBacklog,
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
      backlog: emptyBacklog,
      stop: () => {},
    },
    {
      name: "memory-cascade",
      run: async () => void seen.push("cascade"),
      backlog: emptyBacklog,
      stop: () => {},
    },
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
      backlog: emptyBacklog,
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
      backlog: emptyBacklog,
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

it("reports when it last checked, when it checks next, and each retry with its cause and cost", async () => {
  const test = world({ fallback: request });
  let failing = true;
  const background = test.make([
    {
      name: "memory-cascade",
      run: async () => {
        if (failing) throw new Error("FREE_PORT_CONFLICT");
      },
      backlog: emptyBacklog,
      stop: () => {},
    },
  ]);
  expect(background.state()).toMatchObject({ started: false, lastPassAt: null, retries: [] });

  background.start();
  await background.idle();

  expect(background.state()).toEqual({
    started: true,
    stopping: false,
    startedAt: "2026-12-14T03:28:49.000Z",
    passStartedAt: null,
    working: null,
    lastPassAt: "2026-12-14T03:28:49.000Z",
    nextPassAt: "2026-12-14T03:29:49.000Z",
    retries: [
      {
        name: "memory-cascade",
        failures: 1,
        failedAt: "2026-12-14T03:28:49.000Z",
        retryAt: "2026-12-14T03:29:49.000Z",
        code: "FREE_PORT_CONFLICT",
        charged: false,
      },
    ],
    held: [],
  });

  failing = false;
  await test.advance(background, 60_000);

  expect(background.state()).toMatchObject({
    lastPassAt: "2026-12-14T03:29:49.000Z",
    nextPassAt: "2026-12-14T03:30:49.000Z",
    retries: [],
  });
});

it("[I-261212-hijf] makes no memory model calls while the model refuses, tries again when the outage's wait is over, and runs as soon as the model answers", async () => {
  const started = Date.parse("2026-12-14T03:28:49.000Z");
  const at = (seconds: number) => new Date(started + seconds * 1000).toISOString();
  const model = new ModelOutageBreaker({
    settings: () => ({ firstRetryMs: 60_000, longestRetryMs: 3_600_000 }),
    random: () => 0,
  });
  const ranAt: number[] = [];
  const test = world({ fallback: request, model });
  const background = test.make([
    {
      name: "memory-cascade",
      run: async () => void ranAt.push(test.elapsedSeconds()),
      backlog: emptyBacklog,
      stop: () => {},
    },
  ]);
  model.observe({ since: at(0), lastAt: at(0), httpStatus: 403, quotaExceeded: false });
  background.start();
  await background.idle();
  expect(ranAt).toEqual([]);
  expect(test.nextTimerIn()).toBe(60_000);
  await test.advance(background, 60_000);
  expect(ranAt).toEqual([60]);
  model.observe({ since: at(0), lastAt: at(60), httpStatus: 403, quotaExceeded: false });
  await test.advance(background, 60_000);
  expect(ranAt).toEqual([60]);
  model.observe(null);
  await test.advance(background, 60_000);
  expect(ranAt).toEqual([60, 180]);
});

it("[ADR-0440] leaves work that changes memories alone until an exam is passed, says so once, and does it afterwards", async () => {
  const holds: [string, boolean][] = [];
  const ran: string[] = [];
  let held = true;
  const test = world({ fallback: request, onHold: (name, on) => holds.push([name, on]) });
  const work = (name: MemoryBackgroundWork["name"], waits: boolean): MemoryBackgroundWork => ({
    name,
    run: async () => void ran.push(name),
    ...(waits ? { held: async () => held } : {}),
    backlog: emptyBacklog,
    stop: () => {},
  });
  const background = test.make([work("memory-episode", false), work("memory-cascade", true)]);
  background.start();
  await background.idle();
  await test.advance(background, 60_000);
  expect(ran).toEqual(["memory-episode", "memory-episode"]);
  expect(background.state()).toMatchObject({ held: ["memory-cascade"], retries: [] });
  expect(holds).toEqual([["memory-cascade", true]]);

  held = false;
  await test.advance(background, 60_000);
  expect(ran.at(-1)).toBe("memory-cascade");
  expect(background.state().held).toEqual([]);
  expect(holds.at(-1)).toEqual(["memory-cascade", false]);
  expect(test.failures).toEqual([]);
});
