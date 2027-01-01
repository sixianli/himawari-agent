import type {
  RuntimeEvent,
  RuntimeProjection,
  RuntimeProjectionPort,
  RuntimeRequest,
  RuntimeToolPort,
} from "@himawari-agent/application/runtime-port";
import { fixedTimeZone } from "@himawari-agent/application/runtime-port";
import { expect, it } from "vitest";
import { PiAgentRuntimeAdapter } from "../src/index.js";
import { createScriptedModelFixture, type ScriptedReply } from "./faux-model-fixture.js";
import { allowAdmission, fixtureExecutionLease } from "./helpers/admission.js";
import { testModelEgress } from "./helpers/model-egress.js";

const NOW = "2026-12-30T00:00:00.000Z";
const OPENING = "我先看下你今天的日程。";
const ANSWER = "今天下午三点有牙医，四点半以后都空着。";

async function round(options: {
  readonly replies: readonly ScriptedReply[];
  readonly expired?: (text: string) => Promise<boolean>;
  readonly covered?: (text: string, answer: string) => Promise<boolean>;
  readonly threadId?: null;
}) {
  const model = await createScriptedModelFixture(options.replies, 2_000);
  const answers: string[] = [];
  const histories: string[] = [];
  const projection: RuntimeProjectionPort = {
    resolveProjection: async (): Promise<RuntimeProjection> => ({
      systemInstruction: "你是 Himawari。",
      history: [],
      prompt: { id: "prompt", content: "今天下午有空吗", occurredAt: NOW },
      contextBlocks: [],
    }),
    captureHistory: async ({ runId, messages }) => {
      histories.push(JSON.stringify(messages));
      return {
        runId,
        segmentId: `segment-${histories.length}`,
        length: messages.length,
        dataClassification: "private",
      };
    },
    historyMessageRef: async ({ segmentId }) => `entry:${segmentId}`,
    captureFinalAnswer: async ({ text }) => {
      answers.push(text);
      return "final-answer";
    },
    proposeCompaction: async () => "compaction",
  };
  const tools: RuntimeToolPort = {
    listAuthorized: async () => [
      {
        capabilityRef: "calendar.read",
        name: "calendar_read",
        description: "看日程",
        parameters: { type: "object", properties: {} },
      },
    ],
    preflight: async () => ({
      allowed: true,
      permissionDecisionRef: "allowed",
      reasonCode: "grant_allows",
    }),
    execute: async () => ({
      outcome: "succeeded",
      resultRef: null,
      errorCode: null,
      externalActionId: null,
      modelContent: "15:00 牙医",
    }),
  };
  const shown = new Map<unknown, string>();
  const atOnce: string[] = [];
  const show = (timestamp: unknown, text: string) => {
    shown.set(timestamp, text);
    atOnce.push([...shown.values()].filter(Boolean).join("\n\n"));
  };
  const judged: string[] = [];
  const compared: [string, string][] = [];
  const { expired, covered = async () => false } = options;
  const adapter = new PiAgentRuntimeAdapter({
    timeZone: fixedTimeZone("Asia/Tokyo"),
    egress: testModelEgress(),
    projection,
    tools,
    models: model.models,
    cwd: process.cwd(),
    now: () => NOW,
    admission: async (scope) => allowAdmission(scope),
    logicalSlot: (_request, ordinal) => `opening:${ordinal}`,
    onAssistantText: (_request, { timestamp, text }) => show(timestamp, text),
    ...(expired
      ? {
          openingWords: {
            expired: (_request, text) => {
              judged.push(text);
              return expired(text);
            },
            covered: (_request, text, answer) => {
              compared.push([text, answer]);
              return covered(text, answer);
            },
            withdrawn: (_request, { timestamp }) => show(timestamp, ""),
          },
        }
      : {}),
  });
  const events: RuntimeEvent[] = [];
  for await (const event of adapter.run({
    ownerId: "owner",
    agentId: "agent",
    executionLease: fixtureExecutionLease(),
    runId: "run",
    sessionId: "session",
    threadId: options.threadId === undefined ? "thread" : options.threadId,
    modelRef: model.descriptor.ref,
    systemInstructionRef: "system",
    contextEnvelopeRef: "context",
    workerResultRefs: [],
    budget: { maxTurns: 10 },
    correlationId: "correlation",
    dataClassification: "private",
  } as unknown as RuntimeRequest))
    events.push(event);
  expect(events.at(-1)).toMatchObject({ type: "runtime.completed" });
  return {
    answers,
    judged,
    compared,
    atOnce,
    history: histories.at(-1) ?? "",
    sent: model.observed,
  };
}

const looking = { text: OPENING, tools: [{ name: "calendar_read", id: "look", arguments: {} }] };

