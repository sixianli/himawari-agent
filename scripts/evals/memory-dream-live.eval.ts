import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { EnvHttpProxyAgent, setGlobalDispatcher } from "undici";
import { describe, expect, it } from "vitest";
import { quoteFromOwnerMessage } from "../../apps/agent-service/src/production-memory-candidates.ts";
import {
  type DreamChange,
  type DreamMemory,
  type DreamMessage,
  dreamPrompt,
  parseDream,
} from "../../apps/agent-service/src/production-memory-dream.ts";
import {
  budgetedFetch,
  createEvalBudget,
  type EvalBudget,
  perMillion,
  unlessOverBudget,
} from "./eval-budget.mjs";
import { scoreDreamTrials } from "./memory-dream-score.mjs";
import { questionSha256, RESULT_SCHEMA } from "./suites.mjs";

const GATEWAY = process.env["EVAL_BASE_URL"] ?? "https://opencode.ai/inference/go/v1";
const MODEL = process.env["EVAL_MODEL"] ?? "deepseek-v4.1-flash";
const RUNS = Number(process.env["EVAL_RUNS"] ?? "3");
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
const OUTPUT_DIRECTORY = process.env["EVAL_OUT"] ?? "evals/memory-dream";
const NOW = "2026-12-03T01:00:00.000Z";
const TIME_ZONE = "Asia/Tokyo";
const PRICES: Record<string, { input: number; output: number; cacheRead: number }> = {
  "deepseek-v4.1-flash": { input: 0.15e-6, output: 0.6e-6, cacheRead: 0.003e-6 },
  "glm-5.3-flash": { input: 0.15e-6, output: 0.5e-6, cacheRead: 0.03e-6 },
};

interface Item {
  id: string;
  group: string;
  memories: DreamMemory[];
  messages: DreamMessage[];
  expect: { changes: unknown[]; forbiddenText: string[] };
}

type Scored = { action: string; number?: number; duplicateOf?: number; text: string };

const dataset = JSON.parse(
  readFileSync("test/fixtures/memory-dream-eval/dataset.json", "utf8"),
) as { items: Item[] };
const usage = { prompt: 0, cached: 0, completion: 0, calls: 0 };
let spentUsd = 0;

// biome-ignore lint/suspicious/noExplicitAny: the model gateway response is parsed JSON of unchecked shape
async function chat(prompt: string): Promise<any> {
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
          "x-opencode-session": `himawari-memory-dream-eval-${MODEL}`,
        },
        body: JSON.stringify({
          model: MODEL,
          temperature: 0,
          max_tokens: 8192,
          messages: [{ role: "user", content: prompt }],
        }),
      },
      { price: perMillion(PRICES[MODEL] ?? { input: 1e-6, output: 4e-6, cacheRead: 1e-6 }) },
    ).catch((error: Error) => unlessOverBudget(error));
    if (response instanceof Error) {
      lastError = `EVAL_NETWORK: ${response.message}`;
      continue;
    }
    const body = await response.json().catch(() => ({}));
    if (response.ok) {
      const input = body.usage?.prompt_tokens ?? 0;
      const cached = body.usage?.prompt_tokens_details?.cached_tokens ?? 0;
      const completion = body.usage?.completion_tokens ?? 0;
      usage.prompt += input;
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

function applied(item: Item, change: DreamChange): Scored | undefined {
  const owners = item.messages.filter(({ role }) => role === "owner").map(({ text }) => text);
  const quoted = (quote: string | null) =>
    quote === null || owners.some((text) => quoteFromOwnerMessage(quote, text));
  if (change.action === "forget")
    return { action: "forget", number: change.number, duplicateOf: change.duplicateOf, text: "" };
  if (!quoted(change.quote)) return undefined;
  return change.action === "save"
    ? { action: "save", text: change.text }
    : { action: "update", number: change.number, text: change.text };
}

async function changesFor(item: Item): Promise<{ changes: Scored[]; raw: string }> {
  const body = await chat(
    dreamPrompt({
      memories: item.memories,
      messages: item.messages,
      now: NOW,
      timeZone: TIME_ZONE,
    }),
  );
  const raw = String(body.choices?.[0]?.message?.content ?? "");
  try {
    const parsed = parseDream({
      output: raw,
      numbers: new Set(item.memories.map(({ number }) => number)),
    });
    return {
      changes: parsed.changes.flatMap((change) => applied(item, change) ?? []),
      raw,
    };
  } catch {
    return { changes: [{ action: "invalid", text: "" }], raw };
  }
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

describe.skipIf(!(CAP_USD > 0))("做梦的评测（真实模型，会花钱）", () => {
  it("每道题让模型带着记忆和对话做一次梦，再核对它补了、改了、合并了什么", async () => {
    if (process.env["HTTPS_PROXY"] || process.env["https_proxy"])
      setGlobalDispatcher(new EnvHttpProxyAgent());
    const runs: { id: string; changes: Scored[]; raw: string }[][] = [];
    for (let run = 0; run < RUNS; run += 1)
      runs.push(
        await mapLimit(dataset.items, CONCURRENCY, async (item) => ({
          id: item.id,
          ...(await changesFor(item)),
        })),
      );
    const scored = scoreDreamTrials(dataset, runs);
    const byId = new Map(dataset.items.map((item) => [item.id, item]));
    const summary = scored.runs.map(({ items: _items, ...metrics }) => metrics);
    mkdirSync(OUTPUT_DIRECTORY, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const file = path.join(OUTPUT_DIRECTORY, `${stamp}.json`);
    writeFileSync(
      file,
      `${JSON.stringify({ gateway: GATEWAY, model: MODEL, runs: RUNS, spentUsd, usage, passAll: scored.passAll, summary, failed: scored.questions.filter(({ ok }) => !ok), raw: runs }, null, 1)}\n`,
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
    expect(scored.questions.length).toBe(dataset.items.length);
  });
});
