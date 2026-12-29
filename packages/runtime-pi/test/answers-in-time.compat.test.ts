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
import { createScriptedModelFixture, type ScriptedReply } from "./faux-model-fixture.js";
import { allowAdmission, fixtureExecutionLease } from "./helpers/admission.js";
import { testModelEgress } from "./helpers/model-egress.js";

const NOW = "2026-12-29T07:43:00.000Z";
const LONG = "先想好关卡、障碍和计分。".repeat(400);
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
  async listAuthorized(): Promise<readonly RuntimeToolDescriptor[]> {
    return [];
  }

  async preflight() {
    return { allowed: true, permissionDecisionRef: "allowed", reasonCode: "grant_allows" };
  }

  async execute(): Promise<RuntimeToolExecutionResult> {
    throw new Error("no tool is offered");
  }
}

async function asked(
  replies: readonly ScriptedReply[],
  options: {
    readonly answersInTime?: Partial<AnswersInTime>;
    readonly thinkingLevel?: string;
    readonly tokensPerSecond?: number;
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
  const adapter = new PiAgentRuntimeAdapter({
    timeZone: fixedTimeZone("Asia/Tokyo"),
    egress: testModelEgress(),
    projection,
    tools: new Tools(),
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
