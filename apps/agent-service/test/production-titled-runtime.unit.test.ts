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

it("completes the Run without waiting for the thread title to finish", async () => {
  const runtime = createProductionTitledRuntime({
    runtime: runtimeOf(events),
    titles: { start: vi.fn(async () => undefined) },
  });

  const seen = await collect(runtime.run(request), new Promise((done) => setTimeout(done, 200)));

  expect(seen).toEqual(["runtime.message", "runtime.completed"]);
});

it("still holds the Run until the thread title is admitted under its lease", async () => {
  const titleAdmitted = deferred();
  const runtime = createProductionTitledRuntime({
    runtime: runtimeOf(events),
    titles: { start: () => titleAdmitted.promise },
  });
  const seen: string[] = [];
  const reading = (async () => {
    for await (const event of runtime.run(request)) seen.push(event.type);
  })();

  await new Promise((done) => setTimeout(done, 20));
  expect(seen).toEqual(["runtime.message"]);
  titleAdmitted.resolve();
  await reading;

  expect(seen).toEqual(["runtime.message", "runtime.completed"]);
});

for (const ending of [
  events[1] as RuntimeEvent,
  { type: "runtime.failed", runId, errorCode: "PI_MODEL_AUTH_FAILED", occurredAt: at },
  { type: "runtime.cancelled", runId, reasonCode: "run_cancelled", occurredAt: at },
] as const satisfies readonly RuntimeEvent[]) {
  it(`wakes background memory work once a Run that ends with ${ending.type} has ended, never while it runs`, async () => {
    const woken: string[] = [];
    const runtime = createProductionTitledRuntime({
      runtime: runtimeOf([events[0] as RuntimeEvent, ending]),
      memoryBackground: { wake: (woke) => void woken.push(woke.runId) },
    });
    const seen: string[] = [];
    for await (const event of runtime.run(request)) {
      seen.push(event.type);
      expect(woken).toEqual([]);
    }

    expect(seen).toEqual(["runtime.message", ending.type]);
    expect(woken).toEqual([runId]);
  });
}

it("wakes background memory work even when the Run throws", async () => {
  const woken: string[] = [];
  const runtime = createProductionTitledRuntime({
    runtime: {
      cancel: vi.fn(async () => undefined),
      async *run() {
        yield events[0] as RuntimeEvent;
        throw new Error("RUNTIME_BROKE");
      },
    },
    memoryBackground: { wake: (woke) => void woken.push(woke.runId) },
  });

  await expect(collect(runtime.run(request), new Promise(() => {}))).rejects.toThrow(
    "RUNTIME_BROKE",
  );
  expect(woken).toEqual([runId]);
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
  });

  const seen = await collect(runtime.run(request), new Promise((done) => setTimeout(done, 200)));

  expect(seen).toEqual(["runtime.message", "runtime.completed"]);
  expect(recorded).toEqual(["recorded", "folded", "recorded"]);
});
