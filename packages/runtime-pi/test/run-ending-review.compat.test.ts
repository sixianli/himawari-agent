import type {
  RunEndingReview,
  RunEndingVerdict,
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
import {
  CHAT_TOOL_LOOP_STOPPED,
  CHAT_TOOL_PATH_CLOSED,
  CHAT_TOOL_PATH_REJECTED,
} from "@himawari-agent/prompt-catalog";
import { expect, it, vi } from "vitest";
import { PiAgentRuntimeAdapter } from "../src/index.js";
import { createScriptedModelFixture, type ScriptedReply } from "./faux-model-fixture.js";
import { allowAdmission, fixtureExecutionLease } from "./helpers/admission.js";
import { testModelEgress } from "./helpers/model-egress.js";

const NOW = "2026-12-23T12:00:00.000Z";
const NOTE = "还有没试过的路，换一条再办。";
const GO_ON: RunEndingVerdict = { goOn: NOTE };
const STOP: RunEndingVerdict = { goOn: null, showReply: false };
const SHOW: RunEndingVerdict = { goOn: null, showReply: true };

const open = (id: string, site: string) => ({
  name: "open_site",
  id,
  arguments: { site },
});

class Projection implements RuntimeProjectionPort {
  readonly answers: string[] = [];
  readonly histories: (readonly { readonly role: string }[])[] = [];

  async resolveProjection(): Promise<RuntimeProjection> {
    return {
      systemInstruction: "你是 Himawari。",
      history: [],
      prompt: { id: "prompt", content: "帮我查今天的演出", occurredAt: NOW },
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

  async loadHistory(reference: Parameters<NonNullable<RuntimeProjectionPort["loadHistory"]>>[0]) {
    const index = "segmentId" in reference ? Number(reference.segmentId.split("-")[1]) - 1 : -1;
    const messages = this.histories[index];
    if (!messages) throw new Error("TEST_HISTORY_MISSING");
    return { messages: structuredClone([...messages]), coveredRunIds: [], reference };
  }

  async historyMessageRef(head: { readonly segmentId: string }) {
    return `entry:${head.segmentId}`;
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
  readonly calls: string[] = [];
  listener: ((note: RuntimeSteerNote) => boolean) | undefined;
  approvalFor: string | undefined;

  async listAuthorized(): Promise<readonly RuntimeToolDescriptor[]> {
    return [
      {
        capabilityRef: "browser.open",
        name: "open_site",
        description: "打开一个网站",
        parameters: { type: "object", properties: { site: { type: "string" } } },
      },
    ];
  }

  async preflight() {
    return { allowed: true, permissionDecisionRef: "allowed", reasonCode: "grant_allows" };
  }

  async execute(
    invocation: Parameters<RuntimeToolPort["execute"]>[0],
  ): Promise<RuntimeToolExecutionResult> {
    const { site } = invocation.arguments as { site: string };
    if (site === this.approvalFor) {
      this.approvalFor = undefined;
      return {
        outcome: "awaiting_approval",
        approval: {
          approvalRequestId: "approval",
          semanticSnapshotHash: "frozen",
          expiresAt: "2999-01-01T00:00:00Z",
        },
        resultRef: null,
        errorCode: null,
        externalActionId: null,
        modelContent: "",
      };
    }
    this.calls.push(site);
    const blocked = site.startsWith("captcha");
    return {
      outcome: blocked ? "failed" : "succeeded",
      resultRef: null,
      errorCode: blocked ? "BROWSER_CHALLENGE" : null,
      externalActionId: null,
      modelContent: `${site} 的内容`,
    };
  }

  subscribeSteer(_runId: string, listener: (note: RuntimeSteerNote) => boolean) {
    this.listener = listener;
    return () => {
      this.listener = undefined;
    };
  }
}

async function running(
  replies: readonly ScriptedReply[],
  verdicts: readonly (RunEndingVerdict | (() => RunEndingVerdict))[],
) {
  const model = await createScriptedModelFixture(replies);
  const projection = new Projection();
  const tools = new Tools();
  const reviews: RunEndingReview[] = [];
  const shown = new Map<unknown, string>();
  const saved = new Map<string, unknown>();
  const adapter = () =>
    new PiAgentRuntimeAdapter({
      timeZone: fixedTimeZone("Asia/Tokyo"),
      egress: testModelEgress(),
      projection,
      tools,
      models: model.models,
      cwd: process.cwd(),
      now: () => NOW,
      admission: async (scope) => allowAdmission(scope),
      logicalSlot: (_request, ordinal) => `ending:${ordinal}`,
      onAssistantText: (_request, { timestamp, text }) => shown.set(timestamp, text),
      endings: {
        review: async (input) => {
          reviews.push(input);
          const verdict = verdicts[reviews.length - 1];
          if (verdict === undefined) throw new Error("UNEXPECTED_REVIEW");
          return typeof verdict === "function" ? verdict() : verdict;
        },
      },
      continuations: {
        save: async (_request, value) => {
          const ref = `continuation-${saved.size}`;
          saved.set(ref, structuredClone(value));
          return ref;
        },
        load: async (_request, ref) => structuredClone(saved.get(ref)),
      },
    });
  const request = {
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
  } as unknown as RuntimeRequest;
  let current: PiAgentRuntimeAdapter | undefined;
  const run = async (more: Partial<RuntimeRequest> = {}) => {
    current = adapter();
    const events: RuntimeEvent[] = [];
    for await (const event of current.run({ ...request, ...more })) events.push(event);
    return events;
  };
  const stop = () => void current?.cancel(request.runId, "run_cancelled");
  return { model, projection, tools, reviews, shown, run, stop };
}

const saidEvents = (events: readonly RuntimeEvent[]) =>
  events.flatMap((event) =>
    event.type === "runtime.message" && event.role === "assistant" && event.phase === "ended"
      ? [event.unshown === true ? "unshown" : "shown"]
      : [],
  );

const customTypes = (history: readonly unknown[] | undefined) =>
  (history ?? []).flatMap((message) => {
    const { role, customType } = message as { role: string; customType?: string };
    return role === "custom" && customType ? [customType] : [];
  });

it("[ADR-0400] goes on in the same answer when the run stopped short, and stops once it is done", async () => {
  const round = await running(
    [
      { tools: [open("first", "captcha-site")] },
      { text: "那个网站要验证码，没打开。" },
      { text: "换了售票网站查。", tools: [open("second", "tickets")] },
      { text: "今晚 19 点有一场。" },
    ],
    [GO_ON, STOP],
  );
  const events = await round.run();
  expect(events.at(-1)).toMatchObject({ type: "runtime.completed" });
  expect(round.tools.calls).toEqual(["captcha-site", "tickets"]);
  expect(round.projection.answers).toEqual([
    "那个网站要验证码，没打开。\n\n换了售票网站查。\n\n今晚 19 点有一场。",
  ]);
  expect(saidEvents(events)).toEqual(["shown", "shown", "shown", "shown"]);
  expect([...round.shown.values()]).toEqual([
    "那个网站要验证码，没打开。",
    "换了售票网站查。",
    "今晚 19 点有一场。",
  ]);
  const [stopped, done] = round.reviews;
  expect(stopped).toMatchObject({
    reply: "那个网站要验证码，没打开。",
    steps: [{ name: "open_site", outcome: "failed" }],
    tools: ["open_site"],
    stepsAtNote: null,
    unshownReply: null,
  });
  expect(done).toMatchObject({ stepsAtNote: 1, unshownReply: null });
  expect(done?.steps.map(({ outcome }) => outcome)).toEqual(["failed", "succeeded"]);
  const [, answered, goingOn] = round.model.observed as { transcript: unknown[] }[];
  expect(goingOn?.transcript.slice(0, answered?.transcript.length)).toEqual(answered?.transcript);
  expect(JSON.stringify(goingOn?.transcript.at(-1))).toContain(NOTE);
});

it("[ADR-0365-D1] 答完又说“没有要补的”，存下来的回答里没有这句", async () => {
  const round = await running(
    [{ text: "今晚有雨。", tools: [open("first", "weather")] }, { text: "没有要补的。" }],
    [STOP],
  );
  const events = await round.run();
  expect(events.at(-1)).toMatchObject({ type: "runtime.completed" });
  expect(round.projection.answers).toEqual(["今晚有雨。"]);
});

it("[ADR-0400] shows nothing and remembers nothing when going on brought no new step", async () => {
  const round = await running(
    [{ text: "没查到。" }, { text: "真的没有别的办法了。" }],
    [GO_ON, STOP],
  );
  const events = await round.run();
  expect(events.at(-1)).toMatchObject({ type: "runtime.completed" });
  expect(round.projection.answers).toEqual(["没查到。"]);
  expect([...round.shown.values()]).toEqual(["没查到。"]);
  expect(saidEvents(events)).toEqual(["shown", "unshown"]);
  expect(round.reviews[1]).toMatchObject({
    reply: "没查到。",
    stepsAtNote: 0,
    unshownReply: "真的没有别的办法了。",
  });
  expect(round.model.observed).toHaveLength(2);
  expect(round.projection.histories.at(-1)?.map(({ role }) => role)).toEqual(["user", "assistant"]);
});

it("[ADR-0400] adds the words that clear up how it ended to the same answer", async () => {
  const round = await running(
    [{ text: "恢复以后我再告诉你。" }, { text: "我不会自己回来，要你再问一次。" }],
    [GO_ON, SHOW],
  );
  const events = await round.run();
  expect(events.at(-1)).toMatchObject({ type: "runtime.completed" });
  expect(round.projection.answers).toEqual([
    "恢复以后我再告诉你。\n\n我不会自己回来，要你再问一次。",
  ]);
  expect([...round.shown.values()]).toEqual([
    "恢复以后我再告诉你。",
    "我不会自己回来，要你再问一次。",
  ]);
  expect(customTypes(round.projection.histories.at(-1))).toEqual(["himawari.run.go-on"]);
});

it("[I-261225-ymnh] keeps two sentences apart when both are written within one tick of the clock", async () => {
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.parse(NOW));
  try {
    const round = await running(
      [{ text: "恢复以后我再告诉你。" }, { text: "我不会自己回来，要你再问一次。" }],
      [GO_ON, SHOW],
    );
    await round.run();
    expect([...round.shown.values()]).toEqual([
      "恢复以后我再告诉你。",
      "我不会自己回来，要你再问一次。",
    ]);
  } finally {
    clock.mockRestore();
  }
});

it("[ADR-0400] keeps the answer when the model fails while going on", async () => {
  const round = await running([{ text: "没查到。" }, { failsWith: "invalid request" }], [GO_ON]);
  const events = await round.run();
  expect(events.at(-1)).toMatchObject({ type: "runtime.completed" });
  expect(events.some(({ type }) => type === "runtime.failed")).toBe(false);
  expect(round.projection.answers).toEqual(["没查到。"]);
  expect(customTypes(round.projection.histories.at(-1))).toEqual([]);
});

it("[ADR-0400] still fails when a step it went on to make breaks the run", async () => {
  const round = await running(
    [
      { text: "没查到。" },
      { text: "换个网站。", tools: [open("second", "tickets")] },
      { failsWith: "invalid request" },
    ],
    [GO_ON],
  );
  const events = await round.run();
  expect(events.filter(({ type }) => type === "runtime.failed")).toHaveLength(1);
  expect(round.projection.answers).toEqual([]);
});

it("[ADR-0400] does not review a run that waits for the owner, and reviews it after the owner said yes", async () => {
  const round = await running(
    [
      { tools: [open("first", "bank")] },
      { text: "登上去了，没找到账单。" },
      { text: "换到邮箱找。", tools: [open("second", "mail")] },
      { text: "账单是 3000 日元。" },
    ],
    [GO_ON, STOP],
  );
  round.tools.approvalFor = "bank";
  const waiting = (await round.run()).at(-1);
  if (waiting?.type !== "runtime.suspended") throw new Error("Expected a wait for the owner");
  expect(round.reviews).toHaveLength(0);
  const events = await round.run({ continuationRef: waiting.continuationRef });
  expect(events.at(-1)).toMatchObject({ type: "runtime.completed" });
  expect(round.tools.calls).toEqual(["bank", "mail"]);
  expect(round.projection.answers).toEqual([
    "登上去了，没找到账单。\n\n换到邮箱找。\n\n账单是 3000 日元。",
  ]);
  expect(round.reviews.map(({ stepsAtNote }) => stepsAtNote)).toEqual([null, 1]);
});

it("[ADR-0400] follows the owner's new words instead of the reminder to go on", async () => {
  const round = await running(
    [{ text: "没查到。" }, { text: "好，不查了。" }],
    [
      () => {
        round.tools.listener?.({ ref: "message-2", modelContent: "算了，不用查了" });
        return GO_ON;
      },
      STOP,
    ],
  );
  const events = await round.run();
  expect(events.at(-1)).toMatchObject({ type: "runtime.completed" });
  expect(round.projection.answers).toEqual(["没查到。\n\n好，不查了。"]);
  expect(saidEvents(events)).toEqual(["shown", "shown"]);
});

it("[ADR-0400] does not go on when the owner pressed stop during the review", async () => {
  const round = await running(
    [{ text: "没查到。" }, { text: "不该写到这里" }],
    [
      () => {
        round.stop();
        return GO_ON;
      },
    ],
  );
  const events = await round.run();
  expect(events.at(-1)).toMatchObject({ type: "runtime.cancelled" });
  expect(round.model.observed).toHaveLength(1);
});

it("[ADR-0400] closes only the step that leads nowhere and lets the run finish another way", async () => {
  const same = (index: number) => ({ tools: [open(`same-${index}`, "captcha-site")] });
  const round = await running(
    [
      same(0),
      same(1),
      same(2),
      same(3),
      same(4),
      { tools: [open("other", "tickets")] },
      { text: "今晚 19 点有一场。" },
    ],
    [STOP],
  );
  const events = await round.run();
  expect(events.at(-1)).toMatchObject({ type: "runtime.completed" });
  expect(round.projection.answers).toEqual(["今晚 19 点有一场。"]);
  expect(round.tools.calls).toEqual([
    "captcha-site",
    "captcha-site",
    "captcha-site",
    "captcha-site",
    "tickets",
  ]);
  const requests = round.model.observed as { messages: unknown[] }[];
  expect(JSON.stringify(requests[4]?.messages.at(-1))).toContain(CHAT_TOOL_PATH_CLOSED.text);
  expect(JSON.stringify(requests[5]?.messages.at(-1))).toContain(CHAT_TOOL_PATH_REJECTED.text);
  expect(JSON.stringify(requests.at(-1))).not.toContain(CHAT_TOOL_LOOP_STOPPED.text);
});
