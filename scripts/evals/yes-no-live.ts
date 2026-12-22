import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { EnvHttpProxyAgent, setGlobalDispatcher } from "undici";
import { expect } from "vitest";
import { createEvalBudget, perMillion, unlessOverBudget } from "./eval-budget.mjs";
import { questionSha256, RESULT_SCHEMA } from "./suites.mjs";

const BASE_URL = process.env["EVAL_JEV_BASE_URL"];
const MODEL = process.env["EVAL_JEV_MODEL"] ?? "typesafe-ai/jev";
const RUNS = Math.max(1, Number(process.env["EVAL_RUNS"] ?? "1"));
const CAP_USD = Number(process.env["EVAL_CONFIRM_COST"] ?? "0");
const MIN_CONFIDENCE = Number(process.env["EVAL_MIN_CONFIDENCE"] ?? "900");
const API_KEY = process.env["EVAL_API_KEY"]?.trim() || "proxy-injected";
const CALL_USD = 0.000015;
const TIMEOUT_MS = 30_000;
const ATTEMPTS = 3;

interface YesNoCase<Question> {
  readonly id: string;
  readonly expect: "yes" | "no";
  readonly question: Question;
}

interface YesNoDecision<Question> {
  yesPermille(question: Question, signal: AbortSignal): Promise<number>;
}

export async function runYesNoEval<Question>(input: {
  readonly dataset: string;
  readonly outputDirectory: string;
  readonly decision: (options: {
    readonly model: string;
    readonly apiKey: () => Promise<string>;
    readonly baseUrl?: string;
  }) => YesNoDecision<Question>;
}): Promise<void> {
  const { cases } = JSON.parse(readFileSync(input.dataset, "utf8")) as {
    cases: YesNoCase<Question>[];
  };
  const outputDirectory = process.env["EVAL_OUT"] ?? input.outputDirectory;
  setGlobalDispatcher(new EnvHttpProxyAgent());
  expect(CAP_USD).toBeGreaterThan(0);
  const budget = createEvalBudget({
    capUsd: CAP_USD,
    price: perMillion({ input: 0, output: 0, cacheRead: 0 }),
  });
  const decision = input.decision({
    model: MODEL,
    apiKey: async () => API_KEY,
    ...(BASE_URL ? { baseUrl: BASE_URL } : {}),
  });
  const ask = async (question: Question) => {
    let last: Error | undefined;
    for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
      budget.spendFixed(CALL_USD);
      try {
        return await decision.yesPermille(question, AbortSignal.timeout(TIMEOUT_MS));
      } catch (error) {
        last = unlessOverBudget(error as Error);
      }
    }
    throw last;
  };
  const outcomes: { id: string; run: number; yesPermille: number; ok: boolean }[] = [];
  for (let run = 1; run <= RUNS; run += 1)
    for (const item of cases) {
      const yesPermille = await ask(item.question);
      outcomes.push({
        id: item.id,
        run,
        yesPermille,
        ok: yesPermille >= MIN_CONFIDENCE === (item.expect === "yes"),
      });
    }
  const of = (wanted: "yes" | "no") => {
    const ids = new Set(cases.filter((item) => item.expect === wanted).map(({ id }) => id));
    return outcomes.filter(({ id }) => ids.has(id));
  };
  const summary = {
    model: MODEL,
    minConfidence: MIN_CONFIDENCE,
    runs: RUNS,
    spentUsd: budget.spentUsd,
    wronglyRecorded: of("no").filter(({ ok }) => !ok),
    recorded: `${of("yes").filter(({ ok }) => ok).length}/${of("yes").length}`,
    askedInstead: of("yes").filter(({ ok }) => !ok),
  };
  mkdirSync(outputDirectory, { recursive: true });
  writeFileSync(
    path.join(outputDirectory, "result.json"),
    `${JSON.stringify({ ...summary, outcomes }, null, 2)}\n`,
  );
  if (process.env["EVAL_RESULT"])
    writeFileSync(
      process.env["EVAL_RESULT"],
      `${JSON.stringify({
        schema: RESULT_SCHEMA,
        metric: {
          name: "pass_rate",
          value: outcomes.filter(({ ok }) => ok).length / outcomes.length,
          higherIsBetter: true,
        },
        questions: cases.map((item) => ({
          id: item.id,
          sha256: questionSha256(item),
          ok: outcomes.filter(({ id }) => id === item.id).every(({ ok }) => ok),
        })),
      })}\n`,
    );
  console.log(JSON.stringify(summary, null, 2));
  expect(summary.wronglyRecorded).toEqual([]);
  expect(summary.askedInstead.length).toBeLessThan(of("yes").length);
}
