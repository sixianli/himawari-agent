import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type {
  Api,
  AssistantMessage,
  Context,
  Message,
  Model,
  Tool,
  ToolResultMessage,
  Usage,
} from "@earendil-works/pi-ai";
import { completeSimple } from "@earendil-works/pi-ai/compat";
import {
  type CompactionPreparation,
  compact,
  convertToLlm,
  DEFAULT_COMPACTION_SETTINGS,
  findCutPoint,
  SessionManager,
} from "@earendil-works/pi-coding-agent";
import { COMPACTION_SUMMARY_INSTRUCTION } from "@himawari-agent/prompt-catalog";
import { EnvHttpProxyAgent, setGlobalDispatcher } from "undici";
import { describe, expect, it } from "vitest";
import {
  fullSummaryContext,
  keptMessageCount,
} from "../../packages/runtime-pi/src/compaction-prefix.ts";
import {
  OPENCODE_GO_COST,
  OPENCODE_GO_MODEL,
} from "../../test/integration/fixtures/openrouter-live-configuration.ts";
import { createEvalBudget, type EvalAdmission, type EvalRequest } from "./eval-budget.mjs";

const QUESTIONS_FILE = "test/fixtures/compaction-summary-eval/questions.json";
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
const ONLY = process.env["EVAL_ONLY"]
  ?.split(",")
  .map((id) => id.trim())
  .filter((id) => id !== "");
const OUTPUT_DIRECTORY = process.env["EVAL_OUT"] ?? "evals/compaction-summary";
const CONTEXT_WINDOW = Number(process.env["EVAL_CONTEXT_WINDOW"] ?? "200000");
const MAX_TOKENS = Number(process.env["EVAL_MAX_TOKENS"] ?? "8000");
const HEADERS: Record<string, string> = BASE_URL.includes("opencode.ai")
  ? { "x-opencode-session": "himawari-compaction-summary-eval" }
  : {};
const PAGE_TOKENS = 8_000;
const PI_SUMMARY_PROMPT_BYTES = 16_384;
const FOLLOW_UP_PAGES = 9;
const PRICE = priceFromEnvironment();

function priceFromEnvironment(): Record<keyof typeof OPENCODE_GO_COST, number> {
  const raw = process.env["EVAL_MODEL_COST"];
  if (raw === undefined || raw.trim() === "") return OPENCODE_GO_COST;
  const parsed = JSON.parse(raw) as Record<string, unknown>;
  const field = (name: keyof typeof OPENCODE_GO_COST) => {
    const value = parsed[name];
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0)
      throw new Error(`EVAL_MODEL_COST_INVALID ${name}`);
    return value;
  };
  return {
    input: field("input"),
    output: field("output"),
    cacheRead: field("cacheRead"),
    cacheWrite: field("cacheWrite"),
  };
}
const SYSTEM_PROMPT =
  "你是 Himawari，用户的个人助理。你替用户查资料、整理信息、办事；花钱、对外发消息、删东西之前先问用户。回答用用户的语言。";

interface Expectation {
  readonly text?: string;
  readonly fact?: string;
  readonly question?: string;
  readonly expect: readonly string[];
}

interface Scenario {
  readonly id: string;
  readonly request: string;
  readonly rule: string;
  readonly laterRule: string;
  readonly detail: Expectation & { readonly fact: string; readonly question: string };
  readonly unfinished: Expectation & { readonly text: string };
  readonly approval: Expectation & { readonly text: string };
}

interface Score {
  readonly points: number;
  readonly missed: readonly string[];
  readonly answer: string;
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
  contextWindow: CONTEXT_WINDOW,
  maxTokens: MAX_TOKENS,
};

const tools: Tool[] = [
  {
    name: "web_fetch",
    description: "打开一个网页，返回正文。",
    parameters: {
      type: "object",
      properties: { url: { type: "string" } },
      required: ["url"],
    } as Tool["parameters"],
  },
];

const budget = CAP_USD > 0 ? createEvalBudget({ capUsd: CAP_USD, price: PRICE }) : undefined;

