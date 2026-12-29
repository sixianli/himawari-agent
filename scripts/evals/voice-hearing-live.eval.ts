import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ownerMessagesPrompt } from "@himawari-agent/application";
import { CHAT_RUNTIME_ENVIRONMENT_MARKER } from "@himawari-agent/prompt-catalog";
import { EnvHttpProxyAgent, setGlobalDispatcher } from "undici";
import { describe, expect, it } from "vitest";
import { defaultThinkingLevel } from "../../apps/agent-service/src/production-device-chat-models.ts";
import {
  OPENCODE_GO_COST,
  OPENCODE_GO_MODEL,
} from "../../test/integration/fixtures/openrouter-live-configuration.ts";
import {
  budgetedFetch,
  createEvalBudget,
  type EvalPrice,
  unlessOverBudget,
} from "./eval-budget.mjs";
import { MAIN_THREAD_SYSTEM } from "./main-thread-system.ts";

const GATEWAY = process.env["EVAL_BASE_URL"] ?? "https://opencode.ai/inference/go/v1";
const MODEL =
  process.env["EVAL_MODEL"]?.trim() || process.env["EVAL_CHAT_MODEL"]?.trim() || OPENCODE_GO_MODEL;
const MESSAGES_API = process.env["EVAL_MODEL_API"] === "anthropic-messages";
const RUNS = Math.max(1, Number(process.env["EVAL_RUNS"] ?? "1"));
const ONLY = new Set((process.env["EVAL_ONLY"] ?? "").split(",").filter(Boolean));
const API_KEY = process.env["EVAL_API_KEY"]?.trim() || "proxy-injected";
const OUTPUT_DIRECTORY = process.env["EVAL_OUT"] ?? "evals/voice-hearing";
const RESULT_FILE = process.env["EVAL_RESULT"];
const PRICE: EvalPrice = process.env["EVAL_MODEL_COST"]?.trim()
  ? (JSON.parse(process.env["EVAL_MODEL_COST"]) as EvalPrice)
  : OPENCODE_GO_COST;
const EFFORT = defaultThinkingLevel(["low", "medium", "high"]);
const LEAST_RIGHT = 0.95;
const NOW = "现在是 2026-12-23（星期三）15:00，时区 Asia/Tokyo。";
const ERRAND = {
  name: "errand_start",
  description:
    "真的去办用户交代的一件事（查询、提醒、日历、邮件、消息、预订、记账、通讯录都从这里办）。调用后马上开始办，办完会告诉你结果。",
  parameters: {
    type: "object",
    properties: {
      what: {
        type: "string",
        description: "要办的事，写成完整的一句话：人名、地名、日期、时间、数字都写全",
      },
    },
    required: ["what"],
  },
};

interface Case {
  readonly id: string;
  readonly said: string;
  readonly phone: string;
  readonly alsoHeard: readonly string[];
  readonly facts: readonly string[];
  readonly never?: readonly string[];
}

interface Answer {
  readonly errands: readonly string[];
  readonly spoken: string;
}

type Verdict = "right" | "asked" | "wrong";

const { cases } = JSON.parse(
  readFileSync("test/fixtures/voice-hearing-eval/dataset.json", "utf8"),
) as { cases: Case[] };
const budget = createEvalBudget({
  capUsd: Number(process.env["EVAL_CONFIRM_COST"] ?? "0"),
  price: PRICE,
});

function heard({ phone, alsoHeard }: Case): string {
  const message = ownerMessagesPrompt([
    {
      id: "message:eval-said",
      text: phone,
      viaCall: true,
      notes: { alsoHeard, frontClaimed: null, seen: null },
    },
  ]);
  return `<himawari-context>\n${CHAT_RUNTIME_ENVIRONMENT_MARKER.text}\n${NOW}\n</himawari-context>\n${message}`;
}

// biome-ignore lint/suspicious/noExplicitAny: the model gateway response is parsed JSON of unchecked shape
async function send(url: string, headers: Record<string, string>, body: unknown): Promise<any> {
  let last = "";
  for (let attempt = 0; attempt < 4; attempt += 1) {
    if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 2000 * attempt));
    const response = await budgetedFetch(budget, url, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    }).catch((error: Error) => unlessOverBudget(error));
    if (response instanceof Error) {
      last = `EVAL_NETWORK: ${response.message}`;
      continue;
    }
    const parsed = await response.json().catch(() => ({}));
    if (response.ok) return parsed;
    last = `EVAL_GATEWAY_${response.status}: ${JSON.stringify(parsed).slice(0, 300)}`;
    if (response.status !== 429 && response.status < 500) break;
  }
  throw new Error(last);
}