it("[ADR-0390] takes the expired opening back as the answer starts, and keeps it out of the finished message", async () => {
  const { answers, judged, atOnce, history } = await round({
    replies: [looking, { text: ANSWER }],
    expired: async () => true,
  });
  expect(judged).toEqual([OPENING]);
  expect(answers).toEqual([ANSWER]);
  expect(atOnce.some((shown) => shown === OPENING)).toBe(true);
  expect(atOnce.some((shown) => shown.includes(OPENING) && shown.includes("今天下午三"))).toBe(
    false,
  );
  expect(atOnce.at(-1)).toBe(ANSWER);
  expect(history).toContain(OPENING);
});

it("[ADR-0390] a verdict that comes while the answer is being written still takes the opening back", async () => {
  let answer: (expired: boolean) => void = () => {};
  const { answers, atOnce } = await round({
    replies: [looking, { text: ANSWER, before: () => void setTimeout(() => answer(true), 5) }],
    expired: () =>
      new Promise((resolve) => {
        answer = resolve;
      }),
  });
  expect(answers).toEqual([ANSWER]);
  expect(atOnce.at(-1)).toBe(ANSWER);
});

it("[ADR-0390] REVERSE: keeps the opening when it still matters, when nobody could judge it, and when there is no judge", async () => {
  for (const expired of [
    async () => false,
    async () => {
      throw new Error("JUDGMENT_TIMED_OUT");
    },
    undefined,
  ]) {
    const { answers, atOnce } = await round({
      replies: [looking, { text: ANSWER }],
      ...(expired ? { expired } : {}),
    });
    expect(answers).toEqual([`${OPENING}\n\n${ANSWER}`]);
    expect(atOnce.at(-1)).toBe(`${OPENING}\n\n${ANSWER}`);
  }
});

it("[ADR-0390] REVERSE: an answer that needed no lookup, or a round outside the conversation, is never judged", async () => {
  const straight = await round({ replies: [{ text: ANSWER }], expired: async () => true });
  expect(straight.judged).toEqual([]);
  expect(straight.answers).toEqual([ANSWER]);
  const elsewhere = await round({
    replies: [looking, { text: ANSWER }],
    expired: async () => true,
    threadId: null,
  });
  expect(elsewhere.judged).toEqual([]);
  expect(elsewhere.answers).toEqual([`${OPENING}\n\n${ANSWER}`]);
});

it("[ADR-0390] takes back every expired sentence said between steps, and only those", async () => {
  const says = (text: string, id: string) => ({
    text,
    tools: [{ name: "calendar_read", id, arguments: {} }],
  });
  const replies = [
    looking,
    says("再看下路况。", "traffic"),
    says("牙医改到了三点，我核对下地址。", "address"),
    { text: ANSWER },
  ];
  const kept = `牙医改到了三点，我核对下地址。\n\n${ANSWER}`;
  const { answers, judged, atOnce, history } = await round({
    replies,
    expired: async (text) => !text.includes("改到了"),
  });
  expect(judged).toEqual([OPENING, "再看下路况。", "牙医改到了三点，我核对下地址。"]);
  expect(answers).toEqual([kept]);
  expect(atOnce.at(-1)).toBe(kept);
  expect(atOnce.some((shown) => shown.includes(OPENING) && shown.includes("再看"))).toBe(false);
  expect(history).toContain("再看下路况。");
});

const HALFWAY = "牙医的时间查到了，我再核对下路况。";
const says = (text: string, id: string) => ({
  text,
  tools: [{ name: "calendar_read", id, arguments: {} }],
});

it("[ADR-0390] once the answer is written, takes back what it already says, judged against that answer", async () => {
  const { answers, judged, compared, atOnce, history } = await round({
    replies: [looking, says(HALFWAY, "traffic"), { text: ANSWER }],
    expired: async (text) => text === OPENING,
    covered: async () => true,
  });
  expect(judged).toEqual([OPENING, HALFWAY]);
  expect(compared).toEqual([[HALFWAY, ANSWER]]);
  expect(answers).toEqual([ANSWER]);
  expect(atOnce.at(-1)).toBe(ANSWER);
  expect(history).toContain(HALFWAY);
});

it("[ADR-0390] REVERSE: keeps what the answer leaves out, and what could not be compared with it", async () => {
  const warning = "先说一声：那天你还约了牙医。我去改日历。";
  for (const covered of [
    async (text: string) => text !== warning,
    async (text: string) => {
      if (text === warning) throw new Error("JUDGMENT_TIMED_OUT");
      return true;
    },
  ]) {
    const { answers, atOnce } = await round({
      replies: [says(warning, "change"), says(HALFWAY, "traffic"), { text: ANSWER }],
      expired: async () => false,
      covered,
    });
    expect(answers).toEqual([`${warning}\n\n${ANSWER}`]);
    expect(atOnce.at(-1)).toBe(`${warning}\n\n${ANSWER}`);
  }
});

it("[ADR-0390] REVERSE: with no answer after it there is nothing to compare, so the sentence stays", async () => {
  const { answers, compared } = await round({
    replies: [says(HALFWAY, "traffic"), { text: "" }],
    expired: async () => false,
    covered: async () => true,
  });
  expect(compared).toEqual([]);
  expect(answers).toEqual([HALFWAY]);
});
