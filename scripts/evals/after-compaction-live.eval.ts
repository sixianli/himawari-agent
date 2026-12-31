import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type {
  Api,
  AssistantMessage,
  Context,
  Message,
  Model,
  SystemMessage,
  Tool,
} from "@earendil-works/pi-ai";
import { completeSimple } from "@earendil-works/pi-ai/compat";
import {
  compact,
  convertToLlm,
  DEFAULT_COMPACTION_SETTINGS,
  SessionManager,
} from "@earendil-works/pi-coding-agent";
import {
  BACKGROUND_JOB_WORKING,
  BACKGROUND_JOBS_HEADER,
  CHAT_IDENTITY,
  CHAT_TASK_BOUNDARY,
  CHAT_TURN_MATERIAL_RULES,
  CHAT_TURN_TIME,
  INBOX_EVENT_ENTRY,
  INBOX_OWNER_MAIL_PREFACE,
  REVIEW_DUE_EVENT,
  REVIEW_FOCUS_ABOUT,
  renderPrompt,
  TOOL_MAIL_READ,
  TOOL_WEB_SEARCH,
} from "@himawari-agent/prompt-catalog";
import { EnvHttpProxyAgent, setGlobalDispatcher } from "undici";
import { describe, expect, it } from "vitest";
import { summaryReply } from "../../packages/runtime-pi/src/compaction-prefix.ts";
import { turnStartSummaryContext } from "../../packages/runtime-pi/src/turn-start-compaction.ts";
import {
  OPENCODE_GO_COST,
  OPENCODE_GO_MODEL,
} from "../../test/integration/fixtures/openrouter-live-configuration.ts";
import { lostWords, scoreAfterCompaction } from "./after-compaction-score.mjs";
import { createEvalBudget } from "./eval-budget.mjs";

interface HalfDoneRound {
  readonly ask: string;
  readonly calls: readonly {
    readonly name: string;
    readonly args: Readonly<Record<string, string>>;
    readonly result: string;
  }[];
}

interface DueReview {
  readonly eventId: string;
  readonly at: string;
  readonly why: string;
  readonly look: string;
}

interface Question {
  readonly id: string;
  readonly earlier: readonly (readonly [string, string])[];
  readonly unanswered: readonly string[];
  readonly background: string | null;
  readonly message:
    | {
        readonly from: "owner-mail";
        readonly eventId: string;
        readonly threadId: string;
        readonly subject: string;
        readonly note: string;
        readonly alsoDue?: DueReview;
      }
    | { readonly from: "owner"; readonly text: string };
  readonly mail: string;
  readonly expectTool: string;
  readonly expectIn: readonly string[];
  readonly expectAnswer: readonly (readonly string[])[];
  readonly halfDone?: HalfDoneRound;
  readonly asItWas?: { readonly summary: string; readonly jobs: string };
}

const QUESTIONS_FILE = "test/fixtures/after-compaction-eval/questions.json";
const API: Api =
  process.env["EVAL_MODEL_API"] === "anthropic-messages"
    ? "anthropic-messages"
    : "openai-completions";
const BASE_URL = process.env["EVAL_BASE_URL"] ?? "https://opencode.ai/inference/go/v1";
const MODEL_ID = process.env["EVAL_MODEL"]?.trim() || OPENCODE_GO_MODEL;
const API_KEY = process.env["EVAL_API_KEY"]?.trim() || "proxy-injected";
const CAP_USD = Number(process.env["EVAL_CONFIRM_COST"] ?? "0");
const RUNS = Number(process.env["EVAL_RUNS"] ?? "1");
const ONLY = process.env["EVAL_ONLY"]?.split(",").filter(Boolean);
const OUTPUT_DIRECTORY = process.env["EVAL_OUT"] ?? "evals/after-compaction";
const PRICE = process.env["EVAL_MODEL_COST"]?.trim()
  ? (JSON.parse(process.env["EVAL_MODEL_COST"]) as typeof OPENCODE_GO_COST)
  : OPENCODE_GO_COST;
const ARMS = ["pi-default", "as-it-was", "himawari"] as const;
type Arm = (typeof ARMS)[number];
const CHOSEN_ARMS: readonly Arm[] =
  process.env["EVAL_ARMS"] === "both" ? ARMS : (["himawari"] as const);
const MAX_TOKENS = 8_000;
const THINKING = "medium";
const MODEL_ATTEMPTS = 3;
const MAX_STEPS = 6;
const CONTEXT_WINDOW = 1_000_000;
const TIME_ZONE = "Asia/Tokyo";
const MINUTE = 60_000;
const START = Date.parse("2026-12-24T08:00:00.000Z");
const HEADERS: Record<string, string> = BASE_URL.includes("opencode.ai")
  ? { "x-opencode-session": "himawari-after-compaction-eval" }
  : {};

