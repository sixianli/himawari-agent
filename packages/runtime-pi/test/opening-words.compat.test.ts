import {
  type ExecutionLiveEvent,
  ExecutionLiveFeed,
  type RuntimeEvent,
  type RuntimeRequest,
} from "@himawari-agent/application";
import type {
  RuntimeProjection,
  RuntimeProjectionPort,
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
  const live = new ExecutionLiveFeed(() => NOW);
  const shown = new Map<string, string>();
  const atOnce: string[] = [];
  live.subscribe((event: ExecutionLiveEvent) => {
    if (event.kind !== "text") return;
    shown.set(event.itemId, (shown.get(event.itemId) ?? "").slice(0, event.offset) + event.text);
    atOnce.push([...shown.values()].filter(Boolean).join("\n\n"));
  });
  const judged: string[] = [];
  const { expired } = options;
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
    onAssistantText: ({ threadId, runId }, { timestamp, text }) =>
      live.assistantText({ threadId, runId, timestamp, text }),
    ...(expired
      ? {
          openingWords: {
            expired: (_request, text) => {
              judged.push(text);
              return expired(text);
            },
            withdrawn: ({ threadId, runId }, { timestamp }) =>
              live.withdraw({ threadId, runId, timestamp }),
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
  return { answers, judged, atOnce, history: histories.at(-1) ?? "", sent: model.observed };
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
