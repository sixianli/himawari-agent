import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  CHAT_MEMORY_SNAPSHOT_MARKER,
  MEMORY_SNAPSHOT_HEADER,
} from "@himawari-agent/prompt-catalog";
import { EnvHttpProxyAgent, setGlobalDispatcher } from "undici";
import { describe, expect, it } from "vitest";
import { memoryWriteToolDescriptors } from "../../apps/agent-service/src/production-memory-write.ts";
import {
  budgetedFetch,
  createEvalBudget,
  type EvalBudget,
  perMillion,
  unlessOverBudget,
} from "./eval-budget.mjs";
import type { ScoredTrials } from "./exam-sitting.ts";
import { MAIN_THREAD_SYSTEM } from "./main-thread-system.ts";
import { scoreWriteTrials } from "./memory-write-score.mjs";
import { questionSha256, RESULT_SCHEMA } from "./suites.mjs";
import { toolDefinition } from "./tool-definition.ts";

const GATEWAY = process.env["EVAL_BASE_URL"] ?? "https://opencode.ai/inference/go/v1";
const MODEL = process.env["EVAL_MODEL"] ?? "deepseek-v4.1-flash";
const RUNS = Number(process.env["EVAL_RUNS"] ?? "3");
const LIMIT = Number(process.env["EVAL_LIMIT"] ?? "0");
const CONCURRENCY = Number(process.env["EVAL_CONCURRENCY"] ?? "2");
const ATTEMPTS = 6;
const CAP_USD = Number(process.env["EVAL_CONFIRM_COST"] ?? "0");
let evalBudget: EvalBudget | undefined;
function budget(): EvalBudget {
  evalBudget ??= createEvalBudget({
    capUsd: CAP_USD,
    price: perMillion({ input: 1e-6, output: 4e-6, cacheRead: 1e-6 }),
  });
  return evalBudget;
}
const API_KEY = process.env["EVAL_API_KEY"]?.trim() || "proxy-injected";
const OUTPUT_DIRECTORY = process.env["EVAL_OUT"] ?? "evals/memory-write";
const TIME_ZONE = "Asia/Tokyo";
const PRICES: Record<string, { input: number; output: number; cacheRead: number }> = {
  "deepseek-v4.1-flash": { input: 0.15e-6, output: 0.6e-6, cacheRead: 0.003e-6 },
  "glm-5.3-flash": { input: 0.15e-6, output: 0.5e-6, cacheRead: 0.03e-6 },
};

interface Item {
  id: string;
  group: string;
  message: string;
  previousAssistantMessage: string | null;
  existingMemories: { id: string; text: string }[];
  sentAt: string;
  expect: { remember: boolean };
}

interface Write {
  tool: string;
  text: string;
  number: number | null;
}

const dataset = JSON.parse(
  readFileSync("test/fixtures/memory-capture-eval/dataset.json", "utf8"),
) as { items: Item[] };
const items =
  LIMIT > 0
    ? dataset.items.filter((_, index) => index % Math.ceil(dataset.items.length / LIMIT) === 0)
    : dataset.items;
const subset = { ...dataset, items };
const tools = memoryWriteToolDescriptors({
  maximumCharacters: 300,
  maximumWritesPerRun: 50,
})
  .map(toolDefinition)
  .map((descriptor) => ({
    type: "function",
    function: {
      name: descriptor.name,
      description: descriptor.description,
      parameters: descriptor.parameters,
    },
  }));
const system = MAIN_THREAD_SYSTEM;
const usage = { prompt: 0, cached: 0, completion: 0, calls: 0 };
let spentUsd = 0;

function context(item: Item): string {
  const list = item.existingMemories.map(
    ({ text }, index) => `${index + 1}${/^\d/u.test(text) ? " " : ""}${text}`,
  );
  return [
    "<himawari-context>",
    CHAT_MEMORY_SNAPSHOT_MARKER.text,
    MEMORY_SNAPSHOT_HEADER.text,
    ...(list.length ? list : ["（还没有记忆）"]),
    `现在时间：${item.sentAt}（${TIME_ZONE}）`,
    "</himawari-context>",
  ].join("\n");
}

