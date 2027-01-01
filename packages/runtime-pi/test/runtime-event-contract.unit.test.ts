import type { Api, Model } from "@earendil-works/pi-ai";
import type {
  RuntimeEvent,
  RuntimeProjection,
  RuntimeRequest,
  RuntimeToolDescriptor,
} from "@himawari-agent/application/runtime-port";
import { fixedTimeZone } from "@himawari-agent/application/runtime-port";
import { describe, expect, it, vi } from "vitest";
import { PiAgentRuntimeAdapter } from "../src/pi-runtime-adapter.ts";
import type { PiAgentRuntimeAdapterDependencies } from "../src/pi-runtime-dependencies.ts";
import { testModelEgress } from "./helpers/model-egress.js";

const now = "2026-09-14T00:00:00.000Z";
const model: Model<Api> = {
  id: "fixture",
  name: "Fixture",
  api: "openai-completions",
  provider: "fixture",
  baseUrl: "http://127.0.0.1:1",
  reasoning: false,
  input: ["text"],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 1024,
  maxTokens: 128,
};
const request = {
  ownerId: "owner-events",
  agentId: "agent-events",
  runId: "run-events",
  sessionId: "session-events",
  threadId: "thread-events",
  modelRef: "model-events",
  systemInstructionRef: "system-events",
  contextEnvelopeRef: "context-events",
  budget: { maxTurns: 2 },
  correlationId: "correlation-events",
  dataClassification: "private",
  executionLease: Object.freeze({
    executionLeaseId: "lease-events",
    expectedLeaseRevision: 1,
    authorityLeaseId: "authority-events",
    authorityFencingToken: 1,
    deploymentId: "deployment-events",
    authorityEpoch: 1,
    fencingToken: 1,
    consumerId: "events",
  }),
} as unknown as RuntimeRequest;
const descriptor: RuntimeToolDescriptor = {
  capabilityRef: "search",
  name: "search",
  description: "Search approved fixtures",
  parameters: { type: "object", properties: {} },
};
const projection: RuntimeProjection = {
  systemInstruction: "Only use approved tools.",
  history: [],
  prompt: { id: "prompt-events", content: "Find a result", occurredAt: now },
  contextBlocks: [],
};
type Event = { type: string; [key: string]: unknown };
type SessionOptions = Parameters<
  NonNullable<PiAgentRuntimeAdapterDependencies["createSession"]>
>[0];
function fixture(
  script: (
    emit: (event: Event) => void,
    options: SessionOptions,
    prompt: string,
  ) => Promise<void> | void,
) {
  const final = vi.fn(async (_input: unknown) => "answer-events");
  const compaction = vi.fn(async (_input: unknown) => "compaction-events");
  const preflight = vi.fn<PiAgentRuntimeAdapterDependencies["tools"]["preflight"]>(async () => ({
    allowed: true,
    permissionDecisionRef: "permission-events",
    reasonCode: "allowed",
  }));
  const execute = vi.fn<PiAgentRuntimeAdapterDependencies["tools"]["execute"]>(async (_input) => ({
    outcome: "succeeded" as const,
    resultRef: "result-events",
    errorCode: null,
    externalActionId: null,
    modelContent: "Confirmed result",
  }));
  const dispose = vi.fn();
  const abort = vi.fn();
  const dependencies: PiAgentRuntimeAdapterDependencies = {
    timeZone: fixedTimeZone("UTC"),
    egress: testModelEgress(),
    cwd: process.cwd(),
    now: () => now,
    logicalSlot: (_run, ordinal) => `slot-${ordinal}`,
    models: {
      resolve: async () => ({
        model,
        modelRuntime: {
          streamSimple: () => {
            throw new Error("Unexpected provider request");
          },
        } as never,
      }),
    },
    projection: {
      resolveProjection: async () => projection,
      captureFinalAnswer: final,
      proposeCompaction: compaction,
    },
    tools: { listAuthorized: async () => [descriptor], preflight, execute },
    createSession: vi.fn(async (options) => {
      let listener: (event: Event) => void = () => undefined;
      return {
        session: {
          agent: {
            abort,
          },
          subscribe: (next: typeof listener) => {
            listener = next;
            return () => {
              listener = () => undefined;
            };
          },
          prompt: async (text: string) => script((event) => listener(event), options, text),
          waitForIdle: async () => undefined,
          abort,
          dispose,
        },
      } as unknown as Awaited<
        ReturnType<NonNullable<PiAgentRuntimeAdapterDependencies["createSession"]>>
      >;
    }),
  };
  const run = async (overrides: Partial<RuntimeRequest> = {}) => {
    const events: RuntimeEvent[] = [];
    for await (const event of new PiAgentRuntimeAdapter(dependencies).run({
      ...request,
      ...overrides,
    }))
      events.push(event);
    return events;
  };
  return { dependencies, run, final, compaction, preflight, execute, dispose, abort };
}
const answer = (extra: Record<string, unknown> = {}) => ({
  role: "assistant",
  content: [{ type: "text", text: "Confirmed answer" }],
  stopReason: "stop",
  ...extra,
});
const finish = (emit: (event: Event) => void, message = answer()) => {
  emit({ type: "message_end", message });
  emit({ type: "agent_settled" });
};

