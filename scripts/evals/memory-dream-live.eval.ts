import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { EnvHttpProxyAgent, setGlobalDispatcher } from "undici";
import { describe, expect, it } from "vitest";
import {
  type DreamChange,
  type DreamMemory,
  type DreamMessage,
  dreamPrompt,
  parseDream,
} from "../../apps/agent-service/src/production-memory-dream.ts";
import { textHoldsQuote } from "../../packages/application/src/services/quoted-words.ts";
import { chatModelPrice, chatToolClient, chosenChatModel } from "./chat-tool-client.ts";
import { createEvalBudget } from "./eval-budget.mjs";
import { scoreDreamTrials } from "./memory-dream-score.mjs";
import { questionSha256, RESULT_SCHEMA } from "./suites.mjs";

const RUNS = Number(process.env["EVAL_RUNS"] ?? "3");
const CONCURRENCY = Number(process.env["EVAL_CONCURRENCY"] ?? "2");
const CAP_USD = Number(process.env["EVAL_CONFIRM_COST"] ?? "0");
const OUTPUT_DIRECTORY = process.env["EVAL_OUT"] ?? "evals/memory-dream";
const NOW = "2026-12-03T01:00:00.000Z";
const TIME_ZONE = "Asia/Tokyo";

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

function applied(item: Item, change: DreamChange): Scored | undefined {
  const owners = item.messages.filter(({ role }) => role === "owner").map(({ text }) => text);
  const quoted = (quote: string | null) =>
    quote === null || owners.some((text) => textHoldsQuote(quote, text));
  if (change.action === "void") return { action: "void", number: change.number, text: "" };
  if (change.action === "forget")
    return { action: "forget", number: change.number, duplicateOf: change.duplicateOf, text: "" };
  if (!quoted(change.quote)) return undefined;
  return change.action === "save"
    ? { action: "save", text: change.text }
    : { action: "update", number: change.number, text: change.text };
}

async function changesFor(
  client: ReturnType<typeof chatToolClient>,
  item: Item,
): Promise<{ changes: Scored[]; raw: string }> {
  const { text: raw } = await client.reply([
    {
      role: "user",
      content: dreamPrompt({
        memories: item.memories,
        messages: item.messages,
        now: NOW,
        timeZone: TIME_ZONE,
      }),
    },
  ]);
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
    const model = chosenChatModel();
    const budget = createEvalBudget({ capUsd: CAP_USD, price: chatModelPrice(model) });
    const client = chatToolClient({ model, budget, session: "himawari-memory-dream-eval" });
    const runs: { id: string; changes: Scored[]; raw: string }[][] = [];
    for (let run = 0; run < RUNS; run += 1)
      runs.push(
        await mapLimit(dataset.items, CONCURRENCY, async (item) => ({
          id: item.id,
          ...(await changesFor(client, item)),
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
      `${JSON.stringify({ gateway: client.gateway, model, runs: RUNS, spentUsd: budget.spentUsd, passAll: scored.passAll, summary, failed: scored.questions.filter(({ ok }) => !ok), raw: runs }, null, 1)}\n`,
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
          model,
          spentUsd: Number(budget.spentUsd.toFixed(4)),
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
