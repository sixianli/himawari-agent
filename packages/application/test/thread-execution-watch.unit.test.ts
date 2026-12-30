import { createRunId } from "@himawari-agent/domain";
import type { ThreadExecutionStreamEvent } from "@himawari-agent/gateway-contracts";
import { describe, expect, it, vi } from "vitest";
import { ApplicationPortError, PORT_ERROR_CODES } from "../src/ports/common.js";
import type { TraceEvent } from "../src/ports/observability.js";
import type { ThreadRunSelection } from "../src/ports/threads.js";
import { ExecutionLiveFeed } from "../src/services/execution-live-feed.js";
import { ProductThreadGatewayAdapter } from "../src/services/product-thread-gateway-adapter.js";
import type { ThreadExecutionObservation } from "../src/services/thread-execution-projection.js";
import {
  executionToolItemId,
  ThreadExecutionProjection,
} from "../src/services/thread-execution-projection.js";
import { ManualStoredChanges } from "./manual-stored-changes.js";

const at = (seconds: number) => new Date(Date.UTC(2026, 9, 25, 0, 0, seconds)).toISOString();
const scope = { ownerId: "owner-watch", agentId: "agent-watch" };

const readRoundFacts = async ({ runIds }: { readonly runIds: readonly string[] }) =>
  runIds.map((runId) => ({
    runId,
    messageId: `message:${runId}`,
    forMessageId: `message:${runId}`,
    foldedInto: null,
    answer: null,
    receivedAt: at(0),
    startedAt: at(0),
    claimedAt: at(0),
    waitedForRunId: null,
    setAside: false,
    sourceKind: null,
  }));

describe("thread execution observation", () => {
  const runId = createRunId("run-watch");
  const event = (sequence: number, overrides: Partial<TraceEvent> = {}) =>
    ({
      ...scope,
      threadId: "thread-watch",
      runId,
      sequence,
      ...overrides,
    }) as unknown as TraceEvent;
  function projection(input: { readonly events: TraceEvent[]; readonly checkpoint?: unknown }) {
    const readRun = vi.fn(async (_runId: string, after: number, limit: number) =>
      input.events.filter((item) => item.sequence > after).slice(0, limit),
    );
    const value = new ThreadExecutionProjection({
      threads: {},
      trace: { readRun },
      payloads: () => ({ get: async () => undefined }),
      protector: {},
      checkpoints: { read: async () => input.checkpoint },
    } as unknown as ConstructorParameters<typeof ThreadExecutionProjection>[0]);
    return { value, readRun };
  }
  const observe = (target: ThreadExecutionProjection, afterSequence = 0) =>
    target.observeRun({
      ...scope,
      threadId: "thread-watch",
      runId,
      afterSequence,
    });

  it("reports the last Trace sequence from the given point without reading payloads", async () => {
    const { value, readRun } = projection({ events: [event(1), event(2), event(3)] });
    await expect(observe(value)).resolves.toEqual({
      traceSequence: 3,
      checkpointRevision: null,
      liveRevision: null,
    });
    await expect(observe(value, 3)).resolves.toMatchObject({ traceSequence: 3 });
    expect(readRun).toHaveBeenLastCalledWith(runId, 3, 1000);
  });

  it("skips the Trace when asked not to read it", async () => {
    const { value, readRun } = projection({ events: [event(1), event(2)] });
    await expect(
      value.observeRun({
        ...scope,
        threadId: "thread-watch",
        runId,
        afterSequence: 0,
        readTrace: false,
      }),
    ).resolves.toMatchObject({ traceSequence: 0 });
    expect(readRun).not.toHaveBeenCalled();
  });

  it("refuses Trace rows outside the Run scope", async () => {
    const { value } = projection({ events: [event(1, { ownerId: "owner-other" } as never)] });
    await expect(observe(value)).rejects.toThrow("THREAD_EXECUTION_SCOPE_MISMATCH");
  });

  it("changes the checkpoint marker when the checkpoint changes", async () => {
    const first = await observe(projection({ events: [] }).value);
    const second = await observe(
      projection({ events: [], checkpoint: { checkpoint: { phase: "terminal" } } }).value,
    );
    expect(first.checkpointRevision).toBeNull();
    expect(second.checkpointRevision).not.toBeNull();
  });
});

