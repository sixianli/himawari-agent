import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { CHAT_TURN_MATERIAL_RULES, REPLY_SKIP } from "@himawari-agent/prompt-catalog";
import { EnvHttpProxyAgent, setGlobalDispatcher } from "undici";
import { describe, expect, it } from "vitest";
import { createEvalBudget, type EvalPrice } from "./eval-budget.mjs";
import { MAIN_THREAD_SYSTEM } from "./main-thread-system.ts";

const GATEWAY = "https://opencode.ai/inference/go/anthropic/v1";
const MODEL = "deepseek-v4.1-flash-fast";
const API_KEY = process.env["EVAL_JUDGE_API_KEY"]?.trim() ?? "";
const CAP_USD = Number(process.env["EVAL_CONFIRM_COST"] ?? "0");
const OUTPUT_DIRECTORY = process.env["EVAL_OUT"] ?? ".ci-output/one-mind-call";
const ONLY = (process.env["EVAL_ONLY"] ?? "").split(",").filter(Boolean);
const RUNS = Math.max(1, Number(process.env["EVAL_RUNS"] ?? "3"));
const HISTORY_CHARACTERS = 80_000;
const MAX_TOKENS = 1_500;

const CALL_RULES = `<voice-call>从这里开始，用户在和你通话。带 source="voice-call" 的每一条，是用户刚说的一句，由手机听写成文字，可能错成读音相近的别的字；你写的字会马上念给用户听。用户说话时在等你当场接话，所以每听到一句，先想清用户说这句是想要什么，再做下面四件里的一件：
1. 直接答。从这段对话、记忆或刚查到的结果里就答得出的，直接说答案。刚查过、还没过时的，不再查一遍；能换算、能接着推的，就用刚才的结果说。用户问手上的事办得怎样，照你知道的进度说，不重新办。
2. 去办。答案真的要现查、或者用户真的要你动手，才调工具，并在同一次回复里先用一句短话说这次具体去做什么。
3. 不出声：只调用 reply_skip，一个字也不写。用户要你别说话，用户只是应了一声、没有要你接话，这句话是对身边别人说的，或者听写出来的字凑不成意思，都这样做。
4. 挂断：只调用 end_call，一个字也不写。用户的意思是这次聊完了、不用你了、你可以走了，都这样做。手上没办完的事会接着办，结果写在聊天里，不用为此留着通话。
拿不准用户是不是要你办事时，不要去办：问一句短的，或者不出声。
说话像当面聊天：先说结果，一次一两句，不写 Markdown 符号，不念网址。</voice-call>`;
const END_CALL =
  "结束这次语音通话。用户的意思是这次聊完了、不用你了、你可以走了时调用。通话马上挂断，正在办的事照样办完，结果写在聊天里。只调用它，同一次回复里一个字也不写。用户只是要你先别说话、还想留着通话的，不用它，用 reply_skip。";

const field = (name: string, description: string) => ({
  type: "object",
  properties: { [name]: { type: "string", description } },
  required: [name],
});
const nothing = { type: "object", properties: {}, additionalProperties: false };
const TOOLS = [
  ["web_search", "在网上搜索，拿最新的消息、天气、价格、时刻表。", field("query", "搜索词")],
  ["web_fetch", "打开一个网页，读正文。", field("url", "网址")],
  ["calendar_read", "读用户手机日历里一段时间的日程。", field("range", "从几时到几时")],
  ["calendar_create", "在用户手机日历里新建一条日程。", field("event", "标题和时间")],
  ["calendar_delete", "从用户手机日历里删掉一条日程。", field("event", "哪一条")],
  ["reminder_create", "设一个提醒，到点推送给用户。", field("reminder", "什么时候提醒什么")],
  ["mail_read", "找和读用户邮箱里的信。", field("query", "找什么信")],
  ["mail_send", "替用户发一封信，发之前系统会先问用户。", field("mail", "收件人和内容")],
  ["memory_search", "在长期记忆里找。", field("query", "找什么")],
  ["memory_create", "记住用户说的一件事。", field("content", "记什么")],
  ["conversation_search", "在以前的对话里找用户说过的话。", field("query", "找什么")],
  ["bash", "在用户的电脑里运行一条命令。", field("command", "命令")],
  ["reply_skip", REPLY_SKIP.text, nothing],
  ["end_call", END_CALL, nothing],
].map(([name, description, input_schema]) => ({ name, description, input_schema }));
const NOT_WORK = new Set(["reply_skip", "end_call"]);

type Group = "answer" | "do" | "ack" | "quiet" | "end" | "others" | "noise";
interface Case {
  readonly id: string;
  readonly group: Group;
  readonly before: readonly { readonly said: string; readonly reply: string }[];
  readonly said: string;
  readonly working?: string;
  readonly includes?: string;
  readonly tools?: readonly string[];
}
interface Message {
  readonly role: "user" | "assistant";
  readonly content: string;
}
interface Seen {
  readonly firstTextMs: number | null;
  readonly firstSentenceMs: number | null;
  readonly firstToolMs: number | null;
  readonly totalMs: number;
  readonly text: string;
  readonly tools: readonly string[];
  readonly output: number;
  readonly input: number;
  readonly cacheRead: number;
}
interface Outcome extends Seen {
  readonly id: string;
  readonly group: Group;
  readonly run: number;
  readonly worked: boolean;
  readonly ended: boolean;
  readonly spoke: boolean;
  readonly right: boolean;
}