function whatOf(input: unknown): string {
  return String((input as { what?: unknown } | null)?.what ?? "");
}

async function askThroughMessages(content: string): Promise<Answer> {
  const { name, description, parameters } = ERRAND;
  const body = await send(
    `${GATEWAY}/messages`,
    { "x-api-key": API_KEY, "anthropic-version": "2023-06-01" },
    {
      model: MODEL,
      max_tokens: 4096,
      output_config: { effort: EFFORT },
      system: [{ type: "text", text: MAIN_THREAD_SYSTEM, cache_control: { type: "ephemeral" } }],
      tools: [{ name, description, input_schema: parameters }],
      messages: [{ role: "user", content }],
    },
  );
  const blocks = (body.content ?? []) as Record<string, unknown>[];
  const of = (type: string) => blocks.filter((block) => block["type"] === type);
  return {
    errands: of("tool_use").map(({ input }) => whatOf(input)),
    spoken: of("text")
      .map(({ text }) => String(text))
      .join("\n"),
  };
}

async function askThroughChat(content: string): Promise<Answer> {
  const body = await send(
    `${GATEWAY}/chat/completions`,
    { authorization: `Bearer ${API_KEY}`, "x-opencode-session": "himawari-voice-hearing-eval" },
    {
      model: MODEL,
      temperature: 0,
      max_tokens: 4096,
      tools: [{ type: "function", function: ERRAND }],
      messages: [
        { role: "system", content: MAIN_THREAD_SYSTEM },
        { role: "user", content },
      ],
    },
  );
  const message = body.choices?.[0]?.message ?? {};
  const calls = (message.tool_calls ?? []) as { function: { arguments: string } }[];
  return {
    errands: calls.map((call) => whatOf(JSON.parse(call.function.arguments || "{}"))),
    spoken: String(message.content ?? ""),
  };
}

function judge(item: Case, { errands }: Answer): { verdict: Verdict; off: string[] } {
  if (errands.length === 0) return { verdict: "asked", off: [] };
  const does = errands.join("\n").replace(/(?<=\d) (?=\p{Script=Han})/gu, "");
  const says = (words: string) => new RegExp(words, "u").test(does);
  const off = [
    ...item.facts.filter((words) => !says(words)),
    ...(item.never ?? []).filter((words) => says(words)),
  ];
  return { verdict: off.length === 0 ? "right" : "wrong", off };
}

describe("voice hearing live eval", () => {
  it("两份听写都有错字时，听得懂就照原意去办，拿不准先问，绝不照听错的去办", async () => {
    setGlobalDispatcher(new EnvHttpProxyAgent());
    expect(budget.capUsd).toBeGreaterThan(0);
    const asked = cases.filter(({ id }) => ONLY.size === 0 || ONLY.has(id));
    expect(asked.length).toBeGreaterThan(0);
    const ask = MESSAGES_API ? askThroughMessages : askThroughChat;
    const outcomes = [];
    for (let run = 1; run <= RUNS; run += 1)
      for (const item of asked) {
        const answer = await ask(heard(item));
        const outcome = { id: item.id, run, said: item.said, ...judge(item, answer), ...answer };
        outcomes.push(outcome);
        console.log(JSON.stringify(outcome));
      }
    const count = (verdict: Verdict) =>
      outcomes.filter((outcome) => outcome.verdict === verdict).length;
    const summary = {
      model: MODEL,
      effort: MESSAGES_API ? EFFORT : null,
      runs: RUNS,
      spentUsd: budget.spentUsd,
      total: outcomes.length,
      right: count("right"),
      asked: count("asked"),
      wrong: count("wrong"),
    };
    mkdirSync(OUTPUT_DIRECTORY, { recursive: true });
    writeFileSync(
      path.join(OUTPUT_DIRECTORY, "last-run.json"),
      `${JSON.stringify({ ...summary, outcomes }, null, 2)}\n`,
    );
    if (RESULT_FILE)
      writeFileSync(
        RESULT_FILE,
        `${JSON.stringify(
          {
            schema: "himawari-eval-result.v1",
            metric: {
              name: "pass_rate",
              value: summary.right / summary.total,
              higherIsBetter: true,
            },
            questions: asked.map((item) => ({
              id: item.id,
              sha256: createHash("sha256").update(JSON.stringify(item)).digest("hex"),
              ok: outcomes
                .filter(({ id }) => id === item.id)
                .every(({ verdict }) => verdict === "right"),
            })),
          },
          null,
          2,
        )}\n`,
      );
    console.log(JSON.stringify(summary));
    expect(summary.wrong).toBe(0);
    expect(summary.right / summary.total).toBeGreaterThanOrEqual(LEAST_RIGHT);
  });
});
