import type {
  RuntimeEvent,
  RuntimeProjection,
  RuntimeProjectionPort,
  RuntimeRequest,
  RuntimeToolDescriptor,
  RuntimeToolExecutionResult,
  RuntimeToolPort,
} from "@himawari-agent/application/runtime-port";
import { fixedTimeZone } from "@himawari-agent/application/runtime-port";
import { expect, it } from "vitest";
import { PiAgentRuntimeAdapter } from "../src/index.js";
import { createScriptedModelFixture, type ScriptedReply } from "./faux-model-fixture.js";
import { allowAdmission, fixtureExecutionLease } from "./helpers/admission.js";
import { testModelEgress } from "./helpers/model-egress.js";

const NOW = "2026-12-30T03:00:00.000Z";
const REMEMBERED = "用户去京都一定要坐靠窗的位子";

type Block = RuntimeProjection["contextBlocks"][number];
type Message = { readonly role: string; readonly content?: unknown };

const remembered: Block = {
  authority: "non-authoritative",
  kind: "memory",
  ref: "memory:window-seat",
  content: REMEMBERED,
  dataClassification: "private",
};

function later<T>() {
  let arrive: (value: T) => void = () => undefined;
  let fail: (error: Error) => void = () => undefined;
  const coming = new Promise<T>((resolve, reject) => {
    arrive = resolve;
    fail = reject;
  });
  coming.catch(() => undefined);
  return { coming, arrive, fail };
}

