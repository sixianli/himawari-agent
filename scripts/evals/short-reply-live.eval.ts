import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Api, AssistantMessage, Message, Model, Tool, Usage } from "@earendil-works/pi-ai";
import { completeSimple } from "@earendil-works/pi-ai/compat";
import {
  CHAT_IDENTITY,
  CHAT_TASK_BOUNDARY,
  CHAT_TURN_MATERIAL_RULES,
  CHAT_TURN_TIME,
  renderPrompt,
  TOOL_WEB_SEARCH,
} from "@himawari-agent/prompt-catalog";
import { EnvHttpProxyAgent, setGlobalDispatcher } from "undici";
import { describe, expect, it } from "vitest";
import { fixedTimeZone } from "../../packages/application/src/services/owner-time-zone-book.ts";
import { conversationRecallText } from "../../packages/memory-engine/src/conversation-recall.ts";
import type { ConversationTurnHit } from "../../packages/memory-engine/src/conversation-turns.ts";
import { conversationRecallTokens } from "../../packages/memory-engine/src/recalled-lines.ts";
import { sentMaterial } from "../../packages/runtime-pi/src/turn-material.ts";
import {
  OPENCODE_GO_COST,
  OPENCODE_GO_MODEL,
} from "../../test/integration/fixtures/openrouter-live-configuration.ts";
import { createEvalBudget } from "./eval-budget.mjs";
import { withFactorySoul } from "./main-thread-system.ts";
import { type ShortReplyQuestion, scoreShortReply } from "./short-reply-score.mjs";

const QUESTIONS_FILE = "test/fixtures/short-reply-eval/questions.json";
const API: Api =
  process.env["EVAL_MODEL_API"] === "anthropic-messages"
    ? "anthropic-messages"
    : "openai-completions";
const BASE_URL =
  API === "anthropic-messages"
    ? (process.env["EVAL_BASE_URL"] ?? "https://api.anthropic.com").replace(/\/v1\/?$/u, "")
    : (process.env["EVAL_BASE_URL"] ?? "https://opencode.ai/inference/go/v1");
const MODEL_ID = process.env["EVAL_MODEL"]?.trim() || OPENCODE_GO_MODEL;
const API_KEY = process.env["EVAL_API_KEY"]?.trim() || "proxy-injected";
const CAP_USD = Number(process.env["EVAL_CONFIRM_COST"] ?? "0");
const RUNS = Number(process.env["EVAL_RUNS"] ?? "1");
const ONLY = process.env["EVAL_ONLY"]?.split(",").filter(Boolean);
const OUTPUT_DIRECTORY = process.env["EVAL_OUT"] ?? "evals/short-reply";
const PRICE = process.env["EVAL_MODEL_COST"]?.trim()
  ? (JSON.parse(process.env["EVAL_MODEL_COST"]) as typeof OPENCODE_GO_COST)
  : OPENCODE_GO_COST;
const MAX_TOKENS = 1_500;
const TIME_ZONE = "Asia/Tokyo";
const REBUILT_ROUNDS = 350;
const START = Date.parse("2026-12-10T01:00:00.000Z");
const MINUTE = 60_000;
const ARMS = ["bare", "recall", "rebuilt"] as const;
type Arm = (typeof ARMS)[number];
const DEFAULT_ARMS: readonly Arm[] = ["bare", "recall"];

function chosenArms(id: string): readonly Arm[] {
  if (!ONLY) return DEFAULT_ARMS;
  const named = ARMS.filter((arm) => ONLY.includes(`${id}@${arm}`));
  return ONLY.includes(id) ? [...new Set([...DEFAULT_ARMS, ...named])] : named;
}

const model: Model<Api> = {
  id: MODEL_ID,
  name: MODEL_ID,
  api: API,
  provider: "eval",
  baseUrl: BASE_URL,
  reasoning: false,
  input: ["text"],
  cost: PRICE,
  contextWindow: 1_000_000,
  maxTokens: MAX_TOKENS,
  headers: { "x-opencode-session": "himawari-short-reply-eval" },
};