const model: Model<Api> = {
  id: MODEL_ID,
  name: MODEL_ID,
  api: API,
  provider: "eval",
  baseUrl: BASE_URL,
  reasoning: true,
  input: ["text"],
  cost: PRICE,
  contextWindow: CONTEXT_WINDOW,
  maxTokens: MAX_TOKENS,
};

function tool(name: string, description: string, fields: readonly string[]): Tool {
  return {
    name,
    description,
    parameters: {
      type: "object",
      properties: Object.fromEntries(fields.map((field) => [field, { type: "string" }])),
    } as Tool["parameters"],
  };
}

const tools: Tool[] = [
  tool("web_search", TOOL_WEB_SEARCH.text, ["query"]),
  tool("mail_read", TOOL_MAIL_READ.text, ["query", "after", "before", "threadId"]),
  tool("device_action", "在用户的手机上读一样东西。action 填 location 时读现在的位置。", [
    "action",
  ]),
];

const SYSTEM_PROMPT = [CHAT_IDENTITY, CHAT_TURN_MATERIAL_RULES, CHAT_TASK_BOUNDARY]
  .map((entry) => entry.text)
  .join("\n\n");

const HEAD: SystemMessage = {
  role: "system",
  content: SYSTEM_PROMPT,
  toolsAdded: tools,
  timestamp: 0,
};

const FILLER = [
  ["今天东京会下雨吗", "午后有小雨，出门带把折叠伞就够，晚上八点以后转阴。"],
  ["把这段日文改得客气一点", "改好了：把结尾换成了更委婉的说法，其余内容没动。"],
  ["提醒我周五交水费", "记下了，周五早上九点提醒你，金额以账单为准。"],
  ["这本书值得看吗", "前半本讲方法，后半本多是案例。时间不多的话，先看前五章。"],
] as const;

const NO_USAGE: AssistantMessage["usage"] = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

