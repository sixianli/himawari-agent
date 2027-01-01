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
import { type AnswersInTime, PiAgentRuntimeAdapter } from "../src/index.js";
import {
  createScriptedModelFixture,
  longThought,
  type ScriptedReply,
} from "./faux-model-fixture.js";
import { allowAdmission, fixtureExecutionLease } from "./helpers/admission.js";
import { testModelEgress } from "./helpers/model-egress.js";

const NOW = "2026-12-29T07:43:00.000Z";
const LONG = longThought(550);
const OTHER = "pi-local-test-fast";
const LIMITS = {
  otherRouteAfterMs: 150,
  tellThoughtAfterMs: 100,
  tellThoughtAgainAfterMs: 150,
  stopThinkingAfterMs: 400,
};

class Projection implements RuntimeProjectionPort {
  histories: (readonly { readonly role: string }[])[] = [];
  readonly needsMoreThought: boolean;

  constructor(needsMoreThought: boolean) {
    this.needsMoreThought = needsMoreThought;
  }

  async resolveProjection(): Promise<RuntimeProjection> {
    return {
      systemInstruction: "你是 Himawari。",
      history: [],
      prompt: { id: "prompt", content: "做一个小游戏", occurredAt: NOW },
      contextBlocks: [],
      ...(this.needsMoreThought ? { needsMoreThought: true as const } : {}),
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

  async captureFinalAnswer(input: { readonly text: string }) {
    return `answer:${input.text}`;
  }

  async proposeCompaction() {
    return "compaction";
  }
}

class Tools implements RuntimeToolPort {
  readonly ran: string[] = [];
  readonly #offered: readonly RuntimeToolDescriptor[];

  constructor(offered: readonly RuntimeToolDescriptor[]) {
    this.#offered = offered;
  }

  async listAuthorized(): Promise<readonly RuntimeToolDescriptor[]> {
    return this.#offered;
  }

  async preflight() {
    return { allowed: true as const, permissionDecisionRef: "allowed", reasonCode: "grant_allows" };
  }

  async execute({
    capabilityRef,
  }: Parameters<RuntimeToolPort["execute"]>[0]): Promise<RuntimeToolExecutionResult> {
    this.ran.push(capabilityRef);
    return {
      outcome: "succeeded",
      resultRef: null,
      errorCode: null,
      externalActionId: null,
      modelContent: "12 月 28 日：两国重启谈判",
    };
  }
}

async function asked(
  replies: readonly ScriptedReply[],
  options: {
    readonly answersInTime?: Partial<AnswersInTime>;
    readonly thinkingLevel?: string;
    readonly tokensPerSecond?: number;
    readonly offered?: readonly RuntimeToolDescriptor[];
    readonly needsMoreThought?: boolean;
  } = {},
) {
  const model = await createScriptedModelFixture(replies, options.tokensPerSecond ?? 2_000, {
    reasoning: options.thinkingLevel !== undefined,
  });
  const projection = new Projection(options.needsMoreThought ?? false);
  const resolved: string[] = [];
  const otherRoutes: string[] = [];
  const told: (string | null)[] = [];
  const thoughts: string[] = [];
  const asking: unknown[] = [];
  let stopped = 0;
  let callsInThought = 0;
  const circles: boolean[] = [];
  const tools = new Tools(options.offered ?? []);
  const adapter = new PiAgentRuntimeAdapter({
    timeZone: fixedTimeZone("Asia/Tokyo"),
    egress: testModelEgress(),
    projection,
    tools,
    onCallWrittenInThought: () => {
      callsInThought += 1;
    },
    onWentRoundInCircles: (_request, { again }) => circles.push(again),
    models: {
      resolve: async (ref) => {
        resolved.push(ref);
        const binding = await model.models.resolve(model.descriptor.ref);
        return ref === OTHER && binding.descriptor
          ? { ...binding, descriptor: { ...binding.descriptor, ref: OTHER } }
          : binding;
      },
    },
    cwd: process.cwd(),
    now: () => NOW,
    admission: async (scope) => allowAdmission(scope),
    logicalSlot: (_request, ordinal) => `in-time:${ordinal}`,
    answersInTime: {
      applies: async () => true,
      otherRoute: () => OTHER,
      onOtherRouteAsked: (_request, ref) => otherRoutes.push(ref),
      onThoughtTold: (_request, words) => told.push(words),
      onThinkingStopped: () => {
        stopped += 1;
      },
      tellThought: async ({ question, thought }) => {
        asking.push(question);
        thoughts.push(thought);
        return `在想关卡 ${thoughts.length}`;
      },
      limits: LIMITS,
      ...options.answersInTime,
    },
  });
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
    ...(options.thinkingLevel === undefined ? {} : { thinkingLevel: options.thinkingLevel }),
  } as unknown as RuntimeRequest))
    events.push(event);
  const answer = events.at(-1);
  return {
    answer:
      answer?.type === "runtime.completed" && answer.output.kind === "assistant-answer"
        ? answer.output.contentRef
        : answer,
    observed: model.observed,
    projection,
    otherRoutes,
    told,
    thoughts,
    asking,
    stopped: () => stopped,
    callsInThought: () => callsInThought,
    ran: tools.ran,
    circles,
  };
}

