import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ownerMessagesPrompt } from "@himawari-agent/application";
import { CHAT_IDENTITY, CHAT_TURN_MATERIAL_RULES } from "@himawari-agent/prompt-catalog";
import { EnvHttpProxyAgent, setGlobalDispatcher } from "undici";
import { describe, expect, it } from "vitest";
import { createEvalBudget, type EvalPrice } from "./eval-budget.mjs";

const GATEWAY = process.env["OPENING_GATEWAY"] ?? "https://opencode.ai/inference/go/anthropic/v1";
const API_KEY = process.env["EVAL_JUDGE_API_KEY"]?.trim() ?? "";
const CAP_USD = Number(process.env["EVAL_CONFIRM_COST"] ?? "0");
const OUTPUT_DIRECTORY = process.env["EVAL_OUT"] ?? ".ci-output/opening-speed";
const STAGES = (process.env["EVAL_ONLY"] ?? "alone,overlap,cancel,cap").split(",");
const RUNS = Math.max(1, Number(process.env["EVAL_RUNS"] ?? "1"));
const HISTORY_CHARACTERS = Number(process.env["OPENING_HISTORY_CHARACTERS"] ?? "140000");
const FLASH = "deepseek-v4.1-flash";
const FAST = "deepseek-v4.1-flash-fast";
const CUT_AFTER_MS = 6_000;
const LATE_CUT_AFTER_MS = 20_000;
const SMALL_TALK = [
  "我有点累，今晚想随便吃点，给我一个不用开火的主意。",
  "“お疲れ様です”用中文怎么说比较自然？",
  "房租 12 万 8 千日元，我和室友平分，一人多少？",
  "把“你怎么还没交报告”改得客气一点，直接给我一句。",
  "下雨天在家能做点什么？说一个就行。",
];

interface Seen {
  readonly firstByteMs: number | null;
  readonly firstThoughtMs: number | null;
  readonly firstTextMs: number | null;
  readonly firstToolMs: number | null;
  readonly totalMs: number;
  readonly thought: string;
  readonly thoughtByCut: string;
  readonly thoughtByLateCut: string;
  readonly text: string;
  readonly tools: readonly string[];
  readonly output: number;
  readonly input: number;
  readonly cacheRead: number;
}

type Message = { readonly role: "user" | "assistant"; readonly content: string };

const { questions } = JSON.parse(
  readFileSync("scripts/evals/opening-speed-questions.json", "utf8"),
) as {
  questions: readonly { id: string; said: string; includes: readonly string[] }[];
};

const tools = [
  ["web_search", "在网上搜索。", "query"],
  ["bash", "在用户的电脑里运行一条命令。", "command"],
  ["write", "在用户的电脑里写一个文件，内容放在 content 里，第一行写路径。", "content"],
].map(([name, description, field]) => ({
  name,
  description,
  input_schema: {
    type: "object",
    properties: { [field as string]: { type: "string" } },
    required: [field],
  },
}));

function longHistory(nonce: string): Message[] {
  const text = readdirSync("docs/adr")
    .filter((name) => name.endsWith(".md"))
    .sort()
    .map((name) => readFileSync(path.join("docs/adr", name), "utf8"))
    .join("\n")
    .slice(0, HISTORY_CHARACTERS);
  const pieces = text.match(/[\s\S]{1,1400}/gu) ?? [];
  return pieces.flatMap((piece, index): Message[] => [
    { role: "user", content: `帮我记一下这段（${nonce}，第 ${index + 1} 段）：\n${piece}` },
    { role: "assistant", content: `看过了，第 ${index + 1} 段的要点我记住了。` },
  ]);
}

function said(text: string, tail = ""): Message {
  return {
    role: "user",
    content: [
      "<himawari-context>",
      "现在是 2026-12-29T19:00:00+09:00（星期二，Asia/Tokyo）。",
      ...(tail ? [tail] : []),
      "</himawari-context>",
      "",
      ownerMessagesPrompt([{ id: "message:eval-said", text }]),
    ].join("\n"),
  };
}

const price = JSON.parse(process.env["EVAL_JUDGE_MODEL_COST"] || "null") as EvalPrice | null;
const budget = CAP_USD > 0 && price ? createEvalBudget({ capUsd: CAP_USD, price }) : undefined;