const tools: Tool[] = [
  {
    name: "web_search",
    description: TOOL_WEB_SEARCH.text,
    parameters: {
      type: "object",
      properties: { query: { type: "string" } },
      required: ["query"],
    } as Tool["parameters"],
  },
];

const FILLER = [
  ["今天东京会下雨吗", "午后有小雨，出门带把折叠伞就够，晚上八点以后转阴。"],
  ["把这段日文改得客气一点", "改好了：把结尾换成了更委婉的说法，其余内容没动。"],
  ["附近有什么适合一个人吃的晚饭", "车站南口有一家定食店，九点前都能点单，烤鱼套餐评价最好。"],
  ["提醒我周五交水费", "记下了，周五早上九点提醒你，金额以账单为准。"],
  ["这本书值得看吗", "前半本讲方法，后半本多是案例。时间不多的话，先看前五章。"],
] as const;

const NO_USAGE: Usage = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

function owner(content: string, at: number): Message {
  return { role: "user", content, timestamp: at };
}

function himawari(text: string, at: number): Message {
  return {
    role: "assistant",
    content: [{ type: "text", text }],
    api: API,
    provider: model.provider,
    model: MODEL_ID,
    usage: NO_USAGE,
    stopReason: "stop",
    timestamp: at,
  };
}

function fillerRound(index: number): readonly [string, string] {
  const [ask, answer] = FILLER[index % FILLER.length] as readonly [string, string];
  return [`${ask}（第 ${index + 1} 次）`, answer.repeat(3)];
}

function recalled(question: ShortReplyQuestion): string {
  const line = (sequence: number, role: "owner" | "agent", text: string) => ({
    messageId: `message:eval-${sequence}`,
    sequence,
    role,
    committedAt: new Date(START - (2_000 - sequence) * MINUTE).toISOString(),
    dataClassification: "private" as const,
    text,
  });
  const pairs = [
    [question.earlier.ask, question.earlier.answer] as const,
    ...Array.from({ length: 200 }, (_, index) => fillerRound(index)),
  ];
  const hits = pairs.map(([ask, answer], index) => ({
    turn: {
      threadId: "thread:main",
      startedAt: new Date(START - (2_000 - index * 2) * MINUTE).toISOString(),
    },
    lines: [line(index * 2, "owner", ask), line(index * 2 + 1, "agent", answer)],
    score: 1 / (index + 1),
  })) as unknown as ConversationTurnHit[];
  const text = conversationRecallText(hits, {
    maximumTokens: conversationRecallTokens(model.contextWindow),
    timeZone: fixedTimeZone(TIME_ZONE),
  });
  if (!text) throw new Error("EVAL_RECALL_EMPTY");
  return sentMaterial(
    {
      authority: "context",
      kind: "conversation-recall",
      ref: "conversation-recall",
      content: text.text,
    } as unknown as Parameters<typeof sentMaterial>[0],
    TIME_ZONE,
  );
}

function lastMessage(question: ShortReplyQuestion, arm: Arm): string {
  return [
    "<himawari-context>",
    renderPrompt(CHAT_TURN_TIME, {
      timeZone: TIME_ZONE,
      localTime: "2026-12-10T11:00:00+09:00",
      weekday: "星期四",
    }),
    ...(arm === "bare" ? [] : [recalled(question)]),
    "</himawari-context>",
    "",
    "<owner-message>",
    question.reply,
    "</owner-message>",
  ].join("\n");
}

function conversation(question: ShortReplyQuestion, arm: Arm): Message[] {
  const rounds: (readonly [string, string])[] = [
    ...(arm === "rebuilt"
      ? Array.from({ length: REBUILT_ROUNDS }, (_, index) => fillerRound(index))
      : []),
    [question.earlier.ask, question.earlier.answer],
    fillerRound(1),
    [question.ask, question.answer],
    ...(question.followUp ? [[question.followUp.reply, question.followUp.answer] as const] : []),
  ];
  return [
    ...rounds.flatMap(([ask, answer], index) => {
      const at = START - (rounds.length - index) * 2 * MINUTE;
      return [owner(ask, at), himawari(answer, at + MINUTE)];
    }),
    owner(lastMessage(question, arm), START),
  ];
}