async function asking(replies: readonly ScriptedReply[]) {
  const model = await createScriptedModelFixture(replies, 100_000);
  const recall = later<readonly Block[]>();
  const shown: string[] = [];
  const ran: string[] = [];
  const histories: (readonly Message[])[] = [];
  let askedAgain = 0;
  let steer: ((note: { ref: string; modelContent: string; cutsIn: true }) => boolean) | undefined;
  const tools: RuntimeToolPort = {
    listAuthorized: async (): Promise<readonly RuntimeToolDescriptor[]> => [
      {
        capabilityRef: "file.write",
        name: "save_page",
        description: "保存网页",
        parameters: { type: "object", properties: { path: { type: "string" } } },
      },
    ],
    preflight: async () => ({
      allowed: true,
      permissionDecisionRef: "allowed",
      reasonCode: "grant_allows",
    }),
    execute: async (invocation): Promise<RuntimeToolExecutionResult> => {
      ran.push(String(invocation.arguments["path"]));
      return {
        outcome: "succeeded",
        resultRef: null,
        errorCode: null,
        externalActionId: null,
        modelContent: "写好了",
      };
    },
    subscribeSteer: (_runId, listener) => {
      steer = listener as typeof steer;
      return () => undefined;
    },
  };
  const projection: RuntimeProjectionPort = {
    resolveProjection: async () => ({
      systemInstruction: "你是 Himawari。",
      history: [],
      prompt: { id: "prompt", content: "订去京都的票", occurredAt: NOW },
      contextBlocks: [],
      recallOnItsWay: recall.coming,
    }),
    captureHistory: async ({ runId, messages }) => {
      histories.push(structuredClone(messages) as Message[]);
      return {
        runId,
        segmentId: `segment-${histories.length}`,
        length: messages.length,
        dataClassification: "private" as const,
      };
    },
    historyMessageRef: async ({ segmentId }) => `entry:${segmentId}`,
    captureFinalAnswer: async () => "final-answer",
    proposeCompaction: async () => "compaction",
  };
  const adapter = new PiAgentRuntimeAdapter({
    timeZone: fixedTimeZone("Asia/Tokyo"),
    egress: testModelEgress(),
    projection,
    tools,
    models: model.models,
    cwd: process.cwd(),
    now: () => NOW,
    admission: async (scope) => allowAdmission(scope),
    logicalSlot: (_request, ordinal) => `asks-while-recalling:${ordinal}`,
    onAssistantText: (_request, { text }) => {
      shown.push(text);
    },
    onAskedAgainWithRecall: () => {
      askedAgain += 1;
    },
  });
  const run = async () => {
    const events: RuntimeEvent[] = [];
    for await (const event of adapter.run({
      ownerId: "owner",
      agentId: "agent",
      executionLease: fixtureExecutionLease(),
      runId: "run",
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
    return events;
  };
  return {
    model,
    recall,
    shown,
    ran,
    histories,
    askedAgain: () => askedAgain,
    say: (modelContent: string) => steer?.({ ref: "owner:1", modelContent, cutsIn: true }),
    run,
  };
}

const messagesOf = (context: unknown) =>
  (context as { readonly messages: readonly Message[] }).messages;
const calling = (path: string) => ({ name: "save_page", id: path, arguments: { path } });
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

it("[ADR-0429] asks the model while recall is still looking, holds the words, and lets them out when nothing was needed", async () => {
  const round = await asking([{ text: "订好了" }]);
  const running = round.run();
  await expect.poll(() => round.model.observed.length).toBe(1);
  await pause(80);
  expect(round.shown).toEqual([]);
  round.recall.arrive([]);
  const events = await running;
  expect(events.at(-1)).toMatchObject({ type: "runtime.completed" });
  expect(round.shown.at(-1)).toBe("订好了");
  expect(round.model.observed).toHaveLength(1);
  expect(round.askedAgain()).toBe(0);
});

it("[ADR-0429] drops the first reply when something was needed and asks again with it at the very end", async () => {
  const round = await asking([
    { text: "随便哪个位子", tools: [calling("wrong.html")] },
    { text: "订了靠窗的" },
  ]);
  const running = round.run();
  await expect.poll(() => round.model.observed.length).toBe(1);
  await pause(80);
  round.recall.arrive([remembered]);
  const events = await running;
  expect(events.at(-1)).toMatchObject({ type: "runtime.completed" });
  expect(round.ran).toEqual([]);
  expect(round.shown.join("")).not.toContain("随便");
  expect(round.shown.at(-1)).toBe("订了靠窗的");
  expect(round.askedAgain()).toBe(1);
  const [first = [], second = []] = round.model.observed.map(messagesOf);
  expect(second.slice(0, first.length)).toEqual(first);
  expect(JSON.stringify(second.at(-1))).toContain(REMEMBERED);
  const kept = JSON.stringify(round.histories.at(-1));
  expect(kept).toContain(REMEMBERED);
  expect(kept).not.toContain("随便");
  expect(kept).not.toContain("wrong.html");
});

it("[ADR-0429] runs no held tool until recall has settled", async () => {
  const round = await asking([{ tools: [calling("page.html")] }, { text: "好了" }]);
  const running = round.run();
  await expect.poll(() => round.model.observed.length).toBe(1);
  await pause(80);
  expect(round.ran).toEqual([]);
  round.recall.arrive([]);
  await running;
  expect(round.ran).toEqual(["page.html"]);
  expect(round.model.observed).toHaveLength(2);
});

it("[ADR-0429] still brings what was found when the owner cuts in before it arrives", async () => {
  const round = await asking([
    { text: "随便哪个位子" },
    { text: "两张随便哪个位子" },
    { text: "两张靠窗的" },
  ]);
  const running = round.run();
  await expect.poll(() => round.model.observed.length).toBe(1);
  await pause(40);
  expect(round.say("要两张")).toBe(true);
  await expect.poll(() => round.model.observed.length).toBe(2);
  await pause(40);
  round.recall.arrive([remembered]);
  await running;
  expect(round.shown.at(-1)).toBe("两张靠窗的");
  const last = JSON.stringify(round.model.observed.at(-1));
  expect(last).toContain(REMEMBERED);
  expect(last).toContain("要两张");
});

it("REVERSE: [ADR-0429] shows nothing and runs nothing when recall itself broke", async () => {
  const round = await asking([{ text: "随便", tools: [calling("wrong.html")] }]);
  const running = round.run();
  await expect.poll(() => round.model.observed.length).toBe(1);
  round.recall.fail(new Error("MEMORY_STORE_BROKEN"));
  const events = await running;
  expect(events).toContainEqual(expect.objectContaining({ type: "runtime.failed" }));
  expect(round.shown).toEqual([]);
  expect(round.ran).toEqual([]);
});
