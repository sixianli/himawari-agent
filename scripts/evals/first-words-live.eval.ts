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
const FOLDER_FIRST =
  "- 用户要你做一样东西（网页、小游戏、文档、代码）时，第一次回复只做两件小事：用一句话说你准备做成什么样，再用 bash 建好放它的文件夹。内容和代码等文件夹建好以后再想、再写，第一次回复前不设计细节，因为你想的时候用户什么都看不到。";
const REMIND_TO_SPEAK =
  "要先调工具才能答这条消息的话，先用一句短话说你去做什么，再调工具；以前有几轮没说，这次要说。";
const KNOWN_COMPUTER =
  "用户的电脑：主目录 /home/himawari，里面有 games 和 Documents 两个文件夹；装了 node 24 和 python 3.14；网页写好放进 games 就能在手机上打开。";
const ARMS: readonly Arm[] = [
  { arm: "now", kinds: ["lookup", "make"], past: "silent" },
  {
    arm: "start-making",
    kinds: ["lookup", "chat", "hard", "make"],
    past: "silent",
    rule: START_MAKING,
    reminder: REMIND_TO_SPEAK,
  },
  {
    arm: "folder-first",
    kinds: ["lookup", "chat", "hard", "make"],
    past: "silent",
    rule: FOLDER_FIRST,
    reminder: REMIND_TO_SPEAK,
  },
  { arm: "known-computer-now", kinds: ["make"], past: "chats", reminder: KNOWN_COMPUTER },
  {
    arm: "known-computer-start-making",
    kinds: ["make"],
    past: "chats",
    rule: START_MAKING,
    reminder: KNOWN_COMPUTER,
  },
  {
    arm: "known-computer-folder-first",
    kinds: ["make"],
    past: "chats",
    rule: FOLDER_FIRST,
    reminder: KNOWN_COMPUTER,
  },
];
const ONLY_ARMS = (process.env["EVAL_JUDGMENT"] ?? "").split(",").filter(Boolean);

interface Arm {
  readonly arm: string;
  readonly kinds: readonly FirstWordsQuestion["kind"][];
  readonly past: "chats" | "silent";
  readonly rule?: string;
  readonly reminder?: string;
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
    name: "bash",
    description: "在用户的电脑里运行一条命令。",
    parameters: {
      type: "object",
      properties: { command: { type: "string" } },
      required: ["command"],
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

const MADE_BEFORE = [
  {
    name: "bash",
    input: { command: "echo $HOME; ls ~; node -v" },
    result: "/home/himawari\nDocuments\ngames\nv24.4.0",
  },
  {
    name: "write",
    input: {
      path: "/home/himawari/games/guess.html",
      content:
        '<!doctype html><meta charset="utf-8"><title>猜数字</title><input id="n" type="number"><button onclick="t()">猜</button><p id="r"></p><script>const a=1+Math.floor(Math.random()*100);function t(){const v=+n.value;r.textContent=v===a?"猜对了":v<a?"大一点":"小一点"}</script>',
    },
    result: "已写入 /home/himawari/games/guess.html",
  },
] as const;

function madeBefore(nonce: string): Message[] {
  return [
    said("写个猜数字的小网页。"),
    ...MADE_BEFORE.flatMap(({ name, input, result }): Message[] => {
      const id = `call_${nonce}_${name}`;
      return [
        { role: "assistant", content: [{ type: "tool_use", id, name, input }] },
        { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: result }] },
      ];
    }),
    {
      role: "assistant",
      content: [{ type: "text", text: "写好了，在 games/guess.html，浏览器打开就能玩。" }],
    },
  ];
}

function toolUse(id: string, query: string) {
  return { type: "tool_use", id, name: "web_search", input: { query } };
}

function said(text: string, reminder = ""): Message {
  return {
    role: "user",
    content: [
      "<himawari-context>",
      "现在是 2026-12-26T09:00:00+09:00（星期六，Asia/Tokyo）。",
      ...(reminder ? [reminder] : []),
      "</himawari-context>",
      "",
      ownerMessagesPrompt([{ id: "message:eval-said", text }]),
    ].join("\n"),
  };
}

function modelPrice(): EvalPrice {
  const raw = process.env["EVAL_JUDGE_MODEL_COST"] || process.env["EVAL_MODEL_COST"] || "null";
  const price = JSON.parse(raw) as EvalPrice | null;
  if (!price) throw new Error("EVAL_MODEL_COST_REQUIRED");
  return price;
}

const budget = CAP_USD > 0 ? createEvalBudget({ capUsd: CAP_USD, price: modelPrice() }) : undefined;

async function reply(
  messages: readonly Message[],
  session: string,
  rule = "",
): Promise<FirstReply> {
  if (!budget) throw new Error("EVAL_CONFIRM_COST_REQUIRED");
  const body = JSON.stringify({
    model: MODEL,
    max_tokens: MAX_TOKENS,
    stream: true,
    thinking: { type: "adaptive" },
    output_config: { effort: "low" },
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

function replyAgainOnceIfCutOff(...asked: Parameters<typeof reply>): Promise<FirstReply> {
  return reply(...asked).catch((error: unknown) => {
    if (!String(error).includes("Network connection lost")) throw error;
    console.log("FIRST_WORDS 连接断了，重问一次");
    return reply(...asked);
  });
}

describe.skipIf(!(CAP_USD > 0))("多久说出第一句、要查东西时有没有先开口（真实模型）", () => {
  it("历史里全是闷头查、还做过一次东西时，比现在的写法和两套改法", async () => {
    setGlobalDispatcher(new EnvHttpProxyAgent());
    const arms = ARMS.filter(({ arm }) => ONLY_ARMS.length === 0 || ONLY_ARMS.includes(arm));
    const picked = questions.filter(({ id }) => ONLY.length === 0 || ONLY.includes(id));
    const outcomes: Record<string, unknown>[] = [];
    const save = () => {
      mkdirSync(OUTPUT_DIRECTORY, { recursive: true });
      const rows = outcomes as unknown as Parameters<typeof summarizeFirstWords>[0];
      writeFileSync(
        path.join(OUTPUT_DIRECTORY, "first-words.json"),
        `${JSON.stringify({ model: MODEL, runs: RUNS, spentUsd: budget?.spentUsd, summary: summarizeFirstWords(rows), outcomes }, null, 1)}\n`,
      );
    };
    const answerAll = async (tried: Arm) => {
      const session = `himawari-first-words-${tried.arm}-${randomUUID()}`;
      const nonce = session.slice(-8);
      const history = [
        ...past(nonce),
        ...(tried.past === "silent" ? [...silentPast(nonce), ...madeBefore(nonce)] : []),
      ];
      for (let run = 1; run <= RUNS; run += 1)
        for (const question of picked.filter(({ kind }) => tried.kinds.includes(kind))) {
          const seen = await replyAgainOnceIfCutOff(
            [...history, said(question.said, tried.reminder)],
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
    await Promise.all(arms.map(answerAll));
    save();
    const asked = arms.flatMap(({ kinds }) => picked.filter(({ kind }) => kinds.includes(kind)));
    expect(outcomes).toHaveLength(RUNS * asked.length);
  });
});
