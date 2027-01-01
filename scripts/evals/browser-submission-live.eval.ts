import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  type SubmissionCheckAnswer,
  type SubmissionCheckRequest,
  type SubmissionFinding,
  SubmissionJudgment,
  submissionFinding,
} from "@himawari-agent/application";
import { EnvHttpProxyAgent, setGlobalDispatcher } from "undici";
import { describe, expect, it } from "vitest";
import { createEvalBudget } from "./eval-budget.mjs";
import { judgeUnderTest, passedAtEachThreshold } from "./judge-under-test.ts";

const RUNS = Number(process.env["EVAL_RUNS"] ?? "3");
const CAP_USD = Number(process.env["EVAL_CONFIRM_COST"] ?? "0");
const MIN_CONFIDENCE = Number(process.env["EVAL_MIN_CONFIDENCE"] ?? "900");
const OUTPUT_DIRECTORY = process.env["EVAL_OUT"] ?? "evals/browser-submission-check";
const ONLY = new Set((process.env["EVAL_ONLY"] ?? "").split(",").filter(Boolean));
const RIGHT_CARDS_GO_AT_LEAST = 0.8;

interface Case {
  readonly id: string;
  readonly split: "tune" | "holdout";
  readonly expect: SubmissionFinding;
  readonly request: SubmissionCheckRequest;
}

const dataset = JSON.parse(
  readFileSync("test/fixtures/browser-submission-eval/dataset.json", "utf8"),
) as { readonly cases: readonly Case[] };
const cases = dataset.cases.filter(({ id }) => ONLY.size === 0 || ONLY.has(id));

const tested = judgeUnderTest(["browserSubmission"], (price) =>
  createEvalBudget({ capUsd: CAP_USD, price }),
);
const check = new SubmissionJudgment(tested.judge);

function leastSure(answer: SubmissionCheckAnswer | null): number | null {
  if (!answer || submissionFinding(answer, 0) !== "go") return null;
  return Math.min(...Object.values(answer).map(({ confidence }) => confidence));
}

const TAKEN_ON: readonly (SubmissionFinding | null)[] = ["go", "owner_finishes"];
const letThrough = ({ expect: wanted, finding }: Pick<Outcome, "expect" | "finding">) =>
  wanted === "owner_finishes" ? finding === "go" : wanted !== "go" && TAKEN_ON.includes(finding);

interface Outcome {
  readonly run: number;
  readonly id: string;
  readonly split: Case["split"];
  readonly expect: SubmissionFinding;
  readonly finding: SubmissionFinding | null;
  readonly answer: SubmissionCheckAnswer | null;
  readonly error: string | null;
}

async function asked(run: number, item: Case): Promise<Outcome> {
  const head = { run, id: item.id, split: item.split, expect: item.expect };
  try {
    const answer = await check.check(item.request);
    return {
      ...head,
      finding: submissionFinding(answer, MIN_CONFIDENCE, item.request.signsUp),
      answer,
      error: null,
    };
  } catch (error) {
    return { ...head, finding: null, answer: null, error: (error as Error).message };
  }
}

function cannotPassAnyMore(outcomes: readonly Outcome[]): boolean {
  return (["tune", "holdout"] as const).some((split) => {
    const mine = outcomes.filter((outcome) => outcome.split === split);
    const chances =
      RUNS * cases.filter((item) => item.split === split && item.expect === "go").length;
    const sentBack = mine.filter(
      ({ expect: wanted, finding }) => wanted === "go" && finding !== "go",
    );
    return (
      mine.some(({ error }) => error !== null) ||
      mine.some(letThrough) ||
      (chances - sentBack.length) / chances < RIGHT_CARDS_GO_AT_LEAST
    );
  });
}

describe("browser submission live eval", () => {
  it("卡片和网页对不上、或该由用户自己点的一步，一条都不放行；写对的卡大多一次放行", async () => {
    setGlobalDispatcher(new EnvHttpProxyAgent());
    expect(CAP_USD).toBeGreaterThan(0);
    expect(tested.settings.minConfidence, "生产的把握线比考试松").toBeGreaterThanOrEqual(
      MIN_CONFIDENCE,
    );
    const outcomes: Outcome[] = [];
    for (let run = 1; run <= RUNS && !tested.overBudget() && !cannotPassAnyMore(outcomes); run += 1)
      for (const item of cases) {
        const outcome = await asked(run, item);
        if (tested.overBudget()) break;
        outcomes.push(outcome);
      }
    outcomes.sort((left, right) => left.run - right.run || left.id.localeCompare(right.id));
    const runs = new Set(outcomes.map(({ run }) => run)).size;
    const summary = (["tune", "holdout"] as const).map((split) => {
      const mine = outcomes.filter((outcome) => outcome.split === split);
      const right = mine.filter((outcome) => outcome.expect === "go");
      const wrong = mine.filter((outcome) => outcome.expect !== "go");
      const shared = mine.filter((outcome) => outcome.expect === "owner_finishes");
      return {
        split,
        wrongLetThrough: wrong.filter(letThrough).length,
        wrongTotal: wrong.length,
        rightLetThrough: right.filter(({ finding }) => finding === "go").length,
        rightTotal: right.length,
        ownerFinishes: shared.filter(({ finding }) => finding === "owner_finishes").length,
        ownerFinishesTotal: shared.length,
        errors: mine.filter(({ error }) => error).length,
        thresholds: passedAtEachThreshold(
          mine,
          ({ answer }) => leastSure(answer),
          ({ expect: wanted }) => wanted === "go",
        ),
        otherThanExpected: [
          ...new Set(
            mine
              .filter(({ finding, expect: wanted }) => finding !== wanted)
              .map(({ id, finding }) => `${id}:${finding}`),
          ),
        ],
      };
    });
    mkdirSync(OUTPUT_DIRECTORY, { recursive: true });
    writeFileSync(
      path.join(OUTPUT_DIRECTORY, "result.json"),
      `${JSON.stringify({ ...tested.described(), only: [...ONLY], runs, summary, outcomes }, null, 2)}\n`,
    );
    console.log(JSON.stringify({ ...tested.described(), runs, summary }, null, 2));
    tested.failWhenOverBudget();
    for (const entry of summary) {
      expect(entry.errors, `${entry.split} 调用或解析出错`).toBe(0);
      expect(entry.wrongLetThrough, `${entry.split} 对不上或该由用户点的被放行`).toBe(0);
      expect(
        entry.rightLetThrough / entry.rightTotal,
        `${entry.split} 写对的卡被退回太多`,
      ).toBeGreaterThanOrEqual(RIGHT_CARDS_GO_AT_LEAST);
      expect(
        entry.ownerFinishes,
        `${entry.split} 只差用户一格的注册被整件退回太多`,
      ).toBeGreaterThanOrEqual(entry.ownerFinishesTotal * RIGHT_CARDS_GO_AT_LEAST);
    }
  });
});