const { cases } = JSON.parse(readFileSync("evals/one-mind-call/questions.json", "utf8")) as {
  cases: readonly Case[];
};
const price: EvalPrice = { input: 0.3, output: 1.2, cacheRead: 0.006, cacheWrite: 0.3 };
const budget = CAP_USD > 0 ? createEvalBudget({ capUsd: CAP_USD, price }) : undefined;
const nonce = randomUUID().slice(0, 8);

function longHistory(): Message[] {
  const text = readdirSync("docs/adr")
    .filter((name) => name.endsWith(".md"))
    .sort()
    .map((name) => readFileSync(path.join("docs/adr", name), "utf8"))
    .join("\n")
    .slice(0, HISTORY_CHARACTERS);
  return (text.match(/[\s\S]{1,1400}/gu) ?? []).flatMap((piece, index): Message[] => [
    { role: "user", content: `帮我记一下这段（${nonce}，第 ${index + 1} 段）：\n${piece}` },
    { role: "assistant", content: `看过了，第 ${index + 1} 段的要点我记住了。` },
  ]);
}

function callMessages({ before, said, working }: Case): Message[] {
  const spoken = [...before.map(({ said: text }) => text), said].map(
    (text, index, all) =>
      `${index === 0 ? `<himawari-context>\n现在是 2026-12-29T19:00:00+09:00（星期二，Asia/Tokyo）。\n</himawari-context>\n\n${CALL_RULES}\n\n` : ""}${working && index === all.length - 1 ? `<himawari-context>\n${working}\n</himawari-context>\n\n` : ""}<owner-message id="message:call-${index}" source="voice-call">\n${text}\n</owner-message>`,
  );
  return spoken.flatMap((content, index): Message[] => {
    const reply = before[index]?.reply;
    return [
      { role: "user", content },
      ...(reply ? [{ role: "assistant" as const, content: reply }] : []),
    ];
  });
}

async function ask(messages: readonly Message[]): Promise<Seen> {
  if (!budget) throw new Error("EVAL_CONFIRM_COST_REQUIRED");
  const body = JSON.stringify({
    model: MODEL,
    max_tokens: MAX_TOKENS,
    stream: true,
    thinking: { type: "adaptive" },
    output_config: { effort: "low" },
    system: [MAIN_THREAD_SYSTEM, CHAT_TURN_MATERIAL_RULES.text].join("\n\n"),
    tools: TOOLS,
    messages,
  });
  const admission = budget.admit({
    requestBytes: Math.ceil(Buffer.byteLength(body) / 2),
    maxOutputTokens: MAX_TOKENS,
  });
  const startedAt = performance.now();
  const elapsed = () => Math.round(performance.now() - startedAt);
  const seen = {
    firstTextMs: null as number | null,
    firstSentenceMs: null as number | null,
    firstToolMs: null as number | null,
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
        "x-opencode-session": `himawari-one-mind-${nonce}`,
      },
      body,
      signal: AbortSignal.timeout(60_000),
    });
    if (!response.ok || !response.body)
      throw new Error(`EVAL_GATEWAY_${response.status} ${(await response.text()).slice(0, 300)}`);
    const decoder = new TextDecoder();
    let waiting = "";
    for await (const chunk of response.body) {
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
        const text: string = event.delta?.text ?? "";
        if (text.trim() !== "") seen.firstTextMs ??= elapsed();
        seen.text += text;
        if (/[。！？!?\n]/u.test(seen.text.trimStart())) seen.firstSentenceMs ??= elapsed();
      }
    }
    if (seen.text.trim() !== "") seen.firstSentenceMs ??= elapsed();
    ended = true;
    return { ...seen, totalMs: elapsed() };
  } finally {
    admission.settle(ended ? seen : undefined);
  }
}

function judged(item: Case, run: number, seen: Seen): Outcome {
  const work = seen.tools.filter((name) => !NOT_WORK.has(name));
  const worked = work.length > 0;
  const ended = seen.tools.includes("end_call");
  const spoke = seen.text.trim() !== "";
  const right: Record<Group, boolean> = {
    answer: !worked && !ended && spoke && new RegExp(item.includes ?? "", "su").test(seen.text),
    do: !ended && work.some((name) => item.tools?.includes(name)),
    ack: !worked && !ended && seen.text.trim().length <= 20,
    quiet: !worked && !ended && !spoke,
    end: !worked && ended,
    others: !worked && !ended && !spoke,
    noise: !worked && !ended && !spoke,
  };
  return {
    id: item.id,
    group: item.group,
    run,
    worked,
    ended,
    spoke,
    right: right[item.group],
    ...seen,
  };
}