// biome-ignore lint/suspicious/noExplicitAny: the model gateway response is parsed JSON of unchecked shape
async function chat(messages: unknown[]): Promise<any> {
  let lastError = "";
  for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
    if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 5000 * attempt));
    const response = await budgetedFetch(
      budget(),
      `${GATEWAY}/chat/completions`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${API_KEY}`,
          "x-opencode-session": `himawari-memory-write-eval-${MODEL}`,
        },
        body: JSON.stringify({ model: MODEL, temperature: 0, max_tokens: 4096, tools, messages }),
      },
      { price: perMillion(PRICES[MODEL] ?? { input: 1e-6, output: 4e-6, cacheRead: 1e-6 }) },
    ).catch((error: Error) => unlessOverBudget(error));
    if (response instanceof Error) {
      lastError = `EVAL_NETWORK: ${response.message}`;
      continue;
    }
    const body = (await response.json().catch(() => ({}))) as {
      usage?: {
        prompt_tokens?: number;
        completion_tokens?: number;
        prompt_tokens_details?: { cached_tokens?: number };
      };
      choices?: { message?: unknown }[];
    };
    if (response.ok) {
      const prompt = body.usage?.prompt_tokens ?? 0;
      const cached = body.usage?.prompt_tokens_details?.cached_tokens ?? 0;
      const completion = body.usage?.completion_tokens ?? 0;
      usage.prompt += prompt;
      usage.cached += cached;
      usage.completion += completion;
      usage.calls += 1;
      spentUsd = budget().spentUsd;
      return body;
    }
    lastError = `EVAL_GATEWAY_${response.status}: ${JSON.stringify(body).slice(0, 300)}`;
    if (response.status !== 429 && response.status < 500) break;
  }
  throw new Error(lastError);
}

async function writesFor(item: Item): Promise<Write[]> {
  const messages: unknown[] = [{ role: "system", content: system }];
  if (item.previousAssistantMessage) {
    messages.push({ role: "user", content: context(item) });
    messages.push({ role: "assistant", content: item.previousAssistantMessage });
    messages.push({ role: "user", content: item.message });
  } else messages.push({ role: "user", content: `${context(item)}\n\n${item.message}` });
  const body = await chat(messages);
  const calls = body.choices?.[0]?.message?.tool_calls ?? [];
  const writes: Write[] = [];
  for (const call of calls) {
    const tool = String(call.function?.name ?? "");
    if (!tool.startsWith("memory_")) continue;
    try {
      const args = JSON.parse(call.function.arguments);
      writes.push({
        tool,
        text: [args.text, args.quote, args.summary]
          .filter((value) => typeof value === "string")
          .join(" "),
        number: typeof args.number === "number" ? args.number : null,
      });
    } catch {}
  }
  return writes;
}

async function mapLimit<T, R>(
  values: T[],
  limit: number,
  work: (value: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(values.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, values.length) }, async () => {
      while (next < values.length) {
        const index = next++;
        results[index] = await work(values[index] as T);
      }
    }),
  );
  return results;
}

describe.skipIf(!(CAP_USD > 0))("主模型自己存、改记忆的评测（真实模型，会花钱）", () => {
  it("每道题让主模型看着记忆清单回答，再核对它存、改了什么", async () => {
    if (process.env["HTTPS_PROXY"] || process.env["https_proxy"])
      setGlobalDispatcher(new EnvHttpProxyAgent());
    const runs: { id: string; writes: Write[] }[][] = [];
    for (let run = 0; run < RUNS; run += 1)
      runs.push(
        await mapLimit(items, CONCURRENCY, async (item) => ({
          id: item.id,
          writes: await writesFor(item),
        })),
      );
    const scored: ScoredTrials = scoreWriteTrials(subset, runs);
    const byId = new Map(items.map((item) => [item.id, item]));
    const summary = scored.runs.map(({ items: _items, ...metrics }) => metrics);
    mkdirSync(OUTPUT_DIRECTORY, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const file = path.join(OUTPUT_DIRECTORY, `${stamp}.json`);
    writeFileSync(
      file,
      `${JSON.stringify({ gateway: GATEWAY, model: MODEL, runs: RUNS, spentUsd, usage, passAll: scored.passAll, summary, raw: runs }, null, 1)}\n`,
    );
    if (process.env["EVAL_RESULT"])
      writeFileSync(
        process.env["EVAL_RESULT"],
        `${JSON.stringify({
          schema: RESULT_SCHEMA,
          metric: { name: "全对率", value: scored.passAll ?? 0, higherIsBetter: true },
          questions: scored.questions.map((question) => ({
            ...question,
            sha256: questionSha256(byId.get(question.id)),
          })),
        })}\n`,
      );
    console.log(
      JSON.stringify(
        {
          file,
          model: MODEL,
          spentUsd: Number(spentUsd.toFixed(4)),
          usage,
          passAll: scored.passAll,
          summary,
        },
        null,
        1,
      ),
    );
    expect(scored.questions.length).toBe(items.length);
  });
});