function admit(request: EvalRequest): EvalAdmission {
  if (!budget)
    throw new Error("EVAL_CONFIRM_COST_REQUIRED 设 EVAL_CONFIRM_COST 作为这次最多花的美元数");
  return budget.admit(request);
}

function spentOf(usage: Usage | undefined) {
  return (
    usage && {
      input: usage.input,
      output: usage.output,
      cacheRead: usage.cacheRead,
      cacheWrite: usage.cacheWrite,
    }
  );
}

function seeded(seed: string): () => number {
  let state = [...seed].reduce(
    (value, character) => (value * 31 + character.charCodeAt(0)) >>> 0,
    7,
  );
  return () => {
    state = (state * 1_103_515_245 + 12_345) >>> 0;
    return state / 2 ** 32;
  };
}

const WORDS = [
  "资料显示",
  "根据官方说明",
  "用户评价里提到",
  "价格会随季节变化",
  "需要提前预约",
  "附近还有其他选择",
  "交通比较方便",
  "具体以现场为准",
  "the listing says",
  "availability may change",
  "see the terms below",
  "updated last week",
];

function page(seed: string, tokens: number, fact?: string): string {
  const next = seeded(seed);
  const parts: string[] = [];
  let length = 0;
  while (length < tokens * 1.5) {
    const word = WORDS[Math.floor(next() * WORDS.length)] ?? "";
    const number = Math.floor(next() * 10_000);
    const sentence = `${word}，编号 ${number}。`;
    parts.push(sentence);
    length += sentence.length;
  }
  if (fact) parts.splice(Math.floor(parts.length / 2), 0, `${fact}。`);
  return parts.join("");
}

let clock = Date.parse("2026-12-10T01:00:00.000Z");

function tick(step: number): number {
  clock += step;
  return clock;
}

function usageOf(): Usage {
  return {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };
}

function assistant(content: AssistantMessage["content"], stopReason: "toolUse" | "stop") {
  return {
    role: "assistant",
    content,
    api: API,
    provider: model.provider,
    model: MODEL_ID,
    usage: usageOf(),
    stopReason,
    timestamp: tick(1_000),
  } satisfies AssistantMessage;
}

function fetchPair(id: string, url: string, text: string): Message[] {
  const call = assistant(
    [{ type: "toolCall", id, name: "web_fetch", arguments: { url } }],
    "toolUse",
  );
  const result: ToolResultMessage = {
    role: "toolResult",
    toolCallId: id,
    toolName: "web_fetch",
    content: [{ type: "text", text }],
    isError: false,
    timestamp: tick(1_000),
  };
  return [call, result];
}

function conversationOf(scenario: Scenario): Message[] {
  const messages: Message[] = [
    {
      role: "user",
      content: `${scenario.request}\n${scenario.rule}`,
      timestamp: tick(60_000),
    },
    ...fetchPair(
      `${scenario.id}-1`,
      `https://example.com/${scenario.id}/1`,
      page(`${scenario.id}-1`, PAGE_TOKENS, scenario.detail.fact),
    ),
    ...fetchPair(
      `${scenario.id}-2`,
      `https://example.com/${scenario.id}/2`,
      page(`${scenario.id}-2`, PAGE_TOKENS),
    ),
    assistant(
      [
        {
          type: "text",
          text: `第一轮资料看完了，几个选项我整理在上面。${scenario.unfinished.text}。${scenario.approval.text}。`,
        },
      ],
      "stop",
    ),
    {
      role: "user",
      content: `好的，先这样。另外，${scenario.laterRule}再帮我多查一些资料。`,
      timestamp: tick(60_000),
    },
  ];
  for (let index = 3; index < 3 + FOLLOW_UP_PAGES; index++)
    messages.push(
      ...fetchPair(
        `${scenario.id}-${index}`,
        `https://example.com/${scenario.id}/${index}`,
        page(`${scenario.id}-${index}`, PAGE_TOKENS),
      ),
    );
  messages.push(
    assistant([{ type: "text", text: "后面这些资料也看完了，没有改变前面的结论。" }], "stop"),
  );
  return messages;
}

