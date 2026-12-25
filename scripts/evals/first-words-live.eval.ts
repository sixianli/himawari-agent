import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ownerMessagesPrompt } from "@himawari-agent/application";
import {
  CHAT_IDENTITY,
  CHAT_TURN_MATERIAL_RULES,
  TOOL_WEB_SEARCH,
} from "@himawari-agent/prompt-catalog";
import { EnvHttpProxyAgent, setGlobalDispatcher } from "undici";
import { describe, expect, it } from "vitest";
import { mailReadDescriptor } from "../../apps/agent-service/src/production-mail-read.ts";
import { managedTaskDescriptors } from "../../apps/agent-service/src/production-managed-tasks.ts";
import { reminderToolDescriptors } from "../../apps/agent-service/src/production-reminder-writer.ts";
import { createEvalBudget, type EvalPrice } from "./eval-budget.mjs";
import {
  type FirstReply,
  type FirstWordsQuestion,
  firstReplyFrom,
  scoreFirstWords,
  summarizeFirstWords,
} from "./first-words-score.mjs";

const GATEWAY = process.env["EVAL_BASE_URL"] ?? "https://opencode.ai/inference/go/anthropic/v1";
const MODEL = process.env["EVAL_JUDGE_MODEL"]?.trim() || process.env["EVAL_MODEL"]?.trim() || "";
const API_KEY = process.env["EVAL_JUDGE_API_KEY"]?.trim() || "proxy-injected";
const RUNS = Math.max(1, Number(process.env["EVAL_RUNS"] ?? "3"));
const CAP_USD = Number(process.env["EVAL_CONFIRM_COST"] ?? "0");
const OUTPUT_DIRECTORY = process.env["EVAL_OUT"] ?? ".ci-output/first-words";
const ONLY = (process.env["EVAL_ONLY"] ?? "").split(",").filter(Boolean);
const MAX_TOKENS = 24_000;
const HISTORY_ROUNDS = 900;
const SILENT_ROUNDS = 40;
const REQUEST_TIMEOUT_MS = 240_000;
const START_MAKING =
  "- 用户要你做一样东西（网页、小游戏、文档、代码）时也先开口：听懂要做什么，就用一句话说你准备做成什么样，马上动手。不要在开口前把内容或代码整份想好，细节放到动手时再定，因为你想的时候用户什么都看不到。";
const ARMS = [
  { arm: "off", effort: "off", kinds: ["lookup", "chat", "hard", "make"] },
  { arm: "low", effort: "low", kinds: ["lookup", "chat", "hard", "make"] },
  { arm: "low-silent-past", effort: "low", kinds: ["lookup"], silentPast: true },
  { arm: "low-start-making", effort: "low", kinds: ["lookup", "hard", "make"], rule: START_MAKING },
] as const satisfies readonly Arm[];
const SWITCHES = [
  { effort: "low", say: "明天横滨要不要带伞？" },
  { effort: "low", say: null },
  { effort: "off", say: "那后天呢？" },
  { effort: "low", say: null },
  { effort: "off", say: "31 乘 7 是多少？直接答数。" },
  { effort: "off", say: "再加 5 呢？" },
  { effort: "low", say: "再减 9 呢？" },
] as const;

type Effort = "off" | "low";

interface Arm {
  readonly arm: string;
  readonly effort: Effort;
  readonly kinds: readonly FirstWordsQuestion["kind"][];
  readonly silentPast?: boolean;
  readonly rule?: string;
}

interface Message {
  readonly role: "user" | "assistant";
  readonly content: unknown;
}

const { questions } = JSON.parse(
  readFileSync("test/fixtures/first-words-eval/questions.json", "utf8"),
) as { questions: readonly FirstWordsQuestion[] };

const tools = [
  ...reminderToolDescriptors(),
  ...managedTaskDescriptors(),
  mailReadDescriptor(),
  {
    name: "web_search",
    description: TOOL_WEB_SEARCH.text,
    parameters: {
      type: "object",
      properties: { query: { type: "string" } },
      required: ["query"],
    },
  },
  {
    name: "write",
    description: "在用户的电脑里写一个文件，已有同名文件就整份换掉。",
    parameters: {
      type: "object",
      properties: { path: { type: "string" }, content: { type: "string" } },
      required: ["path", "content"],
    },
  },
].map(({ name, description, parameters }) => ({ name, description, input_schema: parameters }));