const sent = (context: unknown) =>
  JSON.stringify((context as { messages: readonly unknown[] }).messages);

it("[ADR-0426] asks the other route when the first one stays silent, and shows one answer", async () => {
  const round = await asked([{ text: "第一条路", silentForMs: 5_000 }, { text: "第二条路" }]);
  expect(round.answer).toBe("answer:第二条路");
  expect(round.otherRoutes).toEqual([OTHER]);
  expect(round.observed).toHaveLength(2);
  expect(sent(round.observed[1])).toBe(sent(round.observed[0]));
  expect(round.projection.histories.at(-1)?.map(({ role }) => role)).toEqual(["user", "assistant"]);
});

it("[ADR-0426] sends one request when the first route reacts in time", async () => {
  const round = await asked([{ text: "第一条路", silentForMs: 60 }, { text: "第二条路" }]);
  expect(round.answer).toBe("answer:第一条路");
  expect(round.otherRoutes).toEqual([]);
  expect(round.observed).toHaveLength(1);
});

it("[ADR-0426] keeps the first route when the other one fails", async () => {
  const round = await asked([
    { text: "第一条路", silentForMs: 600 },
    { failsWith: "429 Rate limit exceeded" },
  ]);
  expect(round.answer).toBe("answer:第一条路");
  expect(round.otherRoutes).toEqual([OTHER]);
});

it("[ADR-0426] leaves runs nobody waits for on one route and lets them think", async () => {
  const round = await asked([{ thinking: LONG, text: "想完了", silentForMs: 300 }], {
    answersInTime: { applies: async () => false },
  });
  expect(round.answer).toBe("answer:想完了");
  expect(round.observed).toHaveLength(1);
  expect(round.told).toEqual([]);
  expect(round.stopped()).toBe(0);
});

it("[ADR-0426] stops thinking at the limit once and goes on from the thought", async () => {
  const round = await asked([
    { thinking: LONG, text: "本来的回答" },
    { thinking: LONG, text: "照想到的答" },
  ]);
  expect(round.answer).toBe("answer:照想到的答");
  expect(round.stopped()).toBe(1);
  expect(round.observed).toHaveLength(2);
  const next = sent(round.observed[1]);
  expect(next).toContain("先想好关卡");
  expect(next).toContain("这一次不再接着想");
  expect(next).not.toContain("本来的回答");
  const [first, second] = round.observed.map(
    (context) => context as { systemPrompt: unknown; tools: unknown; messages: unknown[] },
  );
  expect(second?.systemPrompt).toEqual(first?.systemPrompt);
  expect(second?.tools).toEqual(first?.tools);
  expect(JSON.stringify(second?.messages.slice(0, first?.messages.length))).toBe(
    JSON.stringify(first?.messages),
  );
});