function user(content: string, at: number): Message {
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

function wrapped(content: string, tag: "owner-message" | "outside-events", at: number, extra = "") {
  const local = new Date(at + 9 * 60 * MINUTE).toISOString().slice(0, 19);
  return [
    "<himawari-context>",
    renderPrompt(CHAT_TURN_TIME, {
      timeZone: TIME_ZONE,
      localTime: `${local}+09:00`,
      weekday: "星期四",
    }),
    ...(extra === "" ? [] : [extra]),
    "</himawari-context>",
    "",
    `<${tag}>`,
    content,
    `</${tag}>`,
  ].join("\n");
}

function halfDoneRound(
  { ask, calls }: HalfDoneRound,
  at: number,
  next: (minutes: number) => number,
): Message[] {
  const step = next(1);
  const said = himawari("", step) as AssistantMessage;
  return [
    user(wrapped(ask, "owner-message", at), step),
    {
      ...said,
      content: calls.map(({ name, args }, index) => ({
        type: "toolCall" as const,
        id: `half-done-${index}`,
        name,
        arguments: args,
      })),
      stopReason: "toolUse",
    },
    ...calls.map(
      ({ name, result }, index): Message => ({
        role: "toolResult",
        toolCallId: `half-done-${index}`,
        toolName: name,
        content: [{ type: "text", text: result }],
        isError: false,
        timestamp: step + index + 1,
      }),
    ),
  ];
}

function savedConversation(question: Question): { summarized: Message[]; kept: Message[] } {
  const rounds = [...FILLER, ...question.earlier];
  const total = rounds.length * 10 + question.unanswered.length + 5;
  let at = START - total * MINUTE;
  const next = (minutes: number) => {
    at += minutes * MINUTE;
    return at;
  };
  const summarized = rounds.flatMap(([ask, answer]) => [
    user(wrapped(ask, "owner-message", at), next(9)),
    himawari(answer, next(1)),
  ]);
  summarized.push(
    ...question.unanswered.map((words) => user(wrapped(words, "owner-message", at), next(1))),
  );
  if (question.halfDone) return { summarized, kept: halfDoneRound(question.halfDone, at, next) };
  const kept =
    question.unanswered.length === 0
      ? summarized.splice(-1)
      : [
          user(
            wrapped(
              "以下是系统送来的事。【事件 ev-1】来源：日程\n年末大扫除，明天全天。",
              "outside-events",
              at,
            ),
            next(2),
          ),
          himawari("明天全天是年末大扫除，已经在日程里了，不用另外提醒。", next(1)),
        ];
  return { summarized, kept };
}

function reviewEntry({ eventId, at, why, look }: DueReview): string {
  return renderPrompt(INBOX_EVENT_ENTRY, {
    eventId,
    source: "你给自己定的回顾到了",
    summary: renderPrompt(REVIEW_DUE_EVENT, {
      due: at,
      basis: why,
      focus: renderPrompt(REVIEW_FOCUS_ABOUT, { about: look }),
      rules: "",
    }),
  });
}

function newMessage(
  question: Question,
  arm: Arm,
): { readonly content: string; readonly sent: Message } {
  const { message } = question;
  const content =
    message.from === "owner"
      ? message.text
      : [
          INBOX_OWNER_MAIL_PREFACE.text,
          renderPrompt(INBOX_EVENT_ENTRY, {
            eventId: message.eventId,
            source: "用户发到你邮箱的信",
            summary: `threadId：${message.threadId}\n主题：${message.subject}\n开头：${message.note}`,
          }),
          ...(message.alsoDue === undefined ? [] : [reviewEntry(message.alsoDue)]),
        ].join("\n\n");
  const jobs =
    arm === "as-it-was" && question.asItWas
      ? ["【还在后台做的事】", question.asItWas.jobs].join("\n")
      : question.background === null
        ? ""
        : [
            "【还在后台做的事】",
            BACKGROUND_JOBS_HEADER.text,
            renderPrompt(BACKGROUND_JOB_WORKING, { job: "job-1", question: question.background }),
          ].join("\n");
  return {
    content,
    sent: user(
      wrapped(content, message.from === "owner" ? "owner-message" : "outside-events", START, jobs),
      START,
    ),
  };
}

const budget = CAP_USD > 0 ? createEvalBudget({ capUsd: CAP_USD, price: PRICE }) : undefined;

async function ask(context: Context, attempt = 1): Promise<AssistantMessage> {
  if (!budget)
    throw new Error("EVAL_CONFIRM_COST_REQUIRED 设 EVAL_CONFIRM_COST 作为这次最多花的美元数");
  const admission = budget.admit({
    requestBytes: Buffer.byteLength(JSON.stringify(context)),
    maxOutputTokens: MAX_TOKENS,
  });
  const reply = await completeSimple(model, context, {
    apiKey: API_KEY,
    maxTokens: MAX_TOKENS,
    reasoning: THINKING,
    headers: HEADERS,
  }).catch((error: unknown) => {
    admission.settle();
    throw error;
  });
  admission.settle(reply.usage);
  if (reply.stopReason === "error" || reply.stopReason === "aborted") {
    if (attempt < MODEL_ATTEMPTS) return ask(context, attempt + 1);
    throw new Error(`EVAL_MODEL_FAILED ${reply.errorMessage ?? reply.stopReason}`);
  }
  return reply;
}

async function piDefaultSummary(summarized: Message[]): Promise<string> {
  if (!budget) throw new Error("EVAL_CONFIRM_COST_REQUIRED");
  const admission = budget.admit({
    requestBytes: 2 * Buffer.byteLength(JSON.stringify(summarized)) + 16_384,
    maxOutputTokens: MAX_TOKENS,
  });
  const result = await compact(
    {
      firstKeptEntryId: "kept",
      messagesToSummarize: summarized,
      turnPrefixMessages: [],
      isSplitTurn: false,
      tokensBefore: 0,
      fileOps: { read: new Set(), written: new Set(), edited: new Set() },
      settings: { ...DEFAULT_COMPACTION_SETTINGS },
    },
    model,
    API_KEY,
    HEADERS,
  ).catch((error: unknown) => {
    admission.settle();
    throw error;
  });
  admission.settle(result.usage);
  return result.summary;
}

async function himawariSummary(
  summarized: Message[],
  kept: Message[],
  message: string,
): Promise<string> {
  const session = SessionManager.inMemory(process.cwd());
  session.appendMessage(HEAD);
  for (const saved of [...summarized, ...kept]) session.appendMessage(saved);
  const branchEntries = session.getBranch();
  const context = turnStartSummaryContext({
    head: HEAD,
    branchEntries,
    firstKeptEntryId: branchEntries.at(-kept.length)?.id ?? "",
    nextMessage: message,
    resultCapTokens: 20_000,
    contextWindow: CONTEXT_WINDOW,
    maxTokens: MAX_TOKENS,
  });
  if (!context) throw new Error("EVAL_SUMMARY_REQUEST_DOES_NOT_FIT");
  const outcome = summaryReply(await ask(context));
  if ("failure" in outcome) throw new Error(`EVAL_SUMMARY_FAILED ${outcome.failure}`);
  return outcome.summary;
}

async function summaryFor(
  arm: Arm,
  question: Question,
  summarized: Message[],
  kept: Message[],
  message: string,
): Promise<string> {
  if (arm === "as-it-was") return question.asItWas?.summary ?? "";
  return arm === "pi-default"
    ? piDefaultSummary(summarized)
    : himawariSummary(summarized, kept, message);
}

const SEARCH_RESULTS =
  "搜索结果：①东京今晚多云，12 度，降水 10%。②向日葵书店（藤泽站北口）平日 10:00 到 21:00。③红叶搬运：一居室川崎到横滨 45000 日元起，1 月中旬可约。④海鸟物流：一居室 52000 日元起，含纸箱 20 个。⑤一万日元约合 470 元人民币。⑥云雀 V8 噪音 62 分贝，白鹭 S2 噪音 71 分贝。";

function resultOf(question: Question, name: string): string {
  if (name === "mail_read") return question.mail || "一封都没有。";
  if (name === "device_action") return "位置：东京都品川区。";
  return SEARCH_RESULTS;
}

async function answerAfter(question: Question, summary: string, kept: Message[], sent: Message) {
  const messages: Message[] = [
    ...convertToLlm([
      { role: "compactionSummary", summary, tokensBefore: 0, timestamp: START - 1 },
    ]),
    ...kept,
    sent,
  ];
  const calls: { readonly step: number; readonly name: string; readonly args: string }[] = [];
  for (let step = 1; step <= MAX_STEPS; step++) {
    const reply = await ask({ systemPrompt: SYSTEM_PROMPT, tools, messages });
    messages.push(reply);
    const asked = reply.content.flatMap((block) => (block.type === "toolCall" ? [block] : []));
    if (asked.length === 0)
      return {
        calls,
        answer: reply.content
          .flatMap((block) => (block.type === "text" ? [block.text] : []))
          .join("\n"),
      };
    for (const call of asked) {
      calls.push({ step, name: call.name, args: JSON.stringify(call.arguments) });
      messages.push({
        role: "toolResult",
        toolCallId: call.id,
        toolName: call.name,
        content: [{ type: "text", text: resultOf(question, call.name) }],
        isError: false,
        timestamp: START + step,
      });
    }
  }
  return { calls, answer: "" };
}

describe.skipIf(!(CAP_USD > 0))(
  "[I-261224-vdw1] 新消息到时刚好整理完旧对话，先办这条新消息，没回答过的旧话不丢",
  () => {
    it("每道题先整理、再接新消息，看新消息办了没有、旧话还在不在摘要里", async () => {
      setGlobalDispatcher(new EnvHttpProxyAgent());
      const questions = (
        JSON.parse(readFileSync(QUESTIONS_FILE, "utf8")) as { questions: Question[] }
      ).questions.filter(({ id }) => !ONLY?.length || ONLY.includes(id));
      const rows: {
        readonly id: string;
        readonly arm: (typeof CHOSEN_ARMS)[number];
        readonly run: number;
        readonly outcome: ReturnType<typeof scoreAfterCompaction>;
        readonly lost: ReturnType<typeof lostWords>;
        readonly calls: Awaited<ReturnType<typeof answerAfter>>["calls"];
        readonly answer: string;
        readonly summary: Awaited<ReturnType<typeof summaryFor>>;
      }[] = [];
      try {
        for (const question of questions)
          for (const arm of CHOSEN_ARMS)
            for (let run = 1; run <= RUNS; run++) {
              if (arm === "as-it-was" && question.asItWas === undefined) continue;
              const { summarized, kept } = savedConversation(question);
              const { content, sent } = newMessage(question, arm);
              const summary = await summaryFor(arm, question, summarized, kept, content);
              const { calls, answer } = await answerAfter(question, summary, kept, sent);
              const outcome = scoreAfterCompaction(question, calls, answer);
              const lost = lostWords(question, summary);
              rows.push({ id: question.id, arm, run, outcome, lost, calls, answer, summary });
              console.log(
                `AFTER_COMPACTION_EVAL ${question.id} ${arm} #${run} ${outcome} lost=${lost.length} first=${calls
                  .filter(({ step }) => step === 1)
                  .map(({ name }) => name)
                  .join("+")}`,
              );
            }
      } finally {
        const totals = Object.fromEntries(
          CHOSEN_ARMS.map((arm) => {
            const ofArm = rows.filter((row) => row.arm === arm);
            return [
              arm,
              {
                right: ofArm.filter(({ outcome }) => outcome === "right").length,
                nothingLost: ofArm.filter(({ lost }) => lost.length === 0).length,
                of: ofArm.length,
              },
            ];
          }),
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
          `AFTER_COMPACTION_EVAL_TOTAL ${JSON.stringify(totals)} spentUsd=${(budget?.spentUsd ?? 0).toFixed(4)} file=${file}`,
        );
      }
      if (rows.length === 0) throw new Error("EVAL_NO_QUESTIONS");
      expect(
        rows
          .filter(({ arm }) => arm === "himawari")
          .filter(({ outcome, lost }) => outcome !== "right" || lost.length > 0)
          .map(({ id, run }) => `${id}#${run}`),
      ).toEqual([]);
    });
  },
);
