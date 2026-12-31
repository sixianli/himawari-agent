import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { modelJobLimits } from "../../apps/agent-service/src/model-job-calls.ts";
import {
  type CascadeChanged,
  type CascadeDerivedMemory,
  type CascadeMemory,
  cascadePrompt,
  parseCascade,
} from "../../apps/agent-service/src/production-memory-cascade.ts";
import { measuredQuestion, type ScoredTrials, sittingOf } from "./exam-sitting.ts";
import { type Examinee, openExaminee } from "./examinee.ts";
import { scoreCascadeTrials } from "./memory-cascade-score.mjs";
import { questionSha256, RESULT_SCHEMA } from "./suites.mjs";

const RUNS = Number(process.env["EVAL_RUNS"] ?? "3");
const CONCURRENCY = Number(process.env["EVAL_CONCURRENCY"] ?? "2");
const CAP_USD = Number(process.env["EVAL_CONFIRM_COST"] ?? "0");
const OUTPUT_DIRECTORY = process.env["EVAL_OUT"] ?? "evals/memory-cascade";
const NOW = "2026-12-04T03:00:00.000Z";
const TIME_ZONE = "Asia/Tokyo";
interface Item {
  id: string;
  group: string;
  changed: CascadeChanged;
  derived: CascadeDerivedMemory[];
  related: CascadeMemory[];
  expect: { changes: unknown[] };
}

type Scored = { action: string; number?: number; text?: string };

const dataset = JSON.parse(
  readFileSync("test/fixtures/memory-cascade-eval/dataset.json", "utf8"),
) as { items: Item[] };
interface Answered {
  readonly changes: Scored[];
  readonly raw: string;
  readonly ms: number;
  readonly usd: number;
}

async function changesFor(examinee: Examinee, item: Item): Promise<Answered> {
  const { text: raw, ...measured } = await examinee.ask(
    cascadePrompt({
      changed: item.changed,
      derived: item.derived,
      related: item.related,
      now: NOW,
      timeZone: TIME_ZONE,
    }),
    modelJobLimits("memory-cascade"),
  );
  try {
    const parsed = parseCascade({
      output: raw,
      derived: new Set(item.derived.map(({ number }) => number)),
      related: new Set(item.related.map(({ number }) => number)),
    });
    return { changes: parsed.changes.map((change) => ({ ...change })), raw, ...measured };
  } catch {
    return { changes: [{ action: "invalid" }], raw, ...measured };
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

describe.skipIf(!(CAP_USD > 0))("级联修改的评测（真实模型，会花钱）", () => {
  it("每道题让模型看一条改动和它的下游、相关记忆，再核对该改的改了没有、该列的列了没有、不该动的动了没有", async () => {
    const examinee = await openExaminee({ capUsd: CAP_USD });
    const runs: (Answered & { id: string })[][] = [];
    try {
      for (let run = 0; run < RUNS; run += 1)
        runs.push(
          await mapLimit(dataset.items, CONCURRENCY, async (item) => ({
            id: item.id,
            ...(await changesFor(examinee, item)),
          })),
        );
    } finally {
      await examinee.close();
    }
    const { model } = examinee;
    const { spentUsd } = examinee.budget;
    const scored: ScoredTrials = scoreCascadeTrials(dataset, runs);
    const byId = new Map(dataset.items.map((item) => [item.id, item]));
    const summary = scored.runs.map(({ items: _items, ...metrics }) => metrics);
    mkdirSync(OUTPUT_DIRECTORY, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const file = path.join(OUTPUT_DIRECTORY, `${stamp}.json`);
    writeFileSync(
      file,
      `${JSON.stringify({ model, thinkingLevel: examinee.thinkingLevel, runs: RUNS, spentUsd, passAll: scored.passAll, summary, failed: scored.questions.filter(({ ok }) => !ok), raw: runs }, null, 1)}\n`,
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
            ...measuredQuestion(runs.flatMap((run) => run.filter(({ id }) => id === question.id))),
          })),
          ...sittingOf(examinee, dataset.items.length, spentUsd),
        })}\n`,
      );
    console.log(
      JSON.stringify(
        {
          file,
          model,
          spentUsd: Number(spentUsd.toFixed(4)),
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