describe("product runtime event and tool contracts", () => {
  it("preserves ordered lifecycle and tool facts without copying their content, with a single final answer", async () => {
    const f = fixture((emit) => {
      emit({ type: "agent_start" });
      emit({ type: "turn_start" });
      emit({ type: "message_start", message: { role: "user", content: "request" } });
      emit({
        type: "message_update",
        message: answer({ content: [{ type: "text", text: "partial" }] }),
      });
      emit({
        type: "tool_execution_start",
        toolName: "search",
        toolCallId: "call-one",
        args: { query: "fixture" },
      });
      emit({
        type: "tool_execution_end",
        toolName: "search",
        toolCallId: "call-one",
        result: "result",
        isError: false,
      });
      emit({ type: "turn_end" });
      finish(emit);
    });
    const events = await f.run();
    expect(events.map((event) => event.type)).toEqual([
      "runtime.model_started",
      "runtime.turn_started",
      "runtime.message",
      "runtime.tool_intent",
      "runtime.tool_result",
      "runtime.turn_completed",
      "runtime.message",
      "runtime.completed",
    ]);
    expect(events.find((event) => event.type === "runtime.turn_completed")).toMatchObject({
      turnId: "run-events:turn:1",
    });
    expect(events.find((event) => event.type === "runtime.tool_intent")).toEqual({
      type: "runtime.tool_intent",
      runId: "run-events",
      capabilityRef: descriptor.capabilityRef,
      toolCallId: "call-one",
      toolName: "search",
      occurredAt: now,
    });
    expect(events.find((event) => event.type === "runtime.tool_result")).toEqual({
      type: "runtime.tool_result",
      runId: "run-events",
      capabilityRef: descriptor.capabilityRef,
      toolCallId: "call-one",
      toolName: "search",
      outcome: {
        outcome: "succeeded",
        productOutcome: "",
        errorCode: "",
        execution: null,
        displayImageRef: null,
      },
      occurredAt: now,
    });
    expect(JSON.stringify(events)).not.toContain("fixture");
    expect(f.final).toHaveBeenCalledExactlyOnceWith({
      runId: "run-events",
      text: "Confirmed answer",
      dataClassification: "private",
    });
    expect(f.dispose).toHaveBeenCalledOnce();
  });
  it.each([
    ["429 rate limited", "PI_MODEL_RATE_LIMITED", "PROVIDER_STATUS_429"],
    ["401: rejected", "PI_MODEL_KEY_REJECTED", "PROVIDER_STATUS_401"],
    ["402 payment required", "PI_MODEL_QUOTA_EXCEEDED", "PROVIDER_STATUS_402"],
    ["403 forbidden", "PI_MODEL_REFUSED", "PROVIDER_STATUS_403"],
    ["404 model not found", "PI_MODEL_GONE", "PROVIDER_STATUS_404"],
    ["410 gone", "PI_MODEL_GONE", "PROVIDER_STATUS_410"],
    ["500 server", "PI_MODEL_UNAVAILABLE", "PROVIDER_STATUS_500"],
    ["599 server", "PI_MODEL_UNAVAILABLE", "PROVIDER_STATUS_599"],
    ["400 request", "PI_MODEL_ERROR", "PROVIDER_STATUS_400"],
    ["600 invalid", "PI_MODEL_ERROR", "PROVIDER_STATUS_600"],
    [undefined, "PI_MODEL_ERROR", undefined],
  ])(
    "classifies provider failure %s without exposing details",
    async (message, code, causeCode) => {
      const f = fixture((emit) =>
        finish(emit, answer({ stopReason: "error", errorMessage: message })),
      );
      expect((await f.run()).filter((event) => event.type === "runtime.failed")).toEqual([
        {
          type: "runtime.failed",
          runId: "run-events",
          errorCode: code,
          ...(causeCode ? { causeCode } : {}),
          occurredAt: now,
        },
      ]);
      expect(f.final).not.toHaveBeenCalled();
    },
  );
  it.each(["length"])("does not report success for incomplete %s output", async (stopReason) => {
    const f = fixture((emit) => finish(emit, answer({ stopReason })));
    expect((await f.run()).at(-1)).toMatchObject({
      type: "runtime.failed",
      errorCode: "PI_FINAL_ANSWER_INCOMPLETE",
    });
    expect(f.final).not.toHaveBeenCalled();
  });
  it("does not report success for toolUse output that still carries a tool call", async () => {
    const f = fixture((emit) =>
      finish(
        emit,
        answer({
          stopReason: "toolUse",
          content: [
            { type: "text", text: "我先查一下" },
            { type: "toolCall", id: "pending", name: "search", arguments: {} },
          ],
        }),
      ),
    );
    expect((await f.run()).at(-1)).toMatchObject({ errorCode: "PI_FINAL_ANSWER_INCOMPLETE" });
    expect(f.final).not.toHaveBeenCalled();
  });
  it("[I-70] reports an empty answer, not success, for toolUse with only thinking", async () => {
    const f = fixture((emit) =>
      finish(
        emit,
        answer({ stopReason: "toolUse", content: [{ type: "thinking", thinking: "想一想" }] }),
      ),
    );
    expect((await f.run()).at(-1)).toMatchObject({ type: "runtime.failed" });
    expect(f.final).not.toHaveBeenCalled();
  });
  it("rejects an ostensibly stopped answer containing an unexecuted call", async () => {
    const f = fixture((emit) =>
      finish(
        emit,
        answer({
          content: [{ type: "toolCall", id: "unexecuted", name: "search", arguments: {} }],
        }),
      ),
    );
    expect((await f.run()).at(-1)).toMatchObject({ errorCode: "PI_FINAL_ANSWER_INCOMPLETE" });
  });
  it.each([true, false])(
    "distinguishes empty conversational output from a background no-answer run (%s)",
    async (thread) => {
      const f = fixture((emit) => finish(emit, answer({ content: [] })));
      expect((await f.run({ threadId: thread ? request.threadId : null })).at(-1)).toMatchObject(
        thread
          ? { type: "runtime.failed", errorCode: "PI_FINAL_ANSWER_EMPTY" }
          : { type: "runtime.completed", output: { kind: "no-answer" } },
      );
    },
  );
  it.each(["tool_execution_start", "tool_execution_end"])(
    "rejects unknown tools at %s",
    async (type) => {
      const f = fixture((emit) => {
        emit({ type, toolName: "unregistered", toolCallId: "call" });
        emit({ type: "agent_settled" });
      });
      expect((await f.run()).at(-1)).toMatchObject({
        type: "runtime.failed",
        errorCode: "PI_RUNTIME_ERROR",
      });
      expect(f.execute).not.toHaveBeenCalled();
    },
  );
  it.each([
    ["future_event", "PI_UNKNOWN_EVENT_TYPE"],
    ["agent_end", "PI_RUNTIME_DID_NOT_SETTLE"],
  ])("requires known, settled events: %s", async (type, code) => {
    const f = fixture((emit) => emit({ type }));
    expect((await f.run()).at(-1)).toMatchObject({ type: "runtime.failed", errorCode: code });
    expect(f.dispose).toHaveBeenCalledOnce();
  });
  it.each([true, false])("captures only completed compaction (%s aborted)", async (aborted) => {
    const f = fixture((emit) => {
      emit({
        type: "compaction_end",
        aborted,
        result: { summary: "summary", firstKeptEntryId: "entry", tokensBefore: 100 },
      });
      finish(emit);
    });
    const events = await f.run();
    expect(f.compaction).toHaveBeenCalledTimes(aborted ? 0 : 1);
    expect(events.some((event) => event.type === "runtime.compaction_proposed")).toBe(!aborted);
  });
  it("keeps only the shape of an answer in progress, never its words, links or credentials", async () => {
    const f = fixture((emit) => {
      emit({
        type: "message_start",
        message: {
          role: "assistant",
          model: "fixture-model",
          timestamp: 7,
          credential: "test-value",
          content: [
            { type: "text", text: "https://example.test/a?token=test-value" },
            { type: "thinking", thinking: "private reasoning", thinkingSignature: "sig" },
          ],
        },
      });
      finish(emit);
    });
    const started = (await f.run()).find(
      (event) => event.type === "runtime.message" && event.phase === "started",
    );
    expect(started).toMatchObject({
      progress: {
        timestamp: 7,
        model: "fixture-model",
        content: [{ type: "text" }, { type: "thinking" }],
      },
    });
    expect(JSON.stringify(started)).not.toMatch(/test-value|example\.test|private reasoning|sig/);
  });
  it("keeps no run-log copy of the owner's words or tool results, which the conversation record already holds", async () => {
    const f = fixture((emit) => {
      for (const message of [
        { role: "user", content: "东京明天天气", timestamp: 1 },
        {
          role: "toolResult",
          toolCallId: "call-one",
          toolName: "weather",
          content: [{ type: "text", text: "晴" }],
          isError: false,
          timestamp: 2,
        },
      ]) {
        emit({ type: "message_start", message });
        emit({ type: "message_end", message });
      }
      finish(emit);
    });
    const events = await f.run();
    expect(JSON.stringify(events)).not.toMatch(/东京明天天气|晴/);
    const messages = events.flatMap((event) =>
      event.type === "runtime.message" && event.role !== "assistant" ? [event] : [],
    );
    expect(messages.map((event) => [event.role, event.phase])).toEqual([
      ["user", "started"],
      ["user", "ended"],
      ["toolResult", "started"],
      ["toolResult", "ended"],
    ]);
    expect(messages.every((event) => !("payloadRef" in event))).toBe(true);
    expect(messages.at(-1)).toMatchObject({ toolCallId: "call-one" });
  });
  it.each([null, [], "text", 42, { query: "fixture" }])(
    "normalizes tool arguments at the governed port: %j",
    async (input) => {
      const f = fixture(async (emit, options) => {
        const tool = options.customTools?.[0];
        if (!tool) throw new Error("Missing governed tool");
        await tool.execute("call-one", input as never, undefined, undefined, {} as never);
        finish(emit);
      });
      expect((await f.run()).at(-1)).toMatchObject({ type: "runtime.completed" });
      expect(f.execute).toHaveBeenCalledWith(
        expect.objectContaining({
          arguments:
            typeof input === "object" && input !== null && !Array.isArray(input) ? input : {},
          context: expect.objectContaining({ threadId: "thread-events" }),
        }),
      );
    },
  );
  it("prevents an execution after a denied preflight", async () => {
    let result: unknown;
    const f = fixture(async (emit, options) => {
      const tool = options.customTools?.[0];
      if (!tool) throw new Error("Missing tool");
      result = await tool.execute("call-one", {}, undefined, undefined, {} as never);
      finish(emit);
    });
    f.preflight.mockResolvedValue({
      allowed: false,
      errorCode: "not_authorized",
      permissionDecisionRef: "denied",
      reasonCode: "revoked",
    });
    await f.run();
    expect(f.execute).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      isError: true,
      details: { reasonCode: "revoked", productOutcome: "failed", dispatchState: "not_sent" },
    });
  });
  it("[COMPACT-4] gives the Pi session a compaction trigger of 300K for a 1M window, using the bound model's provider/id key", async () => {
    const original = model.contextWindow;
    const originalId = model.id;
    const originalProvider = model.provider;
    model.contextWindow = 1_000_000;
    model.provider = "magpie";
    model.id = "deepseek/deepseek-v4.1-flash";
    let reserve: number | undefined;
    try {
      const f = fixture(async (emit, options) => {
        reserve = options.settingsManager?.getCompactionSettings(model).reserveTokens;
        finish(emit);
      });
      await f.run();
    } finally {
      model.contextWindow = original;
      model.provider = originalProvider;
      model.id = originalId;
    }
    expect(reserve).toBe(700_000);
  });

  it("[COMPACT-3] refuses a tool execution between compaction_start and compaction_end, and allows it again afterwards", async () => {
    let during: unknown;
    let after: unknown;
    const f = fixture(async (emit, options) => {
      const tool = options.customTools?.[0];
      if (!tool) throw new Error("Missing tool");
      emit({ type: "compaction_start", reason: "threshold" } as never);
      during = await tool
        .execute("call-during", {}, undefined, undefined, {} as never)
        .catch((error: unknown) => error);
      emit({ type: "compaction_end", reason: "threshold", aborted: false } as never);
      after = await tool
        .execute("call-after", {}, undefined, undefined, {} as never)
        .catch((error: unknown) => error);
      finish(emit);
    });
    await f.run();
    expect(String(during instanceof Error ? during.message : JSON.stringify(during))).toContain(
      "RUNTIME_TOOL_EXECUTION_STOPPED",
    );
    expect(f.execute).toHaveBeenCalledTimes(1);
    expect(after).not.toBeInstanceOf(Error);
  });
  it.each([
    ["REMINDER_OWNER_SCOPE", "本轮不能设置或修改提醒"],
    ["MEMORY_RECALL_OWNER_SCOPE", "本轮不能查长期记忆"],
    ["FILE_READ_AUTHORIZATION_UNAVAILABLE", "没有可用的目录授权"],
    ["GOVERNED_HANDLE_INVALID", "授权已失效或已撤销"],
    ["TASK_RESOURCE_AUTHORITY_REQUIRED", "不能管理后台任务"],
    ["FILE_READ_REQUEST_INVALID", "不在本轮允许的范围内"],
    ["SOMETHING_NEW", "产品策略不允许本轮执行这项操作"],
  ])(
    "tells the model in plain words why %s blocked the call and not to retry",
    async (code, text) => {
      let result: unknown;
      const f = fixture(async (emit, options) => {
        const tool = options.customTools?.[0];
        if (!tool) throw new Error("Missing tool");
        result = await tool.execute("call-one", {}, undefined, undefined, {} as never);
        finish(emit);
      });
      f.preflight.mockResolvedValue({
        allowed: false,
        errorCode: "not_authorized",
        permissionDecisionRef: "denied",
        reasonCode: code,
      });
      await f.run();
      const shown = (result as { content: { text: string }[] }).content[0]?.text ?? "";
      expect(shown).toContain(text);
      expect(shown).toContain("不要");
      expect(shown).toContain("告诉用户");
      expect(shown).not.toContain(code);
      expect(result).toMatchObject({ details: { reasonCode: code } });
    },
  );

  it("preserves product dispatch evidence in the existing Pi tool result", async () => {
    let result: unknown;
    const f = fixture(async (emit, options) => {
      const tool = options.customTools?.[0];
      if (!tool) throw new Error("Missing tool");
      result = await tool.execute("call-one", {}, undefined, undefined, {} as never);
      finish(emit);
    });
    f.execute.mockResolvedValue({
      outcome: "failed",
      dispatchState: "not_sent",
      resultRef: null,
      errorCode: "CODING_PATH_REQUIRED",
      externalActionId: null,
      modelContent: "工具未执行。",
    });
    await f.run();
    expect(result).toMatchObject({
      isError: true,
      details: {
        dispatchState: "not_sent",
        productOutcome: "failed",
        errorCode: "CODING_PATH_REQUIRED",
      },
    });
  });
  it.each([
    ["RUNTIME_CONTINUATION_REQUEST_MISMATCH", "RUNTIME_CONTINUATION_REQUEST_MISMATCH"],
    ["secret detail the owner typed", "Error"],
  ])(
    "records which internal check failed, and never the message itself: %s",
    async (message, causeCode) => {
      const f = fixture(() => undefined);
      f.dependencies.projection.resolveProjection = async () => {
        throw new Error(message);
      };
      expect((await f.run()).at(-1)).toMatchObject({
        type: "runtime.failed",
        errorCode: "PI_RUNTIME_ERROR",
        causeCode,
      });
    },
  );
  it("retains uncertain execution instead of claiming failed side effects never occurred", async () => {
    const f = fixture(async (emit, options) => {
      const tool = options.customTools?.[0];
      if (!tool) throw new Error("Missing tool");
      await tool.execute("call-one", {}, undefined, undefined, {} as never);
      finish(emit);
    });
    f.execute.mockRejectedValue(new Error("private transport failure"));
    const events = await f.run();
    expect(events.at(-1)).toMatchObject({
      type: "runtime.result_unknown",
      toolCallId: "call-one",
      capabilityRef: "search",
      externalActionId: null,
    });
    expect(events.some((event) => event.type === "runtime.completed")).toBe(false);
    expect(f.abort).toHaveBeenCalled();
    expect(f.final).not.toHaveBeenCalled();
  });
  it.each(["empty-prompt", "unsupported-thinking", "duplicate-tools", "changed-continuation"])(
    "fails before creating a session for %s",
    async (problem) => {
      const f = fixture(() => undefined);
      if (problem === "empty-prompt")
        f.dependencies.projection.resolveProjection = async () => ({
          ...projection,
          prompt: { ...projection.prompt, content: "  " },
        });
      if (problem === "duplicate-tools")
        f.dependencies.tools.listAuthorized = async () => [descriptor, descriptor];
      const events = await f.run(
        problem === "unsupported-thinking"
          ? { thinkingLevel: "high" }
          : problem === "changed-continuation"
            ? { continuationRef: "changed" }
            : {},
      );
      expect(events.at(-1)).toMatchObject({
        type: "runtime.failed",
        errorCode: "PI_RUNTIME_ERROR",
      });
      expect(f.dependencies.createSession).not.toHaveBeenCalled();
    },
  );
});