describe("product thread execution watch", () => {
  const subscription = {
    schemaVersion: "gateway.thread.v3",
    kind: "subscription",
    type: "thread.execution_events",
    messageId: "subscription-watch",
    correlationId: "correlation-watch",
    causationId: null,
    scope,
    authority: { deploymentId: "deployment-watch", authorityEpoch: 1, fencingToken: 1 },
    actor: { actorType: "owner", actorId: "subject-watch" },
    payload: { threadId: "thread-watch" },
  } as const;
  const authentication = {
    ownerId: "owner-watch",
    subjectId: "subject-watch",
  } as never;
  const observation = (
    overrides: Partial<ThreadExecutionObservation> = {},
  ): ThreadExecutionObservation => ({
    traceSequence: 1,
    checkpointRevision: null,
    liveRevision: null,
    ...overrides,
  });
  interface ListedRun {
    readonly runId: string;
    readonly revision: number;
    readonly status: string;
    readonly createdAt?: string;
    readonly updatedAt?: string;
  }
  function watcher(input: {
    readonly runs: () => readonly ListedRun[];
    readonly observe: (runId: string, call: number) => ThreadExecutionObservation;
    readonly clock: () => string;
    readonly looks?: number;
    readonly threadStatus?: string;
  }) {
    const controller = new AbortController();
    const changes = new ManualStoredChanges();
    const chosen: ThreadRunSelection[] = [];
    let calls = 0;
    const observeRun = vi.fn(async ({ runId }: { runId: string }) => input.observe(runId, calls++));
    const read = vi.fn(
      async ({ runId, afterSequence }: { runId: string; afterSequence: number }) => ({
        records: [
          {
            id: `${runId}:${afterSequence + 1}`,
            sequence: afterSequence + 1,
            itemId: `${runId}:step`,
            kind: "tool",
            phase: "started",
            name: "web_search",
            text: "",
            input: "",
            output: "",
            activity: "",
            activityIcon: "",
            fields: [],
            motion: "",
            occurredAt: at(0),
          },
          {
            id: `${runId}:later`,
            sequence: 99,
            itemId: `${runId}:later`,
            kind: "tool",
            phase: "started",
            name: "web_fetch",
            text: "",
            input: "",
            output: "",
            activity: "",
            activityIcon: "",
            fields: [],
            motion: "",
            occurredAt: at(0),
          },
          {
            id: `live:${runId}:writing`,
            sequence: 99,
            itemId: `${runId}:step`,
            kind: "status",
            phase: "updated",
            name: "runtime.tool_call.writing",
            text: "120",
            input: "",
            output: "",
            activity: "",
            activityIcon: "",
            fields: [],
            motion: "",
            occurredAt: at(0),
          },
        ],
        nextSequence: null,
      }),
    );
    const adapter = new ProductThreadGatewayAdapter({
      repository: {
        read: async () => ({ id: "thread-watch", status: input.threadStatus ?? "active" }),
        readRoundFacts,
        listRuns: async (
          _owner: string,
          _agent: string,
          _thread: string,
          only: ThreadRunSelection,
        ) => {
          chosen.push(only);
          return input.runs().map((run) => ({
            createdAt: at(0),
            updatedAt: at(0),
            ...run,
            runId: createRunId(run.runId),
          }));
        },
      },
      execution: { read, observeRun },
      clock: { now: input.clock },
      changes,
    } as unknown as ConstructorParameters<typeof ProductThreadGatewayAdapter>[0]);
    return { adapter, controller, changes, chosen, looks: input.looks ?? 1, observeRun, read };
  }
  async function watch(
    target: ReturnType<typeof watcher>,
    meanwhile: () => Promise<void> = async () => {
      for (let look = 1; look < target.looks; look += 1) {
        target.changes.note();
        await vi.advanceTimersByTimeAsync(100);
      }
    },
  ) {
    vi.useFakeTimers();
    const events: ThreadExecutionStreamEvent[] = [];
    const watching = (async () => {
      for await (const event of target.adapter.watchExecution({
        authentication,
        subscription: subscription as never,
        signal: target.controller.signal,
      }))
        events.push(event);
    })();
    watching.catch(() => undefined);
    try {
      await vi.advanceTimersByTimeAsync(0);
      await meanwhile();
      target.controller.abort();
      await watching;
      return events;
    } finally {
      vi.useRealTimers();
    }
  }
  const collect = async (target: ReturnType<typeof watcher>) =>
    (await watch(target)).flatMap((event) =>
      event.type === "thread.execution_changed" ? [event.payload] : [],
    );
  const pushed = async (target: ReturnType<typeof watcher>) =>
    (await watch(target)).flatMap((event) =>
      event.type === "thread.execution_records" ? [event.payload] : [],
    );

  it("pushes the new steps of a Run in progress and never scans the Trace of a finished one", async () => {
    let now = 0;
    const target = watcher({
      runs: () => [
        { runId: "run-active", revision: 2, status: "running" },
        { runId: "run-settled", revision: 4, status: "completed" },
      ],
      observe: (runId, call) =>
        runId === "run-active"
          ? observation({ traceSequence: call < 2 ? 1 : 2 })
          : observation({ traceSequence: 0 }),
      clock: () => at(now++),
      looks: 4,
    });
    const events = await pushed(target);
    expect(
      events.map(({ runId, afterSequence, traceSequence, runStatus, records }) => [
        runId,
        runStatus,
        afterSequence,
        traceSequence,
        records.map((record) => record.id),
      ]),
    ).toEqual([
      ["run-active", "running", 0, 1, ["run-active:1", "live:run-active:writing"]],
      ["run-active", "running", 1, 2, ["run-active:2", "live:run-active:writing"]],
    ]);
    expect(target.read.mock.calls.map(([input]) => input.afterSequence)).toEqual([0, 1]);
    expect(
      target.observeRun.mock.calls
        .filter(([input]) => input.runId === "run-settled")
        .map(([input]) => (input as { readTrace?: boolean }).readTrace),
    ).toEqual([]);
  });

  it("[ADR-0428-D8] goes on telling about the other Runs when one is taken out of the chat while being read", async () => {
    let now = 0;
    const target = watcher({
      runs: () => [
        { runId: "run-passed-over", revision: 2, status: "running" },
        { runId: "run-active", revision: 2, status: "running" },
      ],
      observe: (_runId, call) => observation({ traceSequence: call + 1 }),
      clock: () => at(now++),
    });
    const read = target.read.getMockImplementation();
    target.read.mockImplementation(async (input) => {
      if (input.runId === "run-passed-over")
        throw new ApplicationPortError(PORT_ERROR_CODES.NOT_FOUND, "THREAD_EXECUTION_NOT_FOUND");
      if (!read) throw new Error("READ_MISSING");
      return read(input);
    });
    expect((await pushed(target)).map(({ runId }) => runId)).toEqual(["run-active"]);
  });

  it("REVERSE: a Run that cannot be read for another reason still stops the watch", async () => {
    const target = watcher({
      runs: () => [{ runId: "run-active", revision: 2, status: "running" }],
      observe: () => observation(),
      clock: () => at(0),
    });
    target.read.mockRejectedValue(new Error("DISK_GONE"));
    await expect(pushed(target)).rejects.toThrow("DISK_GONE");
  });

  it("does not ask the phone to reread the conversation while a Run only adds steps", async () => {
    let now = 0;
    const target = watcher({
      runs: () => [{ runId: "run-active", revision: 2, status: "running" }],
      observe: (_runId, call) => observation({ traceSequence: call + 1 }),
      clock: () => at(now++),
      looks: 4,
    });
    expect(await collect(target)).toEqual([]);
  });

  it("announces a Run only when its recorded revision changes", async () => {
    let now = 0;
    let listed = 0;
    const target = watcher({
      runs: () => {
        listed += 1;
        return [
          { runId: "run-active", revision: listed > 2 ? 3 : 2, status: "running" },
          { runId: "run-settled", revision: 4, status: "completed" },
        ];
      },
      observe: (_runId, call) => observation({ traceSequence: call + 1 }),
      clock: () => at(now++),
      looks: 4,
    });
    expect(await collect(target)).toEqual([
      expect.objectContaining({ threadId: "thread-watch", runId: "run-active", runRevision: 3 }),
    ]);
    expect(
      target.observeRun.mock.calls.filter(([input]) => input.runId === "run-settled"),
    ).toHaveLength(0);
  });

  it("pushes a Run again when only its in-memory writing progress moved", async () => {
    let now = 0;
    const target = watcher({
      runs: () => [{ runId: "run-writing", revision: 2, status: "running" }],
      observe: (_runId, call) => observation({ liveRevision: call < 2 ? 7 : 8 }),
      clock: () => at(now++),
      looks: 4,
    });
    const events = await pushed(target);
    expect(
      events.map(({ afterSequence, traceSequence, records }) => [
        afterSequence,
        traceSequence,
        records.filter((record) => record.id.startsWith("live:")).length,
      ]),
    ).toEqual([
      [0, 1, 1],
      [1, 1, 1],
    ]);
  });

  it("reads nothing while nothing is stored, looks once for a burst, and stops listening when the watcher leaves", async () => {
    const target = watcher({
      runs: () => [{ runId: "run-active", revision: 2, status: "running" }],
      observe: () => observation(),
      clock: () => at(0),
    });
    const looked: number[] = [];
    await watch(target, async () => {
      await vi.advanceTimersByTimeAsync(20_000);
      looked.push(target.chosen.length);
      for (let write = 0; write < 50; write += 1) target.changes.note();
      await vi.advanceTimersByTimeAsync(1_000);
      looked.push(target.chosen.length);
      await vi.advanceTimersByTimeAsync(30_000);
      looked.push(target.chosen.length);
    });
    expect(looked).toEqual([1, 2, 3]);
    expect(target.changes.listenerCount).toBe(0);
  });

  it("asks only for the Runs that can have moved since the last look", async () => {
    let now = 100;
    const target = watcher({
      runs: () => [
        { runId: "run-active", revision: 2, status: "running" },
        { runId: "run-settled", revision: 4, status: "completed" },
      ],
      observe: () => observation(),
      clock: () => at(now),
    });
    await watch(target, async () => {
      now = 200;
      target.changes.note();
      await vi.advanceTimersByTimeAsync(100);
      now = 300;
      target.changes.note();
      await vi.advanceTimersByTimeAsync(100);
    });
    expect(target.chosen).toEqual([
      { unfinished: true, takenBack: true, changedSince: at(40), runIds: [] },
      { unfinished: true, takenBack: true, changedSince: at(40), runIds: ["run-active"] },
      { unfinished: true, takenBack: true, changedSince: at(140), runIds: ["run-active"] },
    ]);
  });

  it("announces a Run that had ended before anyone watched when it changes later", async () => {
    let runs: ListedRun[] = [];
    const target = watcher({
      runs: () => runs,
      observe: () => observation({ traceSequence: 1 }),
      clock: () => at(100),
    });
    const events = await watch(target, async () => {
      runs = [{ runId: "run-old", revision: 5, status: "completed", createdAt: at(1) }];
      target.changes.note();
      await vi.advanceTimersByTimeAsync(100);
    });
    expect(events.map(({ type }) => type)).toEqual([
      "thread.execution_records",
      "thread.execution_changed",
    ]);
  });

  it("stays quiet about a Run that began and ended between two looks", async () => {
    let runs: ListedRun[] = [];
    const target = watcher({
      runs: () => runs,
      observe: () => observation({ traceSequence: 1 }),
      clock: () => at(100),
    });
    const events = await watch(target, async () => {
      runs = [{ runId: "run-quick", revision: 5, status: "completed", createdAt: at(101) }];
      target.changes.note();
      await vi.advanceTimersByTimeAsync(100);
    });
    expect(events).toEqual([]);
  });

  it("looks again five seconds after a Run ended, for steps written behind it", async () => {
    let status = "running";
    let traceSequence = 1;
    let now = 0;
    const target = watcher({
      runs: () => [{ runId: "run-ending", revision: status === "running" ? 1 : 2, status }],
      observe: () => observation({ traceSequence }),
      clock: () => at(now),
    });
    const events = await watch(target, async () => {
      status = "completed";
      target.changes.note();
      await vi.advanceTimersByTimeAsync(100);
      traceSequence = 2;
      target.changes.note();
      now = 5;
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(
      events.flatMap((event) =>
        event.type === "thread.execution_records"
          ? [[event.payload.runStatus, event.payload.traceSequence]]
          : [],
      ),
    ).toEqual([
      ["running", 1],
      ["completed", 1],
      ["completed", 2],
    ]);
  });

  it("observes again when the Run revision changes and ends for an unreadable Thread", async () => {
    let listed = 0;
    const target = watcher({
      runs: () => [{ runId: "run-revised", revision: ++listed > 1 ? 2 : 1, status: "completed" }],
      observe: () => observation({ traceSequence: 1 }),
      clock: () => at(0),
      looks: 3,
    });
    expect(
      (await pushed(target)).map((item) => [item.runRevision, item.afterSequence, item.runStatus]),
    ).toEqual([[2, 0, "completed"]]);
    expect(
      target.observeRun.mock.calls.map(([input]) => (input as { readTrace?: boolean }).readTrace),
    ).toEqual([true]);
    const trashed = watcher({
      runs: () => [],
      observe: () => observation(),
      clock: () => at(0),
      looks: 2,
      threadStatus: "trashed",
    });
    await expect(collect(trashed)).rejects.toThrow("THREAD_EXECUTION_NOT_FOUND");
  });

  it("pushes answer text and wakes on new records without waiting for the poll", async () => {
    const live = new ExecutionLiveFeed();
    const controller = new AbortController();
    let traceSequence = 1;
    const observeRun = vi.fn(async () => observation({ traceSequence }));
    const adapter = new ProductThreadGatewayAdapter({
      repository: {
        read: async () => ({ id: "thread-watch", status: "active" }),
        readRoundFacts,
        listRuns: async () => [
          {
            runId: createRunId("run-live"),
            revision: 1,
            status: "running",
            createdAt: at(0),
            updatedAt: at(0),
          },
        ],
      },
      execution: {
        read: vi.fn(async () => ({ records: [], nextSequence: null })),
        observeRun,
      },
      clock: { now: () => at(0) },
      changes: new ManualStoredChanges(),
      live,
    } as unknown as ConstructorParameters<typeof ProductThreadGatewayAdapter>[0]);
    live.assistantText({ threadId: "thread-watch", runId: "run-live", timestamp: 1, text: "向日" });
    live.assistantText({ threadId: "thread-other", runId: "run-x", timestamp: 1, text: "别处" });
    const started = Date.now();
    const seen: unknown[] = [];
    for await (const event of adapter.watchExecution({
      authentication,
      subscription: subscription as never,
      signal: controller.signal,
    })) {
      seen.push(
        event.type === "thread.execution_text"
          ? ["text", event.payload.offset, event.payload.text]
          : event.type === "thread.execution_changed"
            ? ["changed", event.payload.traceSequence]
            : event.type === "thread.execution_records"
              ? ["steps", event.payload.traceSequence]
              : ["written", event.payload.offset, event.payload.text],
      );
      if (seen.length === 2) {
        live.assistantText({
          threadId: "thread-watch",
          runId: "run-live",
          timestamp: 1,
          text: "向日葵的",
        });
        live.assistantText({
          threadId: "thread-watch",
          runId: "run-live",
          timestamp: 1,
          text: "向日葵的一生",
        });
      }
      if (seen.length === 3) {
        traceSequence = 2;
        live.changed("run-live");
      }
      if (seen.length === 4) controller.abort();
    }
    expect(seen).toEqual([
      ["text", 0, "向日"],
      ["steps", 1],
      ["text", 2, "葵的一生"],
      ["steps", 2],
    ]);
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  it("[I-261223-74o2] gives back everything a Run said before it stopped when the conversation is opened again, and repeats nothing still being written", async () => {
    const live = new ExecutionLiveFeed();
    const controller = new AbortController();
    const saidWords = vi.fn(async (runId: string) =>
      runId === "run-waiting"
        ? [
            { timestamp: 1, text: "我去看五个网站。" },
            { timestamp: 2, text: "前三家都没货。" },
          ]
        : [
            { timestamp: 7, text: "先说一句。" },
            { timestamp: 8, text: "正在" },
          ],
    );
    const listed = (runId: string, status: string) => ({
      runId: createRunId(runId),
      revision: 1,
      status,
      createdAt: at(0),
      updatedAt: at(0),
    });
    const adapter = new ProductThreadGatewayAdapter({
      repository: {
        read: async () => ({ id: "thread-watch", status: "active" }),
        listRuns: async () => [
          listed("run-waiting", "awaiting_approval"),
          listed("run-writing", "running"),
          listed("run-done", "completed"),
          listed("run-broken", "failed"),
        ],
      },
      execution: {
        read: async () => ({ records: [], nextSequence: null }),
        observeRun: async () => observation(),
      },
      clock: { now: () => at(0) },
      changes: new ManualStoredChanges(),
      live,
      saidWords,
    } as unknown as ConstructorParameters<typeof ProductThreadGatewayAdapter>[0]);
    live.assistantText({
      threadId: "thread-watch",
      runId: "run-writing",
      timestamp: 8,
      text: "正在写",
    });
    const seen: unknown[] = [];
    for await (const event of adapter.watchExecution({
      authentication,
      subscription: subscription as never,
      signal: controller.signal,
    })) {
      if (event.type !== "thread.execution_text") break;
      seen.push([event.payload.runId, event.payload.offset, event.payload.text]);
      if (seen.length === 4) controller.abort();
    }
    expect(seen).toEqual([
      ["run-waiting", 0, "我去看五个网站。"],
      ["run-waiting", 0, "前三家都没货。"],
      ["run-writing", 0, "先说一句。"],
      ["run-writing", 0, "正在写"],
    ]);
    expect(saidWords.mock.calls.map(([runId]) => runId)).toEqual(["run-waiting", "run-writing"]);
  });

  it("[ADR-0390] an opening taken back does not return when the conversation is opened again while the answer is being written", async () => {
    const live = new ExecutionLiveFeed();
    const controller = new AbortController();
    const saidWords = vi.fn(async (runId: string) =>
      runId === "run-waiting"
        ? [
            { timestamp: 1, text: "我去看五个网站。" },
            { timestamp: 2, text: "前三家都没货。" },
          ]
        : [
            { timestamp: 7, text: "先说一句。" },
            { timestamp: 8, text: "正在" },
          ],
    );
    const listed = (runId: string, status: string) => ({
      runId: createRunId(runId),
      revision: 1,
      status,
      createdAt: at(0),
      updatedAt: at(0),
    });
    const adapter = new ProductThreadGatewayAdapter({
      repository: {
        read: async () => ({ id: "thread-watch", status: "active" }),
        listRuns: async () => [
          listed("run-waiting", "awaiting_approval"),
          listed("run-writing", "running"),
          listed("run-done", "completed"),
          listed("run-broken", "failed"),
        ],
      },
      execution: {
        read: async () => ({ records: [], nextSequence: null }),
        observeRun: async () => observation(),
      },
      clock: { now: () => at(0) },
      changes: new ManualStoredChanges(),
      live,
      saidWords,
    } as unknown as ConstructorParameters<typeof ProductThreadGatewayAdapter>[0]);
    live.assistantText({
      threadId: "thread-watch",
      runId: "run-writing",
      timestamp: 8,
      text: "正在写",
    });
    live.withdraw({ threadId: "thread-watch", runId: "run-writing", timestamp: 7 });
    const seen: unknown[] = [];
    for await (const event of adapter.watchExecution({
      authentication,
      subscription: subscription as never,
      signal: controller.signal,
    })) {
      if (event.type !== "thread.execution_text") break;
      seen.push([event.payload.runId, event.payload.offset, event.payload.text]);
      if (seen.length === 3) controller.abort();
    }
    expect(seen).toEqual([
      ["run-waiting", 0, "我去看五个网站。"],
      ["run-waiting", 0, "前三家都没货。"],
      ["run-writing", 0, "正在写"],
    ]);
    expect(saidWords.mock.calls.map(([runId]) => runId)).toEqual(["run-waiting", "run-writing"]);
  });

  it("tells the watcher when her first characters were written, not when they were sent", async () => {
    const times = ["2026-11-26T03:00:01.000Z", "2026-11-26T03:00:02.000Z"];
    const live = new ExecutionLiveFeed(() => times.shift() ?? "unused");
    const controller = new AbortController();
    const adapter = new ProductThreadGatewayAdapter({
      repository: {
        read: async () => ({ id: "thread-watch", status: "active" }),
        readRoundFacts,
        listRuns: async () => [
          {
            runId: createRunId("run-live"),
            revision: 1,
            status: "running",
            createdAt: at(0),
            updatedAt: at(0),
          },
        ],
      },
      execution: {
        read: vi.fn(async () => ({ records: [], nextSequence: null })),
        observeRun: vi.fn(async () => observation()),
      },
      clock: { now: () => at(30) },
      changes: new ManualStoredChanges(),
      live,
    } as unknown as ConstructorParameters<typeof ProductThreadGatewayAdapter>[0]);
    const stamps: unknown[] = [];
    const watching = (async () => {
      for await (const event of adapter.watchExecution({
        authentication,
        subscription: subscription as never,
        signal: controller.signal,
      })) {
        if (event.type !== "thread.execution_text") continue;
        stamps.push([event.payload.text, event.payload.emittedAt, event.payload.observedAt]);
        if (stamps.length === 2) controller.abort();
      }
    })();
    await new Promise((resolve) => setTimeout(resolve, 20));
    live.assistantText({ threadId: "thread-watch", runId: "run-live", timestamp: 1, text: "好的" });
    await new Promise((resolve) => setTimeout(resolve, 20));
    live.assistantText({
      threadId: "thread-watch",
      runId: "run-live",
      timestamp: 1,
      text: "好的，查到了",
    });
    await watching;
    expect(stamps).toEqual([
      ["好的", "2026-11-26T03:00:01.000Z", at(30)],
      ["，查到了", "2026-11-26T03:00:02.000Z", at(30)],
    ]);
  });
  it("sends a joining watcher what the file has so far, then only the new text, on the step's own item", async () => {
    const live = new ExecutionLiveFeed();
    const controller = new AbortController();
    const adapter = new ProductThreadGatewayAdapter({
      repository: {
        read: async () => ({ id: "thread-watch", status: "active" }),
        readRoundFacts,
        listRuns: async () => [
          {
            runId: createRunId("run-live"),
            revision: 1,
            status: "running",
            createdAt: at(0),
            updatedAt: at(0),
          },
        ],
      },
      execution: { read: vi.fn(), observeRun: vi.fn(async () => observation()) },
      clock: { now: () => at(0) },
      changes: new ManualStoredChanges(),
      live,
    } as unknown as ConstructorParameters<typeof ProductThreadGatewayAdapter>[0]);
    const write = (content: string) =>
      live.toolProgress({
        threadId: "thread-watch",
        runId: "run-live",
        calls: [{ id: "call-1", name: "write", arguments: { path: "a.html" }, bytes: 1, content }],
      });
    write("<html>");
    const written: unknown[] = [];
    for await (const event of adapter.watchExecution({
      authentication,
      subscription: subscription as never,
      signal: controller.signal,
    })) {
      if (event.type !== "thread.execution_tool_content") continue;
      written.push([event.payload.itemId, event.payload.offset, event.payload.text]);
      if (written.length === 1) write("<html><p>Hi");
      if (written.length === 2) controller.abort();
    }
    const item = executionToolItemId("call-1");
    expect(written).toEqual([
      [item, 0, "<html>"],
      [item, 6, "<p>Hi"],
    ]);
  });
});