const budget = CAP_USD > 0 ? createEvalBudget({ capUsd: CAP_USD, price: PRICE }) : undefined;

async function ask(messages: Message[]): Promise<AssistantMessage> {
  if (!budget)
    throw new Error("EVAL_CONFIRM_COST_REQUIRED 设 EVAL_CONFIRM_COST 作为这次最多花的美元数");
  const context = {
    systemPrompt: withFactorySoul(
      [CHAT_IDENTITY, CHAT_TURN_MATERIAL_RULES, CHAT_TASK_BOUNDARY]
        .map((entry) => entry.text)
        .join("\n\n"),
    ),
    tools,
    messages,
  };
  const admission = budget.admit({
    requestBytes: Buffer.byteLength(JSON.stringify(context)),
    maxOutputTokens: MAX_TOKENS,
  });
  const reply = await completeSimple(model, context, {
    apiKey: API_KEY,
    maxTokens: MAX_TOKENS,
  }).catch((error: unknown) => {
    admission.settle();
    throw error;
  });
  admission.settle(reply.usage);
  if (reply.stopReason === "error" || reply.stopReason === "aborted")
    throw new Error(`EVAL_MODEL_FAILED ${reply.errorMessage ?? reply.stopReason}`);
  return reply;
}

describe.skipIf(!(CAP_USD > 0))(
  "[I-261223-y4bh] 用户只回一句短话时，接的是上一条回答最后那个问题",
  () => {
    it("每道题在不同的上下文里各跑几次，看下一步查的是哪一件", async () => {
      setGlobalDispatcher(new EnvHttpProxyAgent());
      const questions = (
        JSON.parse(readFileSync(QUESTIONS_FILE, "utf8")) as { questions: ShortReplyQuestion[] }
      ).questions;
      const rows: {
        readonly id: string;
        readonly arm: (typeof ARMS)[number];
        readonly run: number;
        readonly outcome: ReturnType<typeof scoreShortReply>;
        readonly queries: readonly string[];
        readonly answer: string;
      }[] = [];
      try {
        for (const question of questions)
          for (const arm of chosenArms(question.id))
            for (let run = 1; run <= RUNS; run++) {
              const reply = await ask(conversation(question, arm));
              const answer = reply.content.flatMap((block) =>
                block.type === "text" ? [block.text] : [],
              );
              const queries = reply.content.flatMap((block) =>
                block.type === "toolCall" ? [JSON.stringify(block.arguments)] : [],
              );
              const outcome = scoreShortReply(question, queries);
              rows.push({ id: question.id, arm, run, outcome, queries, answer: answer.join("\n") });
              console.log(`SHORT_REPLY_EVAL ${question.id} ${arm} #${run} ${outcome}`);
            }
      } finally {
        const totals = Object.fromEntries(
          ARMS.map((arm) => rows.filter((row) => row.arm === arm))
            .filter((ofArm) => ofArm.length > 0)
            .map((ofArm) => [
              ofArm[0]?.arm,
              { right: ofArm.filter((row) => row.outcome === "right").length, of: ofArm.length },
            ]),
        );
        mkdirSync(OUTPUT_DIRECTORY, { recursive: true });
        const file = path.join(
          OUTPUT_DIRECTORY,
          `run-${new Date().toISOString().replace(/[:.]/gu, "-")}.json`,
        );
        writeFileSync(
          file,
          `${JSON.stringify({ model: MODEL_ID, runs: RUNS, totals, spentUsd: budget?.spentUsd ?? 0, rows }, null, 1)}\n`,
        );
        console.log(
          `SHORT_REPLY_EVAL_TOTAL ${JSON.stringify(totals)} spentUsd=${(budget?.spentUsd ?? 0).toFixed(4)} file=${file}`,
        );
      }
      if (rows.length === 0) throw new Error("EVAL_NO_QUESTIONS");
      expect(
        rows.filter((row) => row.outcome !== "right").map((row) => `${row.id}/${row.arm}`),
      ).toEqual([]);
    });
  },
);
