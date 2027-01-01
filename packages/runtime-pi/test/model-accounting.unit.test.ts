import {
  type Api,
  type AssistantMessage,
  type Context,
  createAssistantMessageEventStream,
  type Model,
  type SimpleStreamOptions,
  type TranscriptContext,
} from "@earendil-works/pi-ai";
import { estimateContextTokens, estimateMessageTokens } from "@earendil-works/pi-ai/utils/estimate";
import type {
  ModelInvocationAdmissionPort,
  ModelInvocationPermit,
  RuntimeCancelReason,
  RuntimeEvent,
  RuntimeRequest,
} from "@himawari-agent/application/runtime-port";
import { fixedTimeZone } from "@himawari-agent/application/runtime-port";
import { describe, expect, it, vi } from "vitest";
import type { PiModelBinding } from "../src/model-binding.ts";
import { PiAgentRuntimeAdapter } from "../src/pi-runtime-adapter.ts";
import type { PiAgentRuntimeAdapterDependencies } from "../src/pi-runtime-dependencies.ts";
import { testModelEgress } from "./helpers/model-egress.js";
import { requestContextFor } from "./request-head.ts";

const model: Model<Api> = {
  id: "accounting",
  name: "Accounting",
  api: "faux",
  provider: "fixture",
  baseUrl: "http://127.0.0.1:1",
  reasoning: false,
  input: ["text"],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 65536,
  maxTokens: 128,
};
const now = "2026-09-14T00:00:00.000Z";
const request = {
  ownerId: "owner-accounting",
  agentId: "agent-accounting",
  runId: "run-accounting",
  sessionId: "session-accounting",
  threadId: "thread-accounting",
  modelRef: "model-accounting",
  systemInstructionRef: "system",
  contextEnvelopeRef: "context",
  budget: { maxTurns: 2 },
  correlationId: "accounting",
  dataClassification: "private",
  executionLease: Object.freeze({
    executionLeaseId: "execution-accounting",
    expectedLeaseRevision: 1,
    authorityLeaseId: "authority-accounting",
    authorityFencingToken: 1,
    deploymentId: "deployment-accounting",
    authorityEpoch: 1,
    fencingToken: 1,
    consumerId: "accounting",
  }),
} as unknown as RuntimeRequest;
function message(chosenModel = model): AssistantMessage {
  return {
    role: "assistant",
    content: [{ type: "text", text: "Accounted answer" }],
    api: chosenModel.api,
    provider: chosenModel.provider,
    model: chosenModel.id,
    usage: {
      input: 3,
      output: 2,
      cacheRead: 1,
      cacheWrite: 0,
      totalTokens: 6,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "stop",
    timestamp: Date.parse(now),
  };
}
function fixture(chosenModel = model) {
  const permit = {
    assertActive: vi.fn(async () => {}),
    markStarted: vi.fn(async () => {}),
    releaseReserved: vi.fn(async () => {}),
    settle: vi.fn<ModelInvocationPermit["settle"]>(async () => {}),
    settleRejected: vi.fn<ModelInvocationPermit["settleRejected"]>(async () => {}),
    markUnknown: vi.fn<ModelInvocationPermit["markUnknown"]>(async () => {}),
  };
  const begin = vi.fn<ModelInvocationAdmissionPort["begin"]>(async () => ({
    disposition: "fresh",
    permit,
    identity: {} as never,
  }));
  const binding: PiModelBinding = {
    model: chosenModel,
    modelRuntime: {
      streamSimple: (...args: unknown[]) => (original as (...a: unknown[]) => unknown)(...args),
    } as never,
    descriptor: {
      ref: request.modelRef,
      provider: chosenModel.provider,
      model: chosenModel.id,
      version: "1",
      routingClass: "local",
      priority: 1,
      disclosure: "local_only",
      capabilities: ["text"],
      secretRequirement: null,
    },
    admissionCost: {
      estimatedCostMicros: 10,
      pricing: { input: 1, output: 1, cacheRead: 1, cacheWrite: 1 },
    },
  };
  const original = vi.fn<
    (
      model: Model<Api>,
      context: Context,
      options?: SimpleStreamOptions,
    ) =>
      | ReturnType<typeof createAssistantMessageEventStream>
      | Promise<ReturnType<typeof createAssistantMessageEventStream>>
  >(() => {
    const stream = createAssistantMessageEventStream();
    stream.push({ type: "done", reason: "stop", message: message(chosenModel) });
    return stream;
  });
  let streamOptions: SimpleStreamOptions = {};
  let gate: ModelInvocationAdmissionPort | undefined = {
    context: {
      ownerId: request.ownerId,
      agentId: request.agentId,
      runId: request.runId,
      executionLease: request.executionLease,
    },
    begin,
  };
  const terminals: string[] = [];
  let logicalSlot = "accounting:1";
  const dependencies: PiAgentRuntimeAdapterDependencies = {
    timeZone: fixedTimeZone("UTC"),
    egress: testModelEgress(),
    cwd: process.cwd(),
    now: () => now,
    logicalSlot: () => logicalSlot,
    models: { resolve: async () => binding },
    admission: async () => gate,
    projection: {
      resolveProjection: async () => ({
        systemInstruction: "Use governed execution.",
        history: [],
        prompt: { id: "prompt", content: "Answer", occurredAt: now },
        contextBlocks: [],
      }),
      captureFinalAnswer: async () => "protected-answer",
      proposeCompaction: async () => "compaction",
    },
    tools: {
      listAuthorized: async () => [],
      preflight: async () => {
        throw new Error("No tools expected");
      },
      execute: async () => {
        throw new Error("No tools expected");
      },
    },
    createSession: async (rawOptions) => {
      let listener = (_event: unknown) => {};
      const governed = (rawOptions as unknown as { modelRuntime: unknown }).modelRuntime as {
        streamSimple: (
          model: Model<Api>,
          context: { messages: [] },
          options: SimpleStreamOptions,
        ) => ReturnType<typeof original> | Promise<ReturnType<typeof original>>;
      };
      return {
        session: {
          agent: {},
          subscribe: (next: typeof listener) => {
            listener = next;
            return () => {};
          },
          prompt: async () => {
            const stream = await governed.streamSimple(
              chosenModel,
              (await requestContextFor(rawOptions as unknown as Record<string, unknown>)) as never,
              streamOptions,
            );
            for await (const event of stream) {
              if (event.type === "done" || event.type === "error") {
                terminals.push(event.type);
                listener({
                  type: "message_end",
                  message: event.type === "done" ? event.message : event.error,
                });
              }
            }
            listener({ type: "agent_settled" });
          },
          waitForIdle: async () => {},
          abort: async () => {},
          dispose: () => {},
        },
      } as unknown as Awaited<
        ReturnType<NonNullable<PiAgentRuntimeAdapterDependencies["createSession"]>>
      >;
    },
  };
  return {
    permit,
    begin,
    binding,
    original,
    dependencies,
    terminals,
    setGate: (value: typeof gate) => {
      gate = value;
    },
    getGate: () => gate,
    setLogicalSlot: (value: string) => {
      logicalSlot = value;
    },
    setOptions: (value: SimpleStreamOptions) => {
      streamOptions = value;
    },
    run: async () => {
      const events: RuntimeEvent[] = [];
      for await (const event of new PiAgentRuntimeAdapter(dependencies).run(request))
        events.push(event);
      return events;
    },
  };
}
function failure(events: RuntimeEvent[]) {
  expect(events.at(-1)).toMatchObject({ type: "runtime.failed" });
  expect(events.some((event) => event.type === "runtime.completed")).toBe(false);
}

describe("model stream admission and uncertain accounting", () => {
  it("settles actual usage before publishing a completed response", async () => {
    const f = fixture();
    expect((await f.run()).at(-1)).toMatchObject({ type: "runtime.completed" });
    expect(f.permit.settle).toHaveBeenCalledExactlyOnceWith({
      inputTokens: 4,
      outputTokens: 2,
      cacheReadTokens: 1,
      cacheWriteTokens: 0,
      answeredPricing: null,
    });
    expect(f.permit.markStarted).toHaveBeenCalledOnce();
    expect(f.permit.releaseReserved).not.toHaveBeenCalled();
    expect(f.permit.markUnknown).not.toHaveBeenCalled();
  });
  it.each(["ownerId", "agentId", "runId", "missing-gate", "mutable-lease", "empty-slot"])(
    "refuses a mismatched admission boundary (%s) before contacting the provider",
    async (field) => {
      const f = fixture();
      const gate = f.getGate();
      if (!gate) throw new Error("Missing gate");
      if (field === "missing-gate") f.setGate(undefined);
      else if (field === "empty-slot") f.setLogicalSlot(" ");
      else
        f.setGate({
          ...gate,
          context: {
            ...gate.context,
            ...(field === "mutable-lease"
              ? { executionLease: { ...request.executionLease } }
              : { [field]: "other" }),
          },
        });
      failure(await f.run());
      expect(f.begin).not.toHaveBeenCalled();
      expect(f.original).not.toHaveBeenCalled();
    },
  );
  it("reports why admission threw instead of only failing the run", async () => {
    const f = fixture();
    const failures: { readonly code: string; readonly reason: string | null }[] = [];
    Object.assign(f.dependencies, {
      onModelAdmissionFailed: (_request: RuntimeRequest, value: (typeof failures)[number]) =>
        failures.push(value),
    });
    f.begin.mockRejectedValue(
      Object.assign(new Error("Budget account is not available for a new allocation"), {
        code: "PORT_CONFLICT",
      }),
    );
    failure(await f.run());
    expect(f.original).not.toHaveBeenCalled();
    expect(failures).toEqual([
      { code: "PORT_CONFLICT", reason: "Budget account is not available for a new allocation" },
    ]);
  });
  it.each(["replay", "blocked"] as const)(
    "does not reissue an invocation with disposition %s",
    async (disposition) => {
      const f = fixture();
      f.begin.mockResolvedValue({ disposition } as never);
      failure(await f.run());
      expect(f.original).not.toHaveBeenCalled();
      expect(f.permit.markStarted).not.toHaveBeenCalled();
    },
  );
  it.each(["input", "output", "cacheRead", "cacheWrite", "missing-usage"])(
    "[ADR-0405] books an estimate for invalid usage %s, never a free successful response",
    async (field) => {
      const f = fixture();
      f.original.mockImplementation(() => {
        const stream = createAssistantMessageEventStream();
        const value = message();
        if (field === "missing-usage") Object.assign(value, { usage: undefined });
        else Object.assign(value.usage, { [field]: -1 });
        stream.push({ type: "done", reason: "stop", message: value });
        return stream;
      });
      failure(await f.run());
      expect(f.permit.settle).toHaveBeenCalledOnce();
      expect(f.permit.settle.mock.calls[0]?.[0]?.inputTokens).toBeGreaterThan(0);
      expect(f.permit.markUnknown).not.toHaveBeenCalled();
    },
  );
  it.each([false, true])(
    "retains uncertainty when settlement fails (unknown write fails=%s)",
    async (unknownFails) => {
      const f = fixture();
      f.permit.settle.mockRejectedValue(new Error("settlement failed"));
      if (unknownFails) f.permit.markUnknown.mockRejectedValue(new Error("state unavailable"));
      failure(await f.run());
      expect(f.permit.markUnknown).toHaveBeenCalledExactlyOnceWith("transport_unresolved");
      expect(f.terminals).toEqual(["error"]);
      expect(f.permit.releaseReserved).not.toHaveBeenCalled();
    },
  );
  it.each([false, true])(
    "does not claim a rejected pre-start release succeeded (unknown fails=%s)",
    async (unknownFails) => {
      const f = fixture();
      f.permit.assertActive.mockRejectedValue(new Error("lease lost"));
      f.permit.releaseReserved.mockRejectedValue(new Error("uncertain start"));
      if (unknownFails) f.permit.markUnknown.mockRejectedValue(new Error("state unavailable"));
      failure(await f.run());
      expect(f.permit.releaseReserved).toHaveBeenCalledOnce();
      expect(f.permit.markUnknown).toHaveBeenCalledExactlyOnceWith("transport_unresolved");
      expect(f.original).not.toHaveBeenCalled();
    },
  );
  it.each(["before", "after-secret", "after-start"])(
    "handles cancellation %s with the correct accounting state",
    async (phase) => {
      const f = fixture();
      const controller = new AbortController();
      f.setOptions({ signal: controller.signal });
      if (phase === "before") controller.abort();
      if (phase === "after-secret")
        f.permit.assertActive
          .mockImplementationOnce(async () => {})
          .mockImplementationOnce(async () => {
            controller.abort();
          });
      if (phase === "after-start")
        f.permit.markStarted.mockImplementation(async () => {
          controller.abort();
        });
      failure(await f.run());
      expect(f.original).not.toHaveBeenCalled();
      if (phase === "after-start") {
        expect(f.permit.markUnknown).toHaveBeenCalledExactlyOnceWith("cancel_unresolved");
        expect(f.permit.releaseReserved).not.toHaveBeenCalled();
      } else {
        expect(f.permit.releaseReserved).toHaveBeenCalledOnce();
        expect(f.permit.markUnknown).not.toHaveBeenCalled();
      }
    },
  );
  it.each(["throws", "no-terminal", "provider-error"])(
    "[ADR-0405] books an estimate for a call the provider broke off (%s), so the round can still be resumed",
    async (kind) => {
      const f = fixture();
      f.original.mockImplementation(() => {
        if (kind === "throws") throw new Error("private provider failure");
        const stream = createAssistantMessageEventStream();
        if (kind === "provider-error")
          stream.push({
            type: "error",
            reason: "error",
            error: { ...message(), stopReason: "error", errorMessage: "503 provider unavailable" },
          });
        else stream.end();
        return stream;
      });
      failure(await f.run());
      expect(f.permit.settle).toHaveBeenCalledOnce();
      expect(f.permit.settle.mock.calls[0]?.[0]?.inputTokens).toBeGreaterThan(0);
      expect(f.permit.markUnknown).not.toHaveBeenCalled();
      expect(f.permit.releaseReserved).not.toHaveBeenCalled();
    },
  );
});

describe("a model call stopped mid-stream", () => {
  async function stopMidStream(reason: RuntimeCancelReason) {
    const f = fixture();
    const controller = new AbortController();
    f.setOptions({ signal: controller.signal });
    const said: AssistantMessage = {
      ...message(),
      content: [{ type: "text", text: "比较三家牙科的评价和价格，先看第一家" }],
      usage: {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      stopReason: "aborted",
    };
    const stream = createAssistantMessageEventStream();
    let streaming = () => {};
    const opened = new Promise<void>((resolve) => {
      streaming = resolve;
    });
    f.original.mockImplementation(() => {
      stream.push({ type: "text_delta", contentIndex: 0, delta: "比较", partial: said });
      streaming();
      return stream;
    });
    const adapter = new PiAgentRuntimeAdapter(f.dependencies);
    const events: RuntimeEvent[] = [];
    const running = (async () => {
      for await (const event of adapter.run(request)) events.push(event);
    })();
    await opened;
    await adapter.cancel(request.runId, reason);
    controller.abort();
    stream.push({ type: "error", reason: "aborted", error: said });
    stream.end();
    await running;
    const sent = f.original.mock.calls[0]?.[1] as unknown as TranscriptContext;
    return { f, said, sent };
  }

  it("settles an estimate from what was sent and received when the run is cancelled", async () => {
    const { f, said, sent } = await stopMidStream("run_cancelled");
    const inputTokens = estimateContextTokens(sent).tokens;
    expect(inputTokens).toBeGreaterThan(0);
    expect(f.permit.settle).toHaveBeenCalledExactlyOnceWith({
      inputTokens,
      outputTokens: estimateMessageTokens(said),
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      answeredPricing: null,
    });
    expect(f.permit.markUnknown).not.toHaveBeenCalled();
  });

  it("keeps the outcome unresolved when the execution is only interrupted", async () => {
    const { f } = await stopMidStream("execution_interrupted");
    expect(f.permit.settle).not.toHaveBeenCalled();
    expect(f.permit.markUnknown).toHaveBeenCalledExactlyOnceWith("cancel_unresolved");
  });
});