it("[ADR-0426] thinks as long as it needs when the owner chose high", async () => {
  const round = await asked([{ thinking: LONG, text: "想完了" }], {
    thinkingLevel: "high",
    answersInTime: { otherRoute: () => undefined },
  });
  expect(round.answer).toBe("answer:想完了");
  expect(round.observed).toHaveLength(1);
  expect(round.stopped()).toBe(0);
});

it("[ADR-0396] thinks as long as it needs on a message judged hard", async () => {
  const round = await asked([{ thinking: LONG, text: "想完了" }], {
    needsMoreThought: true,
    answersInTime: { otherRoute: () => undefined },
  });
  expect(round.answer).toBe("answer:想完了");
  expect(round.observed).toHaveLength(1);
  expect(round.stopped()).toBe(0);
});

it("[ADR-0426] tells what it is thinking while it has said nothing, and takes it back once it speaks", async () => {
  const round = await asked([{ thinking: LONG, text: "想完了" }, { text: "照想到的答" }]);
  expect(round.asking[0]).toBe("做一个小游戏");
  expect(round.thoughts.length).toBeGreaterThanOrEqual(2);
  expect(round.thoughts.length).toBeLessThanOrEqual(4);
  expect(round.told[0]).toBe("在想关卡 1");
  expect(round.told.at(-1)).toBeNull();
  expect(JSON.stringify(round.projection.histories)).not.toContain("在想关卡");
  expect(sent(round.observed.at(-1))).not.toContain("在想关卡");
});

it("[ADR-0426] says nothing extra when it speaks in time", async () => {
  const round = await asked([{ thinking: "很快", text: "好了" }]);
  expect(round.thoughts).toEqual([]);
  expect(round.told).toEqual([]);
});

const SEARCH = {
  name: "web_search",
  description: "搜索网页",
  parameters: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
  capabilityRef: "web.search",
  executionMode: "parallel",
} as const satisfies RuntimeToolDescriptor;
const PLAN = "先查今天各地的新闻，再照上次的格式做成简报。";
const WRITTEN_CALL =
  '\n\n<｜DSML｜ calls>\n<｜DSML｜ invoke name="web_search">\n<｜DSML｜ parameter name="query" string="true">今日要闻</｜DSML｜ parameter>\n</｜DSML｜ invoke>\n</｜DSML｜ calls>            </div>';
const LOST_IN_THOUGHT = `${PLAN}${WRITTEN_CALL.repeat(60)}${"\n\n<｜end▁of▁thinking｜>\n\n...".repeat(100)}`;

it.each([
  ["high", true],
  ["low", true],
  ["low", false],
] as const)(
  "[I-261230-8phl] makes the call for real when it was written inside the thought (%s, someone waiting: %s)",
  async (thinkingLevel, waiting) => {
    const round = await asked(
      [
        { thinking: LOST_IN_THOUGHT, text: "搜过了，没有结果" },
        {
          text: "我去查今天的新闻。",
          tools: [{ name: "web_search", id: "call-1", arguments: { query: "今日要闻" } }],
        },
        { text: "两国重启谈判" },
      ],
      {
        thinkingLevel,
        offered: [SEARCH],
        answersInTime: {
          applies: async () => waiting,
          otherRoute: () => undefined,
          limits: { ...LIMITS, stopThinkingAfterMs: 60_000 },
        },
      },
    );
    expect(round.answer).toBe("answer:我去查今天的新闻。\n\n两国重启谈判");
    expect(round.ran).toEqual(["web.search"]);
    expect(round.callsInThought()).toBe(1);
    expect(round.stopped()).toBe(0);
    const next = sent(round.observed[1]);
    expect(next).toContain(PLAN);
    expect(next).toContain("还没有查、没有做");
    for (const request of round.observed.slice(1)) {
      expect(sent(request)).not.toContain("｜DSML｜");
      expect(sent(request)).not.toContain("end▁of▁thinking");
      expect(sent(request)).not.toContain("搜过了，没有结果");
    }
    expect(JSON.stringify(round.projection.histories)).not.toContain("｜DSML｜");
  },
);

