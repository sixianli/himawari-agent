import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { modelJobLimits } from "../../apps/agent-service/src/model-job-calls.ts";
import {
  type FinishedStep,
  namesTheTool,
  numbersAreInRecord,
  parseStepResults,
  stepResultsPrompt,
} from "../../apps/agent-service/src/production-step-results.ts";
import { unlessOverBudget } from "./eval-budget.mjs";
import { measuredQuestion, sittingOf } from "./exam-sitting.ts";
import { openExaminee } from "./examinee.ts";
import { oneLine, QUESTION_REASON_LIMIT, questionSha256, RESULT_SCHEMA } from "./suites.mjs";

const RUNS = Number(process.env["EVAL_RUNS"] ?? "3");
const CAP_USD = Number(process.env["EVAL_CONFIRM_COST"] ?? "0");
const ONLY = process.env["EVAL_ONLY"]?.split(",");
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
    const examinee = await openExaminee({ capUsd: CAP_USD });
    const { budget } = examinee;
    const outcomes: {
      id: string;
      round: string;
      ms: number;
      usd: number;
      trials: (Outcome & { ok: boolean })[];
    }[] = [];
    const errors: string[] = [];
    for (let run = 1; run <= RUNS; run += 1)
      for (const round of rounds.filter(({ id }) => !ONLY || ONLY.includes(id))) {
        try {
          const { text, ms, usd } = await examinee.ask(
            stepResultsPrompt(
              round.locale,
              round.steps.map((step) => ({ ...step, itemId: step.id })),
            ),
            modelJobLimits("step-results", round.steps.length),
          );
          const written = parseStepResults(
            text,
            round.steps.map((_, index) => String(index + 1)),
          );
          outcomes.push({
            id: `${round.id}#${run}`,
            round: round.id,
            ms,
            usd,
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
    await examinee.close();
    const steps = outcomes.flatMap(({ trials }) => trials);
    const summary = {
      model: examinee.model,
      thinkingLevel: examinee.thinkingLevel,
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
    const answered = rounds
      .map((round) => ({ round, trials: outcomes.filter((outcome) => outcome.round === round.id) }))
      .filter(({ trials }) => trials.length === RUNS);
    if (process.env["EVAL_RESULT"] && answered.length > 0)
      writeFileSync(
        process.env["EVAL_RESULT"],
        `${JSON.stringify({
          schema: RESULT_SCHEMA,
          metric: {
            name: "step-results.saidWellRate",
            value: summary.saidWell / steps.length,
            higherIsBetter: true,
          },
          questions: answered.map(({ round, trials }) => {
            const missed = trials.flatMap((trial) => trial.trials.filter(({ ok }) => !ok));
            return {
              id: round.id,
              sha256: questionSha256(round),
              ok: missed.length === 0,
              trials: RUNS,
              passes: trials.filter((trial) => trial.trials.every(({ ok }) => ok)).length,
              ...(missed.length > 0
                ? {
                    reason: oneLine(
                      missed
                        .map(({ id, wrong }) => `${id}：${wrong.join("、") || "没写出来"}`)
                        .join("；"),
                      QUESTION_REASON_LIMIT,
                    ),
                  }
                : {}),
              ...measuredQuestion(trials),
            };
          }),
          ...sittingOf(examinee, rounds.length, budget.spentUsd),
        })}\n`,
      );
    expect(errors, "调用或解析出错").toEqual([]);
    expect(summary.saidWell / steps.length, "说对说明白的不够多").toBeGreaterThanOrEqual(
      SAID_WELL_AT_LEAST,
    );
  });
});
