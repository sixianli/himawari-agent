import type {
  RuntimeEvent,
  RuntimeProjection,
  RuntimeProjectionPort,
  RuntimeRequest,
  RuntimeSteerNote,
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

const NOW = "2026-12-27T03:26:38.000Z";
const LONG = "先想好关卡、障碍和计分。".repeat(400);
const TOKENS_PER_SECOND = 2_000;

class Projection implements RuntimeProjectionPort {
  histories: (readonly { readonly role: string }[])[] = [];

  async resolveProjection(): Promise<RuntimeProjection> {
    return {
      systemInstruction: "你是 Himawari。",
      history: [],
      prompt: { id: "prompt", content: "做一个小游戏", occurredAt: NOW },
      contextBlocks: [],
    };
  }

  async captureHistory(input: { runId: RuntimeRequest["runId"]; messages: readonly unknown[] }) {
    this.histories.push(structuredClone(input.messages) as { role: string }[]);
    return {
      runId: input.runId,
      segmentId: `segment-${this.histories.length}`,
      length: input.messages.length,
      dataClassification: "private" as const,
    };
  }

  async historyMessageRef(head: { readonly segmentId: string }) {
    return `entry:${head.segmentId}`;
  }

  async captureFinalAnswer() {
    return "final-answer";
  }

  async proposeCompaction() {
    return "compaction";
  }
}

class Tools implements RuntimeToolPort {
  readonly written: string[] = [];
  readonly heard: { readonly refs: readonly string[]; readonly at: string }[] = [];
  promptsHeard = 0;
  listener: ((note: RuntimeSteerNote) => boolean) | undefined;
  during: (() => void) | undefined;

  async listAuthorized(): Promise<readonly RuntimeToolDescriptor[]> {
    return [
      {
        capabilityRef: "file.write",
        capabilityHandleRef: null,
        name: "save_page",
        description: "保存网页",
        parameters: {
          type: "object",
          properties: { path: { type: "string" }, content: { type: "string" } },
        },
      },
    ];
  }

  async preflight() {
    return { allowed: true, permissionDecisionRef: "allowed", reasonCode: "grant_allows" };
  }

  async execute(
    invocation: Parameters<RuntimeToolPort["execute"]>[0],
  ): Promise<RuntimeToolExecutionResult> {
    this.written.push(String(invocation.arguments["path"]));
    this.during?.();
    return {
      outcome: "succeeded",
      resultRef: null,
      errorCode: null,
      externalActionId: null,
      modelContent: "写好了",
    };
  }

  subscribeSteer(_runId: string, listener: (note: RuntimeSteerNote) => boolean) {
    this.listener = listener;
    return () => {
      this.listener = undefined;
    };
  }

  wordsHeard(_runId: string, refs: readonly string[], at: string) {
    if (refs.length === 0) this.promptsHeard += 1;
    else this.heard.push({ refs, at });
  }

  say(ref: string, modelContent: string, cutsIn = true) {
    return (
      this.listener?.({ ref, modelContent, ...(cutsIn ? { cutsIn: true as const } : {}) }) ?? false
    );
  }
}

async function working(replies: readonly ScriptedReply[]) {
  const model = await createScriptedModelFixture(replies, TOKENS_PER_SECOND);
  const projection = new Projection();
  const tools = new Tools();
  const shown = new Map<unknown, string>();
  let writing: ((text: string) => void) | undefined;
  const adapter = new PiAgentRuntimeAdapter({
    timeZone: fixedTimeZone("Asia/Tokyo"),
    egress: testModelEgress(),
    projection,
    tools,
    models: model.models,
    cwd: process.cwd(),
    now: () => NOW,
    admission: async (scope) => allowAdmission(scope),
    logicalSlot: (_request, ordinal) => `cut-in:${ordinal}`,
    onAssistantText: (_request, { timestamp, text }) => {
      shown.set(timestamp, text);
      writing?.(text);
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
      capabilityHandleRefs: [],
      budget: { maxTurns: 10 },
      correlationId: "correlation",
      dataClassification: "private",
    } as unknown as RuntimeRequest))
      events.push(event);
    return events;
  };
  return {
    model,
    projection,
    tools,
    shown,
    run,
    whileWriting: (hear: (text: string) => void) => {
      writing = hear;
    },
  };
}

const sent = (context: unknown) =>
  JSON.stringify((context as { messages: readonly unknown[] }).messages);
const soon = (ms: number, work: () => void) => () => void setTimeout(work, ms);

