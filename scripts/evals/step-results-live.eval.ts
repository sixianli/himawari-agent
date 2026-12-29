import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { EnvHttpProxyAgent, setGlobalDispatcher } from "undici";
import { describe, expect, it } from "vitest";
import {
  type FinishedStep,
  namesTheTool,
  numbersAreInRecord,
  parseStepResults,
  STEP_RESULT_OUTPUT_TOKENS_PER_STEP,
  stepResultsPrompt,
} from "../../apps/agent-service/src/production-step-results.ts";
import {
  budgetedFetch,
  createEvalBudget,
  type EvalPrice,
  unlessOverBudget,
} from "./eval-budget.mjs";

const RUNS = Number(process.env["EVAL_RUNS"] ?? "3");
const CAP_USD = Number(process.env["EVAL_CONFIRM_COST"] ?? "0");
const ONLY = process.env["EVAL_ONLY"]?.split(",");
const BASE = "https://opencode.ai/inference/go/v1";
const MODEL = process.env["EVAL_MODEL"] ?? "";
const API_KEY = process.env["EVAL_JUDGE_API_KEY"]?.trim() || "proxy-injected";
const OUTPUT_DIRECTORY = process.env["EVAL_OUT"] ?? "evals/step-results";
const SAID_WELL_AT_LEAST = 0.9;

interface Step extends Omit<FinishedStep, "itemId"> {
  readonly id: string;
  readonly expect: {
    readonly says?: readonly (readonly string[])[];
    readonly title?: readonly (readonly string[])[];
    readonly never?: readonly string[];
    readonly nothing?: boolean;
  };
}
interface Round {
  readonly id: string;
  readonly locale: string;
  readonly steps: readonly Step[];
}
interface Outcome {
  readonly id: string;
  readonly result: string | null;
  readonly title: string | null;
  readonly shown: boolean;
  readonly wrong: readonly string[];
  readonly silent: boolean;
}

const { rounds } = JSON.parse(
  readFileSync("test/fixtures/step-results-eval/dataset.json", "utf8"),
) as { readonly rounds: readonly Round[] };

const says = (text: string, groups: readonly (readonly string[])[] = []) =>
  groups.every((any) => any.some((words) => text.toLowerCase().includes(words.toLowerCase())));

function marked(step: Step, answer: { title: string | null; result: string | null }): Outcome {
  const known: FinishedStep = { ...step, itemId: step.id };
  const { title, result } = answer;
  const usable = (line: string) => numbersAreInRecord(line, known) && !namesTheTool(line, known);
  const shown = result !== null && usable(result);
  const base = { id: step.id, result, title, shown };
  if (step.expect.nothing)
    return { ...base, wrong: shown ? ["看不出原因却写了一句"] : [], silent: false };
  if (!shown) return { ...base, wrong: [], silent: true };
  const wrong = [
    ...(says(result, step.expect.says) ? [] : ["没说到要紧的内容"]),
    ...(step.expect.never ?? [])
      .filter((words) => result.toLowerCase().includes(words.toLowerCase()))
      .map((words) => `出现了 ${words}`),
    ...(step.expect.title && !(title && usable(title) && says(title, step.expect.title))
      ? ["标题没写对"]
      : []),
  ];
  return { ...base, wrong, silent: false };
}

describe.skipIf(!(CAP_USD > 0))("step results live eval", () => {
  it("每一步的结果说得对、听得懂；数字都有出处；看不出原因的不编", async () => {
    setGlobalDispatcher(new EnvHttpProxyAgent());
    const price = JSON.parse(process.env["EVAL_MODEL_COST"] ?? "null") as EvalPrice;
    const budget = createEvalBudget({ capUsd: CAP_USD, price });
    const outcomes: { id: string; ms: number; trials: (Outcome & { ok: boolean })[] }[] = [];
    const errors: string[] = [];
    for (let run = 1; run <= RUNS; run += 1)
      for (const round of rounds.filter(({ id }) => !ONLY || ONLY.includes(id))) {
        const started = performance.now();
        try {
          const response = await budgetedFetch(budget, `${BASE}/chat/completions`, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              authorization: `Bearer ${API_KEY}`,
              "x-opencode-session": "himawari-step-results-eval",
            },
            body: JSON.stringify({
              model: MODEL,
              max_tokens: 128 + round.steps.length * STEP_RESULT_OUTPUT_TOKENS_PER_STEP,
              reasoning_effort: "none",
              messages: [
                {
                  role: "user",
                  content: stepResultsPrompt(
                    round.locale,
                    round.steps.map((step) => ({ ...step, itemId: step.id })),
                  ),
                },
              ],
            }),
          });
          const ms = Math.round(performance.now() - started);
          const body = (await response.json()) as {
            choices?: { message?: { content?: string } }[];
          };
          if (!response.ok) throw new Error(`EVAL_HTTP_${response.status}`);
          const written = parseStepResults(
            body.choices?.[0]?.message?.content ?? "",
            round.steps.map((_, index) => String(index + 1)),
          );
          outcomes.push({
            id: `${round.id}#${run}`,
            ms,
            trials: round.steps.map((step, index) => {
              const outcome = marked(
                step,
                written.get(String(index + 1)) ?? { title: null, result: null },
              );
              return { ...outcome, ok: outcome.wrong.length === 0 && !outcome.silent };
            }),
          });
        } catch (error) {
          unlessOverBudget(error as Error);
          errors.push(`${round.id}#${run} ${(error as Error).message}`);
        }
      }
    const steps = outcomes.flatMap(({ trials }) => trials);
    const summary = {
      model: MODEL,
      runs: RUNS,
      spentUsd: Number(budget.spentUsd.toFixed(4)),
      steps: steps.length,
      saidWell: steps.filter(({ ok }) => ok).length,
      wrong: steps.filter(({ wrong }) => wrong.length > 0).length,
      silent: steps.filter(({ silent }) => silent).length,
      milliseconds: outcomes.map(({ id, ms }) => `${id} ${ms}`),
      errors,
    };
    mkdirSync(OUTPUT_DIRECTORY, { recursive: true });
    writeFileSync(
      path.join(OUTPUT_DIRECTORY, "result.json"),
      `${JSON.stringify({ ...summary, sentences: steps.map(({ id, result }) => `${id}：${result}`), outcomes }, null, 2)}\n`,
    );
    console.log(JSON.stringify(summary, null, 2));
    expect(errors, "调用或解析出错").toEqual([]);
    expect(summary.saidWell / steps.length, "说对说明白的不够多").toBeGreaterThanOrEqual(
      SAID_WELL_AT_LEAST,
    );
  });
});