it("[I-261230-8phl] does not go round in circles when the next request writes a call in its thought too", async () => {
  const round = await asked(
    [
      { thinking: `${PLAN}${WRITTEN_CALL}`, text: "没查到" },
      { thinking: `${PLAN}${WRITTEN_CALL}`, text: "还没查，我现在查不了" },
    ],
    { thinkingLevel: "low", answersInTime: { applies: async () => false } },
  );
  expect(round.observed).toHaveLength(2);
  expect(round.callsInThought()).toBe(1);
  expect(round.answer).toBe("answer:还没查，我现在查不了");
});

it("[I-261230-8phl] REVERSE: leaves a thought alone that only talks about calling a tool", async () => {
  const thinking = "要不要调用 <web_search>？a | b | c，表格里写 ｜甲｜乙｜。不用查，直接答。";
  const round = await asked([{ thinking, text: "不用查" }], { thinkingLevel: "low" });
  expect(round.answer).toBe("answer:不用查");
  expect(round.observed).toHaveLength(1);
  expect(round.callsInThought()).toBe(0);
});

const EMPTY_WORDS = ["Now", "Tool", "Go", "Emit", "Stop"];
const CIRCLES = `Need to call the tool now.\n${Array.from(
  { length: 1_500 },
  (_, at) => `${EMPTY_WORDS[at % EMPTY_WORDS.length]}. ${at}\n\n...\n\n`,
).join("")}`;

it("[I-261231-h6ak] stops an answer that goes round in circles, drops it whole and asks once more", async () => {
  const round = await asked(
    [
      { text: CIRCLES },
      { tools: [{ name: "web_search", id: "call-1", arguments: { query: "今日要闻" } }] },
      { text: "两国重启谈判" },
    ],
    { offered: [SEARCH] },
  );
  expect(round.answer).toBe("answer:两国重启谈判");
  expect(round.ran).toEqual(["web.search"]);
  expect(round.circles).toEqual([false]);
  expect(sent(round.observed[1])).toContain("一直在重复同样的字");
  for (const request of round.observed.slice(1)) expect(sent(request)).not.toContain("Emit.");
  expect(JSON.stringify(round.projection.histories)).not.toContain("Emit.");
});

it("[I-261231-h6ak] ends the round without an answer when it goes round in circles again", async () => {
  const round = await asked([{ text: CIRCLES }, { text: CIRCLES }, { text: "不该再问" }]);
  expect(round.circles).toEqual([false, true]);
  expect(round.observed).toHaveLength(2);
  expect(round.answer).toMatchObject({
    type: "runtime.failed",
    errorCode: "PI_FINAL_ANSWER_INCOMPLETE",
  });
  expect(JSON.stringify(round.projection.histories)).not.toContain("Emit.");
});

it("[I-261231-h6ak] REVERSE: lets a long list and a long table finish", async () => {
  const places = ["东京", "大阪", "京都", "名古屋", "札幌", "福冈", "神户"];
  const text = Array.from({ length: 300 }, (_, at) =>
    at < 150
      ? `${at + 1}. ${places[(at * at) % 7]}到${places[(at * 5 + 3) % 7]}，第 ${(at * 37) % 97} 班车`
      : `| ${at} | ${(at * 37) % 991} | ${places[(at * at) % 7]} |`,
  ).join("\n");
  const round = await asked([{ text }]);
  expect(round.answer).toBe(`answer:${text}`);
  expect(round.circles).toEqual([]);
  expect(round.observed).toHaveLength(1);
});
