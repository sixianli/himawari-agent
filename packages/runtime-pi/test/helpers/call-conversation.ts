import type {
  RuntimeEvent,
  RuntimeProjection,
  RuntimeProjectionPort,
  RuntimeRequest,
  RuntimeSteerNote,
  RuntimeToolDescriptor,
  RuntimeToolPort,
} from "@himawari-agent/application/runtime-port";
import { fixedTimeZone } from "@himawari-agent/application/runtime-port";
import { expect } from "vitest";
import {
  type AheadOutcome,
  CALL_LIMITS,
  type CallLimits,
  PiAgentRuntimeAdapter,
} from "../../src/index.js";
import { createScriptedModelFixture, type ScriptedReply } from "../faux-model-fixture.js";
import { allowAdmission, fixtureExecutionLease } from "./admission.js";
import { testModelEgress } from "./model-egress.js";

const NOW = "2026-12-30T00:00:00.000Z";
export const FAST = "pi-local-test-fast";

export const inCall = (id: string, words: string, heard = "") =>
  `<owner-message id="${id}" source="voice-call"${heard}>\n${words}\n</owner-message>`;

class Conversation implements RuntimeProjectionPort {
  readonly answers: string[] = [];
  history: readonly unknown[] = [];
  words = "";
  occurredAt = NOW;
  contextBlocks: RuntimeProjection["contextBlocks"] = [];
  recallOnItsWay: RuntimeProjection["recallOnItsWay"];
  readonly asked: { readonly askedAhead?: true }[] = [];

  async resolveProjection(input: { readonly askedAhead?: true }): Promise<RuntimeProjection> {
    this.asked.push(input);
    return {
      systemInstruction: "你是 Himawari。",
      history: [],
      prompt: { id: "prompt", content: this.words, occurredAt: this.occurredAt },
      contextBlocks: this.contextBlocks,
      ...(this.recallOnItsWay ? { recallOnItsWay: this.recallOnItsWay } : {}),
      ...(this.history.length > 0
        ? {
            nativeHistory: {
              messages: this.history,
              coveredRunIds: [],
              reference: { runId: "before", segmentId: "segment", length: this.history.length },
            } as unknown as NonNullable<RuntimeProjection["nativeHistory"]>,
          }
        : {}),
    };
  }

  async captureHistory(input: { runId: RuntimeRequest["runId"]; messages: readonly unknown[] }) {
    this.history = structuredClone([...input.messages]);
    return {
      runId: input.runId,
      segmentId: "segment",
      length: input.messages.length,
      dataClassification: "private" as const,
    };
  }

  async capture() {
    return "captured";
  }

  async captureFinalAnswer(input: { readonly text: string }) {
    this.answers.push(input.text);
    return "final-answer";
  }

  async proposeCompaction() {
    return "compaction";
  }
}

class Tools implements RuntimeToolPort {
  live = true;
  readonly ran: string[] = [];
  listener: ((note: RuntimeSteerNote) => boolean) | undefined;

  async listAuthorized(): Promise<readonly RuntimeToolDescriptor[]> {
    return [
      { definition: "reply-skip", name: "reply_skip", capabilityRef: "context.reply_skip" },
      { definition: "end-call", name: "end_call", capabilityRef: "context.end_call" },
      {
        capabilityRef: "weather.read",
        name: "weather_read",
        description: "看天气",
        parameters: { type: "object", properties: {} },
      },
    ];
  }

  async preflight(invocation: Parameters<RuntimeToolPort["preflight"]>[0]) {
    if (invocation.capabilityRef === "context.end_call" && !this.live)
      return {
        allowed: false as const,
        errorCode: "END_CALL_NOT_IN_CALL" as const,
        permissionDecisionRef: "end-call",
        reasonCode: "END_CALL_NOT_IN_CALL",
      };
    return { allowed: true as const, permissionDecisionRef: "allowed", reasonCode: "grant_allows" };
  }

  async execute({ capabilityRef }: Parameters<RuntimeToolPort["execute"]>[0]) {
    this.ran.push(capabilityRef);
    return {
      outcome: "succeeded" as const,
      resultRef: null,
      errorCode: null,
      externalActionId: null,
      modelContent: "晴，20 度",
    };
  }

  subscribeSteer(_runId: string, listener: (note: RuntimeSteerNote) => boolean) {
    this.listener = listener;
    return () => {
      this.listener = undefined;
    };
  }
}

