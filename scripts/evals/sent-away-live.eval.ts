import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  askWhetherSentAway,
  isSentAway,
  type JudgmentAnswer,
  type SaidInCall,
} from "@himawari-agent/application";
import { EnvHttpProxyAgent, setGlobalDispatcher } from "undici";
import { describe, expect, it } from "vitest";
import { createEvalBudget } from "./eval-budget.mjs";
import { judgeUnderTest, passedAtEachThreshold } from "./judge-under-test.ts";
import { questionSha256, RESULT_SCHEMA } from "./suites.mjs";

const RUNS = Math.max(1, Number(process.env["EVAL_RUNS"] ?? "3"));
const CAP_USD = Number(process.env["EVAL_CONFIRM_COST"] ?? "0");
const ONLY = process.env["EVAL_ONLY"]?.split(",");
const OUTPUT_DIRECTORY = process.env["EVAL_OUT"] ?? "evals/sent-away-check";
const PARALLEL = 6;
const MIN_CONFIDENCE = Number(process.env["EVAL_MIN_CONFIDENCE"] ?? "900");
const RECOGNISED_AT_LEAST = 0.9;

interface Case {
  readonly id: string;
  readonly expect: "leaves" | "stays";
  readonly question: SaidInCall;
}

interface Outcome {
  readonly id: string;
  readonly run: number;
  readonly expect: Case["expect"];
  readonly hangsUp: boolean;
  readonly answer: JudgmentAnswer | null;
  readonly tookMs: number;
  readonly error: string | null;
}

const { cases } = JSON.parse(readFileSync("test/fixtures/sent-away-eval/dataset.json", "utf8")) as {
  cases: Case[];
};

const tested = judgeUnderTest(["sentAway"], (price) =>
  createEvalBudget({ capUsd: CAP_USD, price }),
);
const right = ({ hangsUp, expect: wanted }: Outcome) => hangsUp === (wanted === "leaves");
const at = (sorted: readonly number[], share: number) =>
  Math.round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))] ?? 0);

describe("sent away live eval", () => {
  it("叫它走的大多认得出，别的话一次都不挂", async () => {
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
          const asked = performance.now();
          const tookMs = () => Math.round(performance.now() - asked);
          try {
            const answer = await askWhetherSentAway(tested.judge, item.question);
            const hangsUp = isSentAway(answer, MIN_CONFIDENCE);
            outcomes.push({ ...head, hangsUp, answer, tookMs: tookMs(), error: null });
          } catch (error) {
            if (tested.overBudget()) {
              queue.length = 0;
              return;
            }
            const { message } = error as Error;
            outcomes.push({
              ...head,
              hangsUp: false,
              answer: null,
              tookMs: tookMs(),
              error: message,
            });
          }
        }
      }),
    );
    outcomes.sort((left, other) => left.run - other.run || left.id.localeCompare(other.id));
    const leaving = outcomes.filter((outcome) => outcome.expect === "leaves");
    const recognised = leaving.filter(right);
    const took = outcomes.map(({ tookMs }) => tookMs).sort((left, other) => left - other);
    const summary = {
      wronglyHungUp: outcomes.filter((outcome) => outcome.hangsUp && !right(outcome)),
      recognised: `${recognised.length}/${leaving.length}`,
      leftToTheMainModel: leaving.filter((outcome) => !right(outcome)),
      tookMs: { median: at(took, 0.5), p90: at(took, 0.9) },
      errors: outcomes.filter(({ error }) => error).length,
      thresholds: passedAtEachThreshold(
        outcomes,
        ({ answer }) => (answer?.choice === "leaves" ? answer.confidence : null),
        (outcome) => outcome.expect === "leaves",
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
    expect(summary.wronglyHungUp, "不该挂的挂了").toEqual([]);
    expect(summary.errors, "调用或解析出错").toBe(0);
    expect(
      recognised.length / Math.max(1, leaving.length),
      "叫它走认不出，还得等主对话",
    ).toBeGreaterThanOrEqual(ONLY && leaving.length === 0 ? 0 : RECOGNISED_AT_LEAST);
  });
});