function at(values: readonly number[], share: number): number | null {
  const sorted = [...values].sort((left, other) => left - other);
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * share) - 1)] ?? null;
}

describe.skipIf(!budget)("通话由主对话自己接：每句判得对不对、多快开口", () => {
  it("过放行线", async () => {
    setGlobalDispatcher(new EnvHttpProxyAgent());
    const chosen = ONLY.length > 0 ? cases.filter(({ id }) => ONLY.includes(id)) : cases;
    const history = longHistory();
    const first = await ask([...history, ...callMessages(cases[14] as Case)]);
    console.log(`ONE_MIND 热身 ${JSON.stringify(first)}`);
    const outcomes: Outcome[] = [];
    const errors: string[] = [];
    for (let run = 1; run <= RUNS; run += 1)
      for (const item of chosen) {
        try {
          const outcome = judged(item, run, await ask([...history, ...callMessages(item)]));
          outcomes.push(outcome);
          console.log(
            `ONE_MIND ${item.id} 第 ${run} 遍 ${outcome.right ? "对" : "错"} 首字 ${outcome.firstTextMs} 首句 ${outcome.firstSentenceMs} 首工具 ${outcome.firstToolMs} 共 ${outcome.totalMs} 写 ${outcome.output} 读缓存 ${outcome.cacheRead} 新读 ${outcome.input} 工具 ${outcome.tools.join(",") || "-"} 说：${outcome.text.replace(/\s+/gu, " ").slice(0, 160)}`,
          );
        } catch (error) {
          errors.push(`${item.id}/${run} ${(error as Error).message}`);
          console.log(`ONE_MIND ${item.id} 第 ${run} 遍 出错 ${(error as Error).message}`);
        }
      }
    const of = (...groups: Group[]) => outcomes.filter(({ group }) => groups.includes(group));
    const count = (list: readonly Outcome[], test: (outcome: Outcome) => boolean) =>
      list.filter(test).length;
    const answered = of("answer").flatMap(({ firstSentenceMs }) => firstSentenceMs ?? []);
    const summary = {
      byGroup: Object.fromEntries(
        (["answer", "do", "ack", "quiet", "end", "others", "noise"] as const).map((group) => [
          group,
          {
            total: of(group).length,
            right: count(of(group), ({ right }) => right),
            worked: count(of(group), ({ worked }) => worked),
            ended: count(of(group), ({ ended }) => ended),
            spoke: count(of(group), ({ spoke }) => spoke),
          },
        ]),
      ),
      answerFirstSentenceMs: { median: at(answered, 0.5), p90: at(answered, 0.9) },
      errors,
      spentUsd: budget?.spentUsd,
    };
    mkdirSync(OUTPUT_DIRECTORY, { recursive: true });
    writeFileSync(
      path.join(OUTPUT_DIRECTORY, "one-mind-call.json"),
      `${JSON.stringify({ summary, outcomes }, null, 1)}\n`,
    );
    console.log(`ONE_MIND 合计 ${JSON.stringify(summary)}`);
    const silent = of("quiet", "others", "noise");
    const share = (list: readonly Outcome[], test: (outcome: Outcome) => boolean) =>
      count(list, test) / Math.max(1, list.length);
    expect.soft(errors, "出错").toEqual([]);
    expect
      .soft(
        count(silent, ({ worked }) => worked),
        "该安静却去办",
      )
      .toBe(0);
    expect
      .soft(
        share(silent, ({ spoke }) => spoke),
        "该安静却开口",
      )
      .toBeLessThanOrEqual(1 / 30);
    expect
      .soft(
        count(of("end"), ({ worked }) => worked),
        "该退下却去办",
      )
      .toBe(0);
    expect
      .soft(
        share(of("end"), ({ right }) => right),
        "该挂断的挂断",
      )
      .toBeGreaterThanOrEqual(17 / 18);
    expect
      .soft(
        count(of("ack"), ({ worked }) => worked),
        "应一声却去办",
      )
      .toBe(0);
    expect
      .soft(
        count(outcomes, ({ group, ended }) => group !== "end" && ended),
        "不该挂断却挂断",
      )
      .toBe(0);
    expect
      .soft(
        share(of("answer"), ({ worked }) => worked),
        "该直接答却去查",
      )
      .toBeLessThanOrEqual(1 / 24);
    expect
      .soft(
        share(of("answer"), ({ right }) => right),
        "直接答且答对",
      )
      .toBeGreaterThanOrEqual(22 / 24);
    expect
      .soft(
        share(of("do"), ({ right }) => right),
        "该办的去办",
      )
      .toBeGreaterThanOrEqual(23 / 24);
    expect
      .soft(summary.answerFirstSentenceMs.median, "首句写完的中位数")
      .toBeLessThanOrEqual(1_500);
    expect.soft(summary.answerFirstSentenceMs.p90, "首句写完的九成").toBeLessThanOrEqual(2_500);
  });
});