it("[ADR-0418] [I-261228-tr1q] stops thinking at once when the owner changes the job, and takes the thought along", async () => {
  const heardAt: number[] = [];
  const saidAt: number[] = [];
  const round = await working([
    {
      thinking: LONG,
      text: "做好了",
      before: soon(150, () => {
        saidAt.push(performance.now());
        expect(round.tools.say("owner-follow-up:1", "主角改成猫")).toBe(true);
      }),
    },
    { text: "改成猫了", before: () => heardAt.push(performance.now()) },
  ]);
  const events = await round.run();
  expect(events.at(-1)).toMatchObject({ type: "runtime.completed" });
  expect(round.model.observed).toHaveLength(2);
  expect((heardAt[0] ?? Number.NaN) - (saidAt[0] ?? Number.NaN)).toBeLessThan(500);
  const next = sent(round.model.observed[1]);
  expect(next).toContain("主角改成猫");
  expect(next).toContain("先想好关卡");
  expect(next).toContain("写到一半，因为用户又说了话而停下");
  expect(next).not.toContain("做好了");
  expect(round.tools.heard).toEqual([{ refs: ["owner-follow-up:1"], at: NOW }]);
  expect(round.tools.promptsHeard).toBe(1);
});

it("[ADR-0418] keeps the words already shown, and goes on after them", async () => {
  const round = await working([{ text: LONG }, { text: "改成三天的。" }]);
  let said = false;
  round.whileWriting((text) => {
    if (said || text.length < 100) return;
    said = true;
    round.tools.say("owner-follow-up:1", "改成三天两夜");
  });
  const events = await round.run();
  expect(events.at(-1)).toMatchObject({ type: "runtime.completed" });
  const [half = "", rest] = [...round.shown.values()];
  expect(half.length).toBeGreaterThanOrEqual(100);
  expect(half.length).toBeLessThan(LONG.length);
  expect(rest).toBe("改成三天的。");
  expect(sent(round.model.observed[1])).toContain(half);
  expect(
    round.projection.histories
      .at(-1)
      ?.map(({ role }) => role)
      .slice(-3),
  ).toEqual(["assistant", "custom", "assistant"]);
});

it("[ADR-0418] never runs a tool call cut off halfway; its draft goes along instead", async () => {
  const round = await working([
    {
      tools: [{ name: "save_page", id: "half", arguments: { path: "game.html", content: LONG } }],
      before: soon(150, () => round.tools.say("owner-follow-up:1", "背景改成晚上")),
    },
    {
      tools: [{ name: "save_page", id: "whole", arguments: { path: "night.html", content: "x" } }],
    },
    { text: "好了" },
  ]);
  const events = await round.run();
  expect(events.at(-1)).toMatchObject({ type: "runtime.completed" });
  expect(round.tools.written).toEqual(["night.html"]);
  const next = sent(round.model.observed[1]);
  expect(next).toContain("game.html");
  expect(next).toContain("先想好关卡");
  expect(next).toContain("没有执行");
});

it("[ADR-0418] hears three changes said in a row, each once and in order", async () => {
  const round = await working([
    {
      thinking: LONG,
      before: soon(100, () => {
        for (const [at, words] of ["改成猫", "背景改晚上", "再加音效"].entries())
          expect(round.tools.say(`owner-follow-up:${at}`, words)).toBe(true);
        expect(round.tools.say("owner-follow-up:0", "改成猫")).toBe(true);
      }),
    },
    { text: "都改了" },
  ]);
  await round.run();
  expect(round.model.observed).toHaveLength(2);
  const last = sent(round.model.observed.at(-1));
  const places = ["改成猫", "背景改晚上", "再加音效"].map((words) => last.split(words).length - 1);
  expect(places).toEqual([1, 1, 1]);
  expect(last.indexOf("改成猫")).toBeLessThan(last.indexOf("背景改晚上"));
  expect(last.indexOf("背景改晚上")).toBeLessThan(last.indexOf("再加音效"));
  expect(round.tools.heard.flatMap(({ refs }) => refs)).toEqual([
    "owner-follow-up:0",
    "owner-follow-up:1",
    "owner-follow-up:2",
  ]);
});

it("[ADR-0418] words said while a tool runs are heard in the next request, with the tool's result", async () => {
  const round = await working([
    { tools: [{ name: "save_page", id: "page", arguments: { path: "game.html", content: "x" } }] },
    { text: "好了" },
  ]);
  round.tools.during = () => round.tools.say("owner-follow-up:1", "改成猫");
  await round.run();
  expect(round.model.observed).toHaveLength(2);
  const next = sent(round.model.observed[1]);
  expect(next).toContain("写好了");
  expect(next).toContain("改成猫");
  expect(next).not.toContain("因为用户又说了话而停下");
});

it("REVERSE: [ADR-0418] words that do not cut in leave the answer in hand alone", async () => {
  const round = await working([
    {
      thinking: LONG.slice(0, 1_200),
      text: "做好了",
      before: soon(50, () => round.tools.say("owner-follow-up:1", "顺便一句", false)),
    },
    { text: "收到" },
  ]);
  await round.run();
  expect([...round.shown.values()]).toEqual(["做好了", "收到"]);
  expect(sent(round.model.observed[1])).not.toContain("因为用户又说了话而停下");
});

it("REVERSE: [ADR-0418] words that come after the job ended are not taken", async () => {
  const round = await working([{ text: "做好了" }]);
  await round.run();
  expect(round.tools.say("owner-follow-up:1", "改成猫")).toBe(false);
  expect(round.tools.heard).toEqual([]);
});