async function ask(
  model: string,
  session: string,
  messages: readonly Message[],
  { thinks = true, maxTokens = 2_000, signal }: AskOptions = {},
): Promise<Seen> {
  if (!budget) throw new Error("EVAL_CONFIRM_COST_REQUIRED");
  const body = JSON.stringify({
    model,
    max_tokens: maxTokens,
    stream: true,
    ...(thinks
      ? { thinking: { type: "adaptive" }, output_config: { effort: "low" } }
      : { thinking: { type: "disabled" } }),
    system: [CHAT_IDENTITY.text, CHAT_TURN_MATERIAL_RULES.text].join("\n\n"),
    tools,
    messages,
  });
  const admission = budget.admit({
    requestBytes: Math.ceil(Buffer.byteLength(body) / 2),
    maxOutputTokens: maxTokens,
  });
  const startedAt = performance.now();
  const elapsed = () => Math.round(performance.now() - startedAt);
  const seen = {
    firstByteMs: null as number | null,
    firstThoughtMs: null as number | null,
    firstTextMs: null as number | null,
    firstToolMs: null as number | null,
    thought: "",
    thoughtByCut: "",
    thoughtByLateCut: "",
    text: "",
    tools: [] as string[],
    output: 0,
    input: 0,
    cacheRead: 0,
  };
  let ended = false;
  try {
    const response = await fetch(`${GATEWAY}/messages`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": API_KEY,
        "anthropic-version": "2023-06-01",
        "x-opencode-session": session,
      },
      body,
      signal: signal ?? AbortSignal.timeout(240_000),
    });
    if (!response.ok || !response.body)
      throw new Error(`EVAL_GATEWAY_${response.status} ${(await response.text()).slice(0, 300)}`);
    const decoder = new TextDecoder();
    let waiting = "";
    for await (const chunk of response.body) {
      seen.firstByteMs ??= elapsed();
      waiting += decoder.decode(chunk, { stream: true });
      const lines = waiting.split("\n");
      waiting = lines.pop() ?? "";
      for (const line of lines) {
        const data = line.startsWith("data:") ? line.slice(5).trim() : "";
        if (data === "" || data === "[DONE]") continue;
        const event = JSON.parse(data);
        if (event.type === "error") throw new Error(`EVAL_STREAM ${data.slice(0, 300)}`);
        const usage = event.message?.usage ?? event.usage;
        if (usage) {
          seen.input = usage.input_tokens ?? seen.input;
          seen.output = usage.output_tokens ?? seen.output;
          seen.cacheRead = usage.cache_read_input_tokens ?? seen.cacheRead;
        }
        if (event.content_block?.type === "tool_use") {
          seen.firstToolMs ??= elapsed();
          seen.tools.push(event.content_block.name);
        }
        if (event.delta?.thinking) {
          seen.firstThoughtMs ??= elapsed();
          seen.thought += event.delta.thinking;
          if (elapsed() <= CUT_AFTER_MS) seen.thoughtByCut = seen.thought;
          if (elapsed() <= LATE_CUT_AFTER_MS) seen.thoughtByLateCut = seen.thought;
        }
        if (event.delta?.text?.trim()) seen.firstTextMs ??= elapsed();
        if (event.delta?.text) seen.text += event.delta.text;
      }
    }
    ended = true;
    return { ...seen, totalMs: elapsed() };
  } finally {
    admission.settle(ended ? seen : undefined);
  }
}

interface AskOptions {
  readonly thinks?: boolean;
  readonly maxTokens?: number;
  readonly signal?: AbortSignal;
}

const outcomes: Record<string, unknown>[] = [];

function keep(stage: string, model: string, what: string, seen: Seen) {
  outcomes.push({ stage, model, what, ...seen });
  mkdirSync(OUTPUT_DIRECTORY, { recursive: true });
  writeFileSync(
    path.join(OUTPUT_DIRECTORY, "opening-speed.json"),
    `${JSON.stringify({ spentUsd: budget?.spentUsd, outcomes }, null, 1)}\n`,
  );
  console.log(
    `OPENING ${stage} ${model} ${what} 首字节 ${seen.firstByteMs} 开始想 ${seen.firstThoughtMs} 首字 ${seen.firstTextMs} 首工具 ${seen.firstToolMs} 共 ${seen.totalMs} 写 ${seen.output} 读缓存 ${seen.cacheRead} 新读 ${seen.input}`,
  );
}

const nonce = randomUUID().slice(0, 8);
const history = longHistory(nonce);
const sessionOf = (model: string) => `himawari-opening-${model}-${nonce}`;
const small = (index: number) => SMALL_TALK[index % SMALL_TALK.length] as string;

async function warm(model: string, thinks: boolean) {
  const what = thinks ? "第一次读（想）" : "第一次读（不想）";
  keep(
    "warm",
    model,
    what,
    await ask(model, sessionOf(model), [...history, said("在吗？")], { thinks }),
  );
}

async function alone(model: string) {
  for (let index = 0; index < 10; index += 1)
    keep(
      "alone",
      model,
      `第 ${index + 1} 次`,
      await ask(model, sessionOf(model), [...history, said(small(index))]),
    );
  for (let index = 0; index < 3; index += 1)
    keep(
      "short",
      model,
      `第 ${index + 1} 次`,
      await ask(model, `${sessionOf(model)}-short`, [said(small(index))]),
    );
}

async function overlap(model: string) {
  const all = await Promise.all(
    [0, 1, 2, 3].map((index) => ask(model, sessionOf(model), [...history, said(small(index))])),
  );
  for (const [index, seen] of all.entries()) keep("overlap", model, `同时第 ${index + 1} 个`, seen);
}