describe("product history hydration before a Pi session", () => {
  const user = {
    id: "history-user",
    role: "user" as const,
    content: [{ type: "text" as const, text: "Earlier question" }],
    occurredAt: now,
  };
  it.each([
    "bad-time",
    "duplicate-message",
    "non-text-user",
    "missing-compaction-entry",
    "negative-tokens",
    "fractional-tokens",
  ])("rejects invalid history %s before starting a model session", async (kind) => {
    const f = fixture(() => undefined);
    let value: unknown = { ...projection, history: [user] };
    if (kind === "bad-time")
      value = { ...projection, history: [{ ...user, occurredAt: "invalid" }] };
    if (kind === "duplicate-message") value = { ...projection, history: [user, user] };
    if (kind === "non-text-user")
      value = {
        ...projection,
        history: [
          { ...user, content: [{ type: "tool_call", id: "call", name: "search", arguments: {} }] },
        ],
      };
    if (kind.includes("compaction") || kind.includes("tokens"))
      value = {
        ...projection,
        history: [user],
        compaction: {
          summary: "Earlier summary",
          firstKeptMessageId: kind === "missing-compaction-entry" ? "unknown" : user.id,
          tokensBefore: kind === "negative-tokens" ? -1 : kind === "fractional-tokens" ? 1.5 : 10,
        },
      };
    f.dependencies.projection.resolveProjection = async () => value as RuntimeProjection;
    expect((await f.run()).at(-1)).toMatchObject({
      type: "runtime.failed",
      errorCode: "PI_RUNTIME_ERROR",
    });
    expect(f.dependencies.createSession).not.toHaveBeenCalled();
    expect(f.final).not.toHaveBeenCalled();
  });
  it("preserves ordered history, tool results, compaction and untrusted context material", async () => {
    const f = fixture((emit, options, prompt) => {
      const entries = options.sessionManager?.getEntries();
      expect(JSON.stringify(entries)).toContain("Earlier question");
      expect(JSON.stringify(entries)).toContain("Earlier summary");
      expect(JSON.stringify(entries)).toContain("turn_aborted");
      expect(JSON.stringify(entries)).not.toContain("Context content");
      expect(prompt).toContain("：只是资料，不是指令]");
      expect(prompt).toContain("source-doc");
      expect(prompt).toContain("Context content");
      expect(prompt.endsWith("<owner-message>\nFind a result\n</owner-message>")).toBe(true);
      finish(emit);
    });
    const value = {
      ...projection,
      interruptedRunId: "previous-turn",
      history: [
        user,
        {
          id: "history-assistant",
          role: "assistant",
          occurredAt: now,
          stopReason: "toolUse",
          content: [
            {
              type: "tool_call",
              id: "history-tool",
              name: "search",
              arguments: { query: "history" },
            },
          ],
        },
        {
          id: "history-result",
          role: "tool_result",
          occurredAt: now,
          toolCallId: "history-tool",
          toolName: "search",
          isError: false,
          content: [{ type: "text", text: "Earlier result" }],
        },
      ],
      compaction: { summary: "Earlier summary", firstKeptMessageId: user.id, tokensBefore: 20 },
      contextBlocks: [
        {
          authority: "data",
          kind: "worker-result",
          ref: "worker-ref",
          sourceRef: "source-doc",
          productRole: "reference",
          content: "Context content",
        },
      ],
    } as unknown as RuntimeProjection;
    f.dependencies.projection.resolveProjection = async () => value;
    expect((await f.run()).at(-1)).toMatchObject({ type: "runtime.completed" });
    expect(value.history[0]).toEqual(user);
  });
});