const PAST = [
  ["把这段日文改得客气一点", "改好了：结尾换成了更委婉的说法，其余内容没动。"],
  ["附近有什么适合一个人吃的晚饭", "车站南口有一家定食店，烤鱼套餐评价最好，九点前都能点单。"],
  ["这本书值得看吗", "前半本讲方法，后半本多是案例。时间不多的话，先看前五章。"],
  ["帮我想个周末去处", "天气好就去海边走走，下雨就去美术馆，两处都在一小时车程内。"],
] as const;

function past(nonce: string): Message[] {
  return Array.from({ length: HISTORY_ROUNDS }, (_, index) => {
    const [ask, answer] = PAST[index % PAST.length] as (typeof PAST)[number];
    return [
      { role: "user" as const, content: `${ask}（${nonce}，第 ${index + 1} 次）` },
      { role: "assistant" as const, content: [{ type: "text", text: answer }] },
    ];
  }).flat();
}

const SILENT_LOOKUPS = [
  ["今天横滨天气怎么样", "横滨 天气", "横滨今天多云，最高 11 度。"],
  ["周日的球赛几点开始", "周日 球赛 时间", "周日下午两点开球。"],
  ["那家店几点关门", "定食店 营业时间", "晚上九点半关门，九点最后点单。"],
] as const;

function silentPast(nonce: string): Message[] {
  return Array.from({ length: SILENT_ROUNDS }, (_, index) => {
    const [ask, query, answer] = SILENT_LOOKUPS[
      index % SILENT_LOOKUPS.length
    ] as (typeof SILENT_LOOKUPS)[number];
    const id = `call_${nonce}_${index}`;
    return [
      said(`${ask}（第 ${index + 1} 次）`),
      { role: "assistant" as const, content: [toolUse(id, query)] },
      {
        role: "user" as const,
        content: [{ type: "tool_result", tool_use_id: id, content: answer }],
      },
      { role: "assistant" as const, content: [{ type: "text", text: answer }] },
    ];
  }).flat();
}

function toolUse(id: string, query: string) {
  return { type: "tool_use", id, name: "web_search", input: { query } };
}

function said(text: string): Message {
  return {
    role: "user",
    content: [
      "<himawari-context>",
      "现在是 2026-12-26T09:00:00+09:00（星期六，Asia/Tokyo）。",
      "</himawari-context>",
      "",
      ownerMessagesPrompt([{ id: "message:eval-said", text }]),
    ].join("\n"),
  };
}

function toolResultsFor(message: Message | undefined) {
  if (message?.role !== "assistant" || !Array.isArray(message.content)) return [];
  return message.content.flatMap(({ type, id }: { type: string; id?: string }) =>
    type === "tool_use"
      ? [{ type: "tool_result", tool_use_id: id, content: "26 日小雨，27 日晴，28 日多云。" }]
      : [],
  );
}

function modelPrice(): EvalPrice {
  const raw = process.env["EVAL_JUDGE_MODEL_COST"] || process.env["EVAL_MODEL_COST"] || "null";
  const price = JSON.parse(raw) as EvalPrice | null;
  if (!price) throw new Error("EVAL_MODEL_COST_REQUIRED");
  return price;
}

const budget = CAP_USD > 0 ? createEvalBudget({ capUsd: CAP_USD, price: modelPrice() }) : undefined;

const THINKING = {
  off: { thinking: { type: "disabled" } },
  low: { thinking: { type: "adaptive" }, output_config: { effort: "low" } },
} as const;