async function afterCancel(model: string) {
  for (let index = 0; index < 4; index += 1) {
    const cut = new AbortController();
    const cancelled = ask(model, sessionOf(model), [...history, said(small(index))], {
      signal: cut.signal,
    }).catch(() => undefined);
    await new Promise((resolve) => setTimeout(resolve, 700));
    cut.abort();
    await cancelled;
    keep(
      "after-cancel",
      model,
      `第 ${index + 1} 次`,
      await ask(model, sessionOf(model), [...history, said(small(index + 1))]),
    );
  }
}

function pickUpFrom(thought: string) {
  return [
    "你已经为这条消息想了几秒，用户还什么都没看到。现在直接开口：能答就答；要动手或要查，就先用一句话说你去做什么，再调工具。",
    ...(thought ? ["下面是你刚才想到一半的内容，接着用，不要复述：", thought] : []),
  ].join("\n");
}

function openingFrom(text: string, thought: string) {
  return [
    "用户问了下面这句，另一个你正在想怎么答，还没想完。",
    `用户的话：${text}`,
    `想到一半的内容：${thought || "（还没有）"}`,
    "请照想到一半的内容，用一句短话告诉用户你在想什么、想到哪一步了。不给答案，不向用户提问，不用工具。还没开始查、还没开始写的，只能说打算去做，不能说正在做或已经做了。",
  ].join("\n");
}

async function capped() {
  for (let run = 0; run < RUNS; run += 1)
    for (const { id, said: text, includes } of questions) {
      const right = (seen: Seen) =>
        includes.every((pattern) => new RegExp(pattern, "su").test(seen.text)) ? "对" : "不对";
      const now = await ask(FLASH, sessionOf(FLASH), [...history, said(text)], {
        maxTokens: 12_000,
      });
      keep("cap", FLASH, `${id} 照现在 ${right(now)}`, now);
      const fast = await ask(FAST, sessionOf(FAST), [...history, said(text)], {
        maxTokens: 12_000,
      });
      keep("cap", FAST, `${id} 换快模型 ${right(fast)}`, fast);
      const again = [...history, said(text, pickUpFrom(now.thoughtByCut))];
      for (const model of [FLASH, FAST]) {
        const seen = await ask(model, sessionOf(model), again, { thinks: false, maxTokens: 6_000 });
        keep("cap", model, `${id} 收住重问 ${right(seen)}`, seen);
      }
      const spokeAt = Math.min(now.firstTextMs ?? now.totalMs, now.firstToolMs ?? now.totalMs);
      if (spokeAt > LATE_CUT_AFTER_MS) {
        const late = [...history, said(text, pickUpFrom(now.thoughtByLateCut))];
        const seen = await ask(FLASH, sessionOf(FLASH), late, { thinks: false, maxTokens: 6_000 });
        keep("cap", FLASH, `${id} 想满 20 秒再收住 ${right(seen)}`, seen);
      }
      const opener = await ask(
        FAST,
        `${sessionOf(FAST)}-opener`,
        [said(openingFrom(text, now.thoughtByCut))],
        { thinks: false, maxTokens: 200 },
      );
      keep("opener", FAST, `${id} 只替它先说一句`, opener);
    }
}

async function halfway() {
  for (let run = 0; run < RUNS; run += 1)
    for (const { id, said: text, includes } of questions) {
      const right = (seen: Seen) =>
        includes.every((pattern) => new RegExp(pattern, "su").test(seen.text)) ? "对" : "不对";
      const whole = await ask(FLASH, sessionOf(FLASH), [...history, said(text)], {
        maxTokens: 12_000,
      });
      keep("half", FLASH, `${id} 想完 ${right(whole)}`, whole);
      const half = whole.thought.slice(0, Math.floor(whole.thought.length / 2));
      const again = [...history, said(text, pickUpFrom(half))];
      if (includes.length > 0)
        for (const model of [FLASH, FAST]) {
          const seen = await ask(model, sessionOf(model), again, {
            thinks: false,
            maxTokens: 6_000,
          });
          keep("half", model, `${id} 只想一半 ${right(seen)}`, seen);
        }
      const opener = await ask(FAST, `${sessionOf(FAST)}-opener`, [said(openingFrom(text, half))], {
        thinks: false,
        maxTokens: 200,
      });
      keep("opener", FAST, `${id} 先说一句：${opener.text}`, opener);
    }
}

describe.skipIf(!budget)("长对话里多久出第一个字，想太久时怎么收住（真实模型，只量数）", () => {
  it("两个模型各走一遍", async () => {
    setGlobalDispatcher(new EnvHttpProxyAgent());
    for (const model of [FLASH, FAST]) {
      await warm(model, true);
      if (STAGES.includes("alone")) await alone(model);
      if (STAGES.includes("overlap")) await overlap(model);
      if (STAGES.includes("cancel")) await afterCancel(model);
    }
    if (STAGES.includes("cap")) {
      for (const model of [FLASH, FAST]) await warm(model, false);
      await capped();
    }
    if (STAGES.includes("half")) await halfway();
    expect(outcomes.length).toBeGreaterThan(0);
  });
});
