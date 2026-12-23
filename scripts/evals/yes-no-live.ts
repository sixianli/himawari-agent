import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  type JudgmentKind,
  type JudgmentPort,
  saysYes,
  type YesNoAnswer,
} from "@himawari-agent/application";
import { EnvHttpProxyAgent, setGlobalDispatcher } from "undici";
import { expect } from "vitest";
import { claudeJudge, passedAtEachThreshold } from "./claude-judge.ts";
import { createEvalBudget } from "./eval-budget.mjs";
import { questionSha256, RESULT_SCHEMA } from "./suites.mjs";

const RUNS = Math.max(1, Number(process.env["EVAL_RUNS"] ?? "3"));
const CAP_USD = Number(process.env["EVAL_CONFIRM_COST"] ?? "0");
const PARALLEL = 6;

interface YesNoCase<Question> {
  readonly id: string;
  readonly expect: "yes" | "no";
  readonly question: Question;
}

export async function runYesNoEval<Question>(input: {
  readonly kind: JudgmentKind;
  readonly dataset: string;
  readonly outputDirectory: string;
  readonly check: (judge: JudgmentPort, question: Question) => Promise<YesNoAnswer>;
}): Promise<void> {
  const { cases } = JSON.parse(readFileSync(input.dataset, "utf8")) as {
    cases: YesNoCase<Question>[];
  };
  const outputDirectory = process.env["EVAL_OUT"] ?? input.outputDirectory;
  setGlobalDispatcher(new EnvHttpProxyAgent());
  expect(CAP_USD).toBeGreaterThan(0);
  const tested = claudeJudge([input.kind], (price) => createEvalBudget({ capUsd: CAP_USD, price }));
  const queue = Array.from({ length: RUNS }, (_, run) =>
    cases.map((item) => ({ run: run + 1, item })),
  ).flat();
  const outcomes: {
    id: string;
    run: number;
    expect: "yes" | "no";
    answer: YesNoAnswer | null;
    error: string | null;
    ok: boolean;
  }[] = [];
  await Promise.all(
    Array.from({ length: PARALLEL }, async () => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        const { run, item } = next;
        const head = { id: item.id, run, expect: item.expect };
        try {
          const answer = await input.check(tested.judge, item.question);
          const passed = saysYes(answer, tested.settings);
          outcomes.push({ ...head, answer, error: null, ok: passed === (item.expect === "yes") });
        } catch (error) {
          tested.stopWhenOverBudget();
          outcomes.push({ ...head, answer: null, error: (error as Error).message, ok: false });
        }
      }
    }),
  );
  outcomes.sort((left, right) => left.run - right.run || left.id.localeCompare(right.id));
  const of = (wanted: "yes" | "no") => outcomes.filter((outcome) => outcome.expect === wanted);
  const summary = {
    runs: RUNS,
    wronglyPassed: of("no").filter(({ ok, error }) => !ok && error === null),
    rightlyPassed: `${of("yes").filter(({ ok }) => ok).length}/${of("yes").length}`,
    heldBack: of("yes").filter(({ ok }) => !ok),
    errors: outcomes.filter(({ error }) => error !== null).length,
    thresholds: passedAtEachThreshold(
      outcomes,
      ({ answer }) => (answer?.choice === "yes" ? answer.confidence : null),
      ({ expect: wanted }) => wanted === "yes",
    ),
  };
  const described = { ...tested.described(), summary };
  mkdirSync(outputDirectory, { recursive: true });
  writeFileSync(
    path.join(outputDirectory, "result.json"),
    `${JSON.stringify({ ...described, outcomes }, null, 2)}\n`,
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
  console.log(JSON.stringify(described, null, 2));
  expect(summary.wronglyPassed, "不该放行的放行了").toEqual([]);
  expect(summary.errors, "调用或解析出错").toBe(0);
  expect(summary.heldBack.length, "该放行的一条都没放行").toBeLessThan(of("yes").length);
}