async function reply(
  messages: readonly Message[],
  effort: Effort,
  session: string,
  rule = "",
): Promise<FirstReply> {
  if (!budget) throw new Error("EVAL_CONFIRM_COST_REQUIRED");
  const body = JSON.stringify({
    model: MODEL,
    max_tokens: MAX_TOKENS,
    stream: true,
    ...THINKING[effort],
    system: [CHAT_IDENTITY.text, CHAT_TURN_MATERIAL_RULES.text, rule].filter(Boolean).join("\n\n"),
    tools,
    messages,
  });
  const admission = budget.admit({
    requestBytes: Math.ceil(Buffer.byteLength(body) / 2),
    maxOutputTokens: MAX_TOKENS,
  });
  const startedAt = performance.now();
  const response = await fetch(`${GATEWAY}/messages`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": API_KEY,
      "anthropic-version": "2023-06-01",
      "x-opencode-session": session,
    },
    body,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  }).catch((error: unknown) => {
    admission.settle();
    throw error;
  });
  if (!response.ok || !response.body) {
    admission.settle({ input: 0, output: 0 });
    throw new Error(`EVAL_GATEWAY_${response.status} ${(await response.text()).slice(0, 300)}`);
  }
  const seen = await firstReplyFrom(response.body, () => performance.now() - startedAt);
  admission.settle(seen.usage);
  return seen;
}

describe.skipIf(!(CAP_USD > 0))("多久说出第一句、要查东西时有没有先开口（真实模型）", () => {
  it("同一段长历史下，比关闭思考、低档、历史里全是闷头查、加一句先动手的规则，再看来回换档时缓存还在不在", async () => {
    setGlobalDispatcher(new EnvHttpProxyAgent());
    const picked = questions.filter(({ id }) => ONLY.length === 0 || ONLY.includes(id));
    const outcomes: Record<string, unknown>[] = [];
    const switches: Record<string, unknown>[] = [];
    const save = () => {
      mkdirSync(OUTPUT_DIRECTORY, { recursive: true });
      const rows = outcomes as unknown as Parameters<typeof summarizeFirstWords>[0];
      writeFileSync(
        path.join(OUTPUT_DIRECTORY, "first-words.json"),
        `${JSON.stringify({ model: MODEL, runs: RUNS, spentUsd: budget?.spentUsd, summary: summarizeFirstWords(rows), switches, outcomes }, null, 1)}\n`,
      );
    };
    const answerAll = async (tried: Arm) => {
      const session = `himawari-first-words-${tried.arm}-${randomUUID()}`;
      const nonce = session.slice(-8);
      const history = [...past(nonce), ...(tried.silentPast ? silentPast(nonce) : [])];
      for (let run = 1; run <= RUNS; run += 1)
        for (const question of picked.filter(({ kind }) => tried.kinds.includes(kind))) {
          const seen = await reply(
            [...history, said(question.said)],
            tried.effort,
            session,
            tried.rule,
          );
          const scored = scoreFirstWords(question, seen);
          outcomes.push({
            id: question.id,
            kind: question.kind,
            arm: tried.arm,
            run,
            ...scored,
            ...seen,
          });
          console.log(
            `FIRST_WORDS ${question.id} ${tried.arm} #${run} 首字 ${seen.firstTextMs} 毫秒，想了 ${seen.thoughtCharacters} 字，${scored.ok ? "对" : `不对：${scored.reasons.join("、")}`}`,
          );
          save();
        }
    };
    const switchBack = async () => {
      const session = `himawari-first-words-switch-${randomUUID()}`;
      const messages: Message[] = past(session.slice(-8));
      for (const [index, { effort, say }] of SWITCHES.entries()) {
        const results = toolResultsFor(messages.at(-1));
        if (results.length > 0) messages.push({ role: "user", content: results });
        if (say !== null) messages.push(said(say));
        const { usage, content, thoughtCharacters, toolNames } = await reply(
          messages,
          effort,
          session,
        );
        switches.push({ step: index + 1, effort, thoughtCharacters, toolNames, usage });
        console.log(`FIRST_WORDS_SWITCH ${JSON.stringify(switches.at(-1))}`);
        messages.push({ role: "assistant", content });
        save();
      }
    };
    await switchBack();
    await Promise.all(ARMS.map(answerAll));
    save();
    const asked = ARMS.flatMap(({ kinds }) =>
      picked.filter(({ kind }) => (kinds as readonly string[]).includes(kind)),
    );
    expect(outcomes).toHaveLength(RUNS * asked.length);
  });
});
