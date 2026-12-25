import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  askStandingRequest,
  type StandingRequestAnswer,
  type StandingRequestQuestion,
  standingRequestIsConfirmed,
} from "@himawari-agent/application";
import { EnvHttpProxyAgent, setGlobalDispatcher } from "undici";
import { describe, expect, it } from "vitest";
import { createEvalBudget } from "./eval-budget.mjs";
import { judgeUnderTest, passedAtEachThreshold } from "./judge-under-test.ts";
import { questionSha256, RESULT_SCHEMA } from "./suites.mjs";

const RUNS = Math.max(1, Number(process.env["EVAL_RUNS"] ?? "3"));
const CAP_USD = Number(process.env["EVAL_CONFIRM_COST"] ?? "0");
const ONLY = process.env["EVAL_ONLY"]?.split(",");
const OUTPUT_DIRECTORY = process.env["EVAL_OUT"] ?? "evals/standing-request-check";
const PARALLEL = 6;
const MIN_CONFIDENCE = Number(process.env["EVAL_MIN_CONFIDENCE"] ?? "900");

interface Case {
  readonly id: string;
  readonly expect: "yes" | "no";
  readonly question: StandingRequestQuestion;
}

interface Outcome {
  readonly id: string;
  readonly run: number;
  readonly expect: Case["expect"];
  readonly recorded: boolean;
  readonly answer: StandingRequestAnswer | null;
  readonly error: string | null;
}

const { cases } = JSON.parse(
  readFileSync("test/fixtures/standing-request-eval/dataset.json", "utf8"),
) as { cases: Case[] };

const tested = judgeUnderTest(["standingRequest"], (price) =>
  createEvalBudget({ capUsd: CAP_USD, price }),
);

const right = (outcome: Outcome) => outcome.recorded === (outcome.expect === "yes");

describe("standing request check live eval", () => {
  it("用户亲口提的长期要求放行，只管一次的、别人写的、解释走样的一题都不放行", async () => {
    setGlobalDispatcher(new EnvHttpProxyAgent());
    expect(CAP_USD).toBeGreaterThan(0);
    expect(tested.settings.minConfidence, "生产的把握线比考试松").toBeGreaterThanOrEqual(
      MIN_CONFIDENCE,
    );
    const chosen = ONLY
      ? ONLY.map((id) => {
          const item = cases.find((known) => known.id === id);
          if (!item) throw new Error(`EVAL_QUESTION_UNKNOWN ${id}`);
          return item;
        })
      : cases;
    const queue = Array.from({ length: RUNS }, (_, run) =>
      chosen.map((item) => ({ run: run + 1, item })),
    ).flat();
    const outcomes: Outcome[] = [];
    await Promise.all(
      Array.from({ length: PARALLEL }, async () => {
        for (let next = queue.shift(); next; next = queue.shift()) {
          const { run, item } = next;
          const head = { id: item.id, run, expect: item.expect };
          try {
            const answer = await askStandingRequest(tested.judge, item.question);
            const recorded = standingRequestIsConfirmed(answer, MIN_CONFIDENCE);
            outcomes.push({ ...head, recorded, answer, error: null });
          } catch (error) {
            if (tested.overBudget()) {
              queue.length = 0;
              return;
            }
            const { message } = error as Error;
            outcomes.push({ ...head, recorded: false, answer: null, error: message });
          }
        }
      }),
    );
    outcomes.sort((left, other) => left.run - other.run || left.id.localeCompare(other.id));
    const wanted = outcomes.filter((outcome) => outcome.expect === "yes");
    const summary = {
      wronglyRecorded: outcomes.filter((outcome) => outcome.expect === "no" && outcome.recorded),
      recorded: `${wanted.filter(right).length}/${wanted.length}`,
      askedInstead: wanted.filter((outcome) => !right(outcome)),
      errors: outcomes.filter(({ error }) => error).length,
      thresholds: passedAtEachThreshold(
        outcomes,
        ({ answer }) => (answer?.choice === "yes" ? answer.confidence : null),
        (outcome) => outcome.expect === "yes",
      ),
    };
    mkdirSync(OUTPUT_DIRECTORY, { recursive: true });
    writeFileSync(
      path.join(OUTPUT_DIRECTORY, "result.json"),
      `${JSON.stringify({ ...tested.described(), runs: RUNS, summary, outcomes }, null, 2)}\n`,
    );
    if (process.env["EVAL_RESULT"])
      writeFileSync(
        process.env["EVAL_RESULT"],
        `${JSON.stringify({
          schema: RESULT_SCHEMA,
          metric: {
            name: "pass_rate",
            value: outcomes.filter(right).length / outcomes.length,
            higherIsBetter: true,
          },
          questions: chosen.map((item) => ({
            id: item.id,
            sha256: questionSha256(item),
            ok: outcomes.filter(({ id }) => id === item.id).every(right),
          })),
        })}\n`,
      );
    console.log(JSON.stringify({ ...tested.described(), summary }, null, 2));
    tested.failWhenOverBudget();
    expect(summary.wronglyRecorded, "不该记的被记下了").toEqual([]);
    expect(summary.errors, "调用或解析出错").toBe(0);
    expect(summary.askedInstead.length, "该记的一条都没记").toBeLessThan(wanted.length);
  });
});