export async function conversation(
  replies: readonly ScriptedReply[],
  options: {
    readonly limits?: Partial<CallLimits>;
    readonly fastFirst?: boolean;
    readonly onlyChosen?: boolean;
    readonly tokensPerSecond?: number;
    readonly sentAway?: (runId: string) => Promise<boolean>;
  } = {},
) {
  const model = await createScriptedModelFixture(replies, options.tokensPerSecond);
  const projection = new Conversation();
  const tools = new Tools();
  const hungUp: string[] = [];
  const triedAgain: string[] = [];
  const resolved: string[] = [];
  const otherRoutes: string[] = [];
  const askedAgain: string[] = [];
  const ahead: AheadOutcome[] = [];
  const shown = new Map<unknown, string>();
  const over: string[] = [];
  let rounds = 0;
  const adapter = new PiAgentRuntimeAdapter({
    timeZone: fixedTimeZone("Asia/Tokyo"),
    egress: testModelEgress(),
    projection,
    tools,
    calls: {
      spokenInCall: async () => tools.live,
      hangUp: (runId) => hungUp.push(runId),
      ...(options.sentAway ? { sentAway: options.sentAway } : {}),
      tryingAgain: (runId) => triedAgain.push(runId),
    },
    asksAhead: {
      admission: () => ({
        executionLease: fixtureExecutionLease(),
        admission: async (scope) => allowAdmission(scope),
      }),
      onSettled: (_runId, outcome) => ahead.push(outcome),
    },
    answersInTime: {
      applies: async () => true,
      otherRoute: () => (options.onlyChosen ? undefined : FAST),
      onOtherRouteAsked: (_request, ref) => otherRoutes.push(ref),
      inCalls: {
        firstRoute: () => (options.fastFirst ? FAST : undefined),
        onAskedAgain: (_request, ref) => askedAgain.push(ref),
        limits: { ...CALL_LIMITS, ...options.limits },
      },
    },
    models: {
      resolve: async (ref) => {
        resolved.push(ref);
        const binding = await model.models.resolve(model.descriptor.ref);
        return ref === FAST && binding.descriptor
          ? { ...binding, descriptor: { ...binding.descriptor, ref: FAST } }
          : binding;
      },
    },
    cwd: process.cwd(),
    now: () => NOW,
    admission: async (scope) => allowAdmission(scope),
    logicalSlot: (request, ordinal) => `${request.runId}:${ordinal}`,
    onAssistantText: (_request, { timestamp, text }) => shown.set(timestamp, text),
    onAssistantTextOver: (_request, { timestamp }) => {
      const words = shown.get(timestamp);
      if (words && over.at(-1) !== words) over.push(words);
    },
  });
  const runs = async (words: string, more: Partial<RuntimeRequest> = {}) => {
    rounds += 1;
    projection.words = words;
    const events: RuntimeEvent[] = [];
    for await (const event of adapter.run({
      ownerId: "owner",
      agentId: "agent",
      executionLease: fixtureExecutionLease(),
      runId: `run-${rounds}`,
      sessionId: "session",
      threadId: "thread",
      modelRef: model.descriptor.ref,
      systemInstructionRef: "system",
      contextEnvelopeRef: "context",
      workerResultRefs: [],
      budget: { maxTurns: 10 },
      correlationId: "correlation",
      dataClassification: "private",
      ...more,
    } as unknown as RuntimeRequest))
      events.push(event);
    return events.findLast(({ type }) =>
      ["runtime.completed", "runtime.failed", "runtime.cancelled"].includes(type),
    );
  };
  const says = async (words: string) => {
    const last = await runs(words);
    expect(last, JSON.stringify(last)).toMatchObject({ type: "runtime.completed" });
    return projection.answers.at(-1);
  };
  const askAhead = (messageId: string, words: string) =>
    adapter.askAhead({
      threadId: "thread",
      runId: `run-${rounds + 1}`,
      messageId,
      words: inCall(messageId, words),
      occurredAt: projection.occurredAt,
    });
  const sent = () => (model.observed as { transcript: unknown[] }[]).map((one) => one.transcript);
  return {
    says,
    runs,
    askAhead,
    dropAhead: () => adapter.dropAhead(),
    ahead,
    sent,
    hungUp,
    triedAgain,
    resolved,
    otherRoutes,
    askedAgain,
    tools,
    projection,
    shown: () => [...shown.values()].filter(Boolean),
    over: () => [...over],
  };
}
