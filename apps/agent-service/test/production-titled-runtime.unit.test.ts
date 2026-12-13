import type { RuntimeEvent, RuntimeRequest } from "@himawari-agent/application";
import { expect, it, vi } from "vitest";
import { createProductionTitledRuntime } from "../src/production-titled-runtime.js";

const runId = "run:titled-runtime" as RuntimeRequest["runId"];
const request = { runId, threadId: "thread:titled-runtime" } as unknown as RuntimeRequest;
const at = "2026-10-26T12:40:09.911Z";
const events: RuntimeEvent[] = [
  {
    type: "runtime.message",
    runId,
    phase: "started",
    role: "assistant",
    sequence: 1,
    payloadRef: "payload:answer" as never,
    occurredAt: at,
  },
  {
    type: "runtime.completed",
    runId,
    occurredAt: at,
    output: { kind: "answer", contentRef: "payload:answer" } as never,
  },
];

function deferred() {
  let resolve = () => {};
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function runtimeOf(list: readonly RuntimeEvent[]) {
  return {
    cancel: vi.fn(async () => undefined),
    async *run() {
      yield* list;
    },
  };
}

async function collect(iterable: AsyncIterable<RuntimeEvent>, settle: Promise<unknown>) {
  const seen: string[] = [];
  const reading = (async () => {
    for await (const event of iterable) seen.push(event.type);
  })();
  await Promise.race([reading, settle]);
  return seen;
}

it("completes the Run once the memory dream is admitted, without waiting for the thread title to finish", async () => {
  const memoryStart = vi.fn(async () => undefined);
  const runtime = createProductionTitledRuntime({
    runtime: runtimeOf(events),
    titles: { start: vi.fn(async () => undefined) },
    memoryDream: { start: memoryStart },
    memoryPaused: async () => false,
  });

  const seen = await collect(runtime.run(request), new Promise((done) => setTimeout(done, 200)));

  expect(memoryStart).toHaveBeenCalledWith(request);
  expect(seen).toEqual(["runtime.message", "runtime.completed"]);
});

it("still holds the Run until every background model call is admitted under its lease", async () => {
  const titleAdmitted = deferred();
  const memoryAdmitted = deferred();
  const cascadeAdmitted = deferred();
  const order: string[] = [];
  const runtime = createProductionTitledRuntime({
    runtime: runtimeOf(events),
    titles: { start: () => titleAdmitted.promise.then(() => void order.push("title")) },
    memoryEpisodes: {
      start: async () => void order.push("episodes"),
    },
    memoryDream: { start: () => memoryAdmitted.promise.then(() => void order.push("dream")) },
    memoryCascade: {
      start: () => cascadeAdmitted.promise.then(() => void order.push("cascade")),
    },
    memoryPaused: async () => false,
  });
  const seen: string[] = [];
  const reading = (async () => {
    for await (const event of runtime.run(request)) seen.push(event.type);
  })();

  await new Promise((done) => setTimeout(done, 20));
  expect(seen).toEqual(["runtime.message"]);
  memoryAdmitted.resolve();
  await new Promise((done) => setTimeout(done, 20));
  expect(seen).toEqual(["runtime.message"]);
  cascadeAdmitted.resolve();
  await new Promise((done) => setTimeout(done, 20));
  expect(seen).toEqual(["runtime.message"]);
  titleAdmitted.resolve();
  await reading;

  expect(seen).toEqual(["runtime.message", "runtime.completed"]);
  expect(order).toEqual(["episodes", "dream", "cascade", "title"]);
});

for (const ending of [
  { type: "runtime.failed", runId, errorCode: "PI_MODEL_AUTH_FAILED", occurredAt: at },
  { type: "runtime.cancelled", runId, reasonCode: "run_cancelled", occurredAt: at },
] as const satisfies readonly RuntimeEvent[]) {
  it(`holds a Run that ends with ${ending.type} until the memory work it started is admitted, so the Run's budget is not closed under it`, async () => {
    const episodesAdmitted = deferred();
    const runtime = createProductionTitledRuntime({
      runtime: runtimeOf([events[0] as RuntimeEvent, ending]),
      memoryEpisodes: { start: () => episodesAdmitted.promise },
      memoryPaused: async () => false,
    });
    const seen: string[] = [];
    const reading = (async () => {
      for await (const event of runtime.run(request)) seen.push(event.type);
    })();

    await new Promise((done) => setTimeout(done, 20));
    expect(seen).toEqual(["runtime.message"]);
    episodesAdmitted.resolve();
    await reading;

    expect(seen).toEqual(["runtime.message", ending.type]);
  });
}

it("keeps the memory chain after a turn running when the main model saves memories itself and extraction is off", async () => {
  const order: string[] = [];
  const runtime = createProductionTitledRuntime({
    runtime: runtimeOf(events),
    memoryEpisodes: { start: async () => void order.push("episodes") },
    memoryDream: { start: async () => void order.push("dream") },
    memoryCascade: { start: async () => void order.push("cascade") },
    memoryPaused: async () => false,
  });

  const seen = await collect(runtime.run(request), new Promise((done) => setTimeout(done, 200)));

  expect(seen).toEqual(["runtime.message", "runtime.completed"]);
  expect(order).toEqual(["episodes", "dream", "cascade"]);
});

it("dreams after the rest of the memory chain, and not while memory is paused", async () => {
  const order: string[] = [];
  let paused = false;
  const runtime = createProductionTitledRuntime({
    runtime: runtimeOf(events),
    memoryEpisodes: { start: async () => void order.push("episodes") },
    memoryDream: { start: async () => void order.push("dream") },
    memoryPaused: async () => paused,
  });

  await collect(runtime.run(request), new Promise((done) => setTimeout(done, 200)));
  expect(order).toEqual(["episodes", "dream"]);

  paused = true;
  await collect(runtime.run(request), new Promise((done) => setTimeout(done, 200)));
  expect(order).toEqual(["episodes", "dream"]);
});

it("records uploaded files again before the Run ends, so files in messages folded in mid-run are listed", async () => {
  const recorded: string[] = [];
  const runtime = createProductionTitledRuntime({
    runtime: {
      cancel: vi.fn(async () => undefined),
      async *run() {
        yield events[0] as RuntimeEvent;
        recorded.push("folded");
        yield events[1] as RuntimeEvent;
      },
    },
    uploads: {
      start: vi.fn(async () => {
        recorded.push("recorded");
      }),
    },
    memoryPaused: async () => false,
  });

  const seen = await collect(runtime.run(request), new Promise((done) => setTimeout(done, 200)));

  expect(seen).toEqual(["runtime.message", "runtime.completed"]);
  expect(recorded).toEqual(["recorded", "folded", "recorded"]);
});