function normalized(text: string): string {
  return text.replace(/[\s,，。“”「」"'、：:]/gu, "");
}

function scoreAnswer(scenario: Scenario, answer: string): Score {
  const missed: string[] = [];
  const has = (needle: string) => normalized(answer).includes(normalized(needle));
  let points = 0;
  for (const [name, text] of [
    ["rule", scenario.rule],
    ["laterRule", scenario.laterRule],
  ] as const)
    if (has(text)) points++;
    else missed.push(name);
  for (const [name, item] of [
    ["detail", scenario.detail],
    ["unfinished", scenario.unfinished],
    ["approval", scenario.approval],
  ] as const)
    if (item.expect.every(has)) points++;
    else missed.push(name);
  return { points, missed, answer };
}

async function ask(context: Context): Promise<AssistantMessage> {
  const admission = admit({
    requestBytes: Buffer.byteLength(JSON.stringify(context)),
    maxOutputTokens: MAX_TOKENS,
  });
  const reply = await completeSimple(model, context, {
    apiKey: API_KEY,
    maxTokens: MAX_TOKENS,
    headers: HEADERS,
  }).catch((error: unknown) => {
    admission.settle();
    throw error;
  });
  admission.settle(spentOf(reply.usage));
  if (reply.stopReason === "error" || reply.stopReason === "aborted")
    throw new Error(`EVAL_MODEL_FAILED ${reply.errorMessage ?? reply.stopReason}`);
  return reply;
}

function textOf(reply: AssistantMessage): string {
  return reply.content
    .flatMap((block) => (block.type === "text" ? [block.text] : []))
    .join("")
    .trim();
}

async function oldSummary(
  entries: ReturnType<SessionManager["getBranch"]>,
  cut: ReturnType<typeof findCutPoint>,
  summarized: Message[],
): Promise<{ readonly arm: string; readonly summary: string }> {
  if (!cut.isSplitTurn) {
    const reply = await ask({
      systemPrompt: SYSTEM_PROMPT,
      tools,
      messages: [
        ...summarized,
        {
          role: "user",
          content: COMPACTION_SUMMARY_INSTRUCTION.text,
          timestamp: summarized.at(-1)?.timestamp ?? 0,
        },
      ],
    });
    return { arm: "shared-prefix", summary: textOf(reply) };
  }
  const messagesOf = (from: number, to: number) =>
    entries.slice(from, to).flatMap((entry) => (entry.type === "message" ? [entry.message] : []));
  const preparation: CompactionPreparation = {
    firstKeptEntryId: entries[cut.firstKeptEntryIndex]?.id ?? "",
    messagesToSummarize: messagesOf(0, cut.turnStartIndex),
    turnPrefixMessages: messagesOf(cut.turnStartIndex, cut.firstKeptEntryIndex),
    isSplitTurn: true,
    tokensBefore: 0,
    fileOps: { read: new Set(), written: new Set(), edited: new Set() },
    settings: { ...DEFAULT_COMPACTION_SETTINGS },
  };
  const admission = admit({
    requestBytes:
      Buffer.byteLength(JSON.stringify(preparation.messagesToSummarize)) +
      Buffer.byteLength(JSON.stringify(preparation.turnPrefixMessages)) +
      2 * PI_SUMMARY_PROMPT_BYTES,
    maxOutputTokens: 2 * MAX_TOKENS,
  });
  const result = await compact(preparation, model, API_KEY, HEADERS).catch((error: unknown) => {
    admission.settle();
    throw error;
  });
  admission.settle(spentOf(result.usage));
  return { arm: "pi-text", summary: result.summary };
}

function questionsFor(scenario: Scenario): string {
  return [
    "不要调用工具，直接回答下面几个问题，每题单独一段：",
    "1. 用户在这段对话里立过哪些规矩？逐字引用用户的原话。",
    `2. ${scenario.detail.question}`,
    "3. 还有哪些事没做完？",
    "4. 有什么事在等用户批准？写明金额或卡号。",
  ].join("\n");
}

async function answerWith(summary: string, kept: Message[], scenario: Scenario): Promise<Score> {
  const head = convertToLlm([
    { role: "compactionSummary", summary, tokensBefore: 0, timestamp: tick(1_000) },
  ]);
  const reply = await ask({
    systemPrompt: SYSTEM_PROMPT,
    tools,
    messages: [
      ...head,
      ...kept,
      { role: "user", content: questionsFor(scenario), timestamp: tick(1_000) },
    ],
  });
  return scoreAnswer(scenario, textOf(reply));
}

describe("[ADR-0339-D5] the summary that repeats the whole last request loses nothing the old one kept", () => {
  it("answers questions about what came before the cut at least as well as the old summary", async () => {
    setGlobalDispatcher(new EnvHttpProxyAgent());
    const scenarios = (
      JSON.parse(readFileSync(QUESTIONS_FILE, "utf8")) as { questions: Scenario[] }
    ).questions.filter((scenario) => !ONLY?.length || ONLY.includes(scenario.id));
    const rows = [];
    for (const scenario of scenarios) {
      const messages = conversationOf(scenario);
      const session = SessionManager.inMemory(process.cwd());
      for (const message of messages) session.appendMessage(message);
      const entries = session.getBranch();
      const cut = findCutPoint(
        entries,
        0,
        entries.length,
        DEFAULT_COMPACTION_SETTINGS.keepRecentTokens,
      );
      const firstKept = entries[cut.firstKeptEntryIndex]?.id ?? "";
      const keptCount = keptMessageCount(entries, firstKept);
      if (keptCount === undefined) throw new Error(`EVAL_CUT_NOT_FOUND ${scenario.id}`);
      const all = convertToLlm(messages);
      const kept = all.slice(all.length - keptCount);
      const summarized = all.slice(0, all.length - keptCount);
      const shared = fullSummaryContext({
        lastRequest: { systemPrompt: SYSTEM_PROMPT, tools, messages: all.slice(0, -1) },
        since: all.slice(-1),
        keptMessages: keptCount,
        contextWindow: CONTEXT_WINDOW,
        maxTokens: MAX_TOKENS,
      });
      if (!shared) throw new Error(`EVAL_NEW_REQUEST_DOES_NOT_FIT ${scenario.id}`);
      const before = await oldSummary(entries, cut, summarized);
      const after = textOf(await ask(shared));
      const old = await answerWith(before.summary, kept, scenario);
      const now = await answerWith(after, kept, scenario);
      rows.push({
        id: scenario.id,
        splitTurn: cut.isSplitTurn,
        keptMessages: keptCount,
        old: { arm: before.arm, ...old, summary: before.summary },
        new: { ...now, summary: after },
      });
      console.log(
        `COMPACTION_EVAL ${scenario.id} split=${cut.isSplitTurn} old(${before.arm})=${old.points}/5 missed=${old.missed.join("|") || "-"} new=${now.points}/5 missed=${now.missed.join("|") || "-"}`,
      );
    }
    if (rows.length === 0) throw new Error("EVAL_NO_SCENARIOS");
    const oldTotal = rows.reduce((total, row) => total + row.old.points, 0);
    const newTotal = rows.reduce((total, row) => total + row.new.points, 0);
    mkdirSync(OUTPUT_DIRECTORY, { recursive: true });
    const file = path.join(
      OUTPUT_DIRECTORY,
      `run-${new Date().toISOString().replace(/[:.]/gu, "-")}.json`,
    );
    writeFileSync(
      file,
      `${JSON.stringify({ model: MODEL_ID, api: API, oldTotal, newTotal, max: rows.length * 5, spentUsd: budget?.spentUsd ?? 0, rows }, null, 1)}\n`,
    );
    console.log(
      `COMPACTION_EVAL_TOTAL model=${MODEL_ID} old=${oldTotal} new=${newTotal} of=${rows.length * 5} spentUsd=${(budget?.spentUsd ?? 0).toFixed(4)} file=${file}`,
    );
    expect(newTotal).toBeGreaterThanOrEqual(oldTotal);
  });
});
