import type {
  RuntimeEvent,
  RuntimeProjection,
  RuntimeProjectionPort,
  RuntimeRequest,
  RuntimeSteerNote,
  RuntimeToolDescriptor,
  RuntimeToolPort,
} from "@himawari-agent/application/runtime-port";
import {
  CALL_HUNG_UP,
  fixedTimeZone,
  NOTHING_SAID,
  PASSED_OVER,
} from "@himawari-agent/application/runtime-port";
import { CHAT_CALL_RULES, END_CALL_NOT_IN_CALL } from "@himawari-agent/prompt-catalog";
import { expect, it } from "vitest";
import { PiAgentRuntimeAdapter } from "../src/index.js";
import { createScriptedModelFixture, type ScriptedReply } from "./faux-model-fixture.js";
import { allowAdmission, fixtureExecutionLease } from "./helpers/admission.js";
import { testModelEgress } from "./helpers/model-egress.js";

const NOW = "2026-12-30T00:00:00.000Z";
const RULES = CHAT_CALL_RULES.text;

const inCall = (id: string, words: string) =>
  `<owner-message id="${id}" source="voice-call">\n${words}\n</owner-message>`;

class Conversation implements RuntimeProjectionPort {
  readonly answers: string[] = [];
  history: readonly unknown[] = [];
  words = "";

  async resolveProjection(): Promise<RuntimeProjection> {
    return {
      systemInstruction: "你是 Himawari。",
      history: [],
      prompt: { id: "prompt", content: this.words, occurredAt: NOW },
      contextBlocks: [],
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
        allowed: false,
        permissionDecisionRef: "end-call",
        reasonCode: "END_CALL_NOT_IN_CALL",
      };
    return { allowed: true, permissionDecisionRef: "allowed", reasonCode: "grant_allows" };
  }

  async execute() {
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

async function conversation(replies: readonly ScriptedReply[]) {
  const model = await createScriptedModelFixture(replies);
  const projection = new Conversation();
  const tools = new Tools();
  const hungUp: string[] = [];
  const shown = new Map<unknown, string>();
  let rounds = 0;
  const adapter = new PiAgentRuntimeAdapter({
    timeZone: fixedTimeZone("Asia/Tokyo"),
    egress: testModelEgress(),
    projection,
    tools,
    calls: {
      spokenInCall: async () => tools.live,
      hangUp: (runId) => hungUp.push(runId),
      tryingAgain: () => undefined,
    },
    models: model.models,
    cwd: process.cwd(),
    now: () => NOW,
    admission: async (scope) => allowAdmission(scope),
    logicalSlot: (request, ordinal) => `${request.runId}:${ordinal}`,
    onAssistantText: (_request, { timestamp, text }) => shown.set(timestamp, text),
  });
  const says = async (words: string) => {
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
    } as unknown as RuntimeRequest))
      events.push(event);
    expect(events.at(-1), JSON.stringify(events.at(-1))).toMatchObject({
      type: "runtime.completed",
    });
    return projection.answers.at(-1);
  };
  const sent = () => (model.observed as { transcript: unknown[] }[]).map((one) => one.transcript);
  return { says, sent, hungUp, tools, shown: () => [...shown.values()].filter(Boolean) };
}

const rulesIn = (transcript: readonly unknown[] | undefined) =>
  JSON.stringify(transcript).split(JSON.stringify(RULES).slice(1, -1)).length - 1;
const call = (name: string) => ({ name, id: name, arguments: {} });

it("[ADR-0428-D13] 通话的规矩只在第一句前面加一次，之后每句只往后加", async () => {
  const c = await conversation([{ text: "晴。" }, { text: "十点。" }, { text: "在三楼。" }]);
  await c.says("今天天气怎么样");
  await c.says(inCall("m1", "明天几点开会"));
  await c.says(inCall("m2", "在哪开"));

  const [typed, first, second] = c.sent();
  expect([typed, first, second].map(rulesIn)).toEqual([0, 1, 1]);
  expect(second?.slice(0, first?.length)).toEqual(first);
  const said = JSON.stringify(first?.at(-1));
  expect(said.indexOf(JSON.stringify(RULES).slice(1, -1))).toBeLessThan(said.indexOf("m1"));
});

it("[ADR-0428-D13] 反向：打的字里提到通话，不加通话的规矩", async () => {
  const c = await conversation([{ text: "好。" }]);
  await c.says('讲讲 source="voice-call" 是什么意思');
  expect(rulesIn(c.sent()[0])).toBe(0);
});

it("[ADR-0428-D12][ADR-0428-D13] 正在办事时在通话里插的一句，也带上规矩，只带一次", async () => {
  const joins = (ref: string, words: string) => () =>
    void c.tools.listener?.({ ref, modelContent: inCall(ref, words) });
  const c = await conversation([
    { tools: [call("weather_read")], before: () => joins("n1", "只要周六的")() },
    { tools: [{ ...call("weather_read"), id: "again" }], before: () => joins("n2", "快一点")() },
    { text: "周六晴。" },
  ]);
  await c.says("这周末天气怎么样");

  expect(c.sent().map(rulesIn)).toEqual([0, 1, 1]);
});

it("[ADR-0428-D7] 选挂断：电话挂掉，一个字不说，和它写在一起的字也不显示", async () => {
  const c = await conversation([{ text: "好的，拜拜。", tools: [call("end_call")] }]);
  expect(await c.says(inCall("m1", "好吧你退下"))).toBe(CALL_HUNG_UP);

  expect(c.hungUp).toEqual(["run-1"]);
  expect(c.shown()).toEqual([]);
  expect(c.sent()).toHaveLength(1);
});

it("[ADR-0428-D7] 反向：不在通话里却选挂断，什么都没挂，接着把回答写出来", async () => {
  const c = await conversation([{ tools: [call("end_call")] }, { text: "好，有事再叫我。" }]);
  c.tools.live = false;
  expect(await c.says("退下吧")).toBe("好，有事再叫我。");

  expect(c.hungUp).toEqual([]);
  expect(JSON.stringify(c.sent()[1])).toContain(END_CALL_NOT_IN_CALL.text);
});

it("[ADR-0428-D8] 没办过事就选安静，记成“没接这句”；办过事的只记成“没说话”", async () => {
  const c = await conversation([
    { tools: [call("reply_skip")] },
    { tools: [call("weather_read")] },
    { tools: [call("reply_skip")] },
  ]);
  expect(await c.says(inCall("m1", "妈妈我要吃饭"))).toBe(PASSED_OVER);
  expect(await c.says(inCall("m2", "看看天气，不用告诉我"))).toBe(NOTHING_SAID);
});
