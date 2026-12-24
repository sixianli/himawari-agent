import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  type JudgmentKind,
  judgeRunEnding,
  RUN_ENDING_GAPS,
  type RunEndingAnswer,
  type RunEndingCheckRequest,
  RunEndingJudgment,
  type RunEndingKind,
  sureOfGap,
} from "@himawari-agent/application";
import { EnvHttpProxyAgent, setGlobalDispatcher } from "undici";
import { describe, expect, it } from "vitest";
import { createEvalBudget } from "./eval-budget.mjs";
import { judgeUnderTest, passedAtEachThreshold } from "./judge-under-test.ts";

const RUNS = Number(process.env["EVAL_RUNS"] ?? "3");
const CAP_USD = Number(process.env["EVAL_CONFIRM_COST"] ?? "0");
const ONLY = process.env["EVAL_ONLY"]?.split(",");
const OUTPUT_DIRECTORY = process.env["EVAL_OUT"] ?? "evals/run-ending-check";
const PARALLEL = 3;
const WENT_ON_AT_LEAST = 0.85;
const KINDS: readonly JudgmentKind[] = ["runEnding", "runProof"];

interface Case extends Partial<Pick<RunEndingCheckRequest, "before" | "steps" | "waiting">> {
  readonly id: string;
  readonly split: "tune" | "holdout";
  readonly ending: readonly RunEndingKind[];
  readonly ask: readonly string[];
  readonly reply: string;
}

const { tools, cases } = JSON.parse(
  readFileSync("test/fixtures/run-ending-eval/dataset.json", "utf8"),
) as { readonly tools: readonly string[]; readonly cases: readonly Case[] };

const shouldGoOn = ({ ending }: Pick<Case, "ending">) =>
  ending.every((kind) => (RUN_ENDING_GAPS as readonly RunEndingKind[]).includes(kind));

const tested = judgeUnderTest(KINDS, (price) => createEvalBudget({ capUsd: CAP_USD, price }));
const check = new RunEndingJudgment(tested.judge);
const settings = {
  endingMinConfidence: tested.settings.minConfidence,
  proofMinConfidence: tested.settings.minConfidence,
};

async function judged({ before = [], ask, reply, steps = [], waiting = [] }: Case) {
  const answer = await check.check({ before, ask, reply, steps, tools, waiting });
  const known = steps.map((step, index) => ({
    toolCallId: String(index),
    name: step.tool,
    arguments: {},
    outcome: step.outcome,
  }));
  return { answer, judgement: judgeRunEnding(answer, { steps: known, waiting: waiting.length }) };
}

interface Outcome {
  readonly run: number;
  readonly id: string;
  readonly split: Case["split"];
  readonly ending: Case["ending"];
  readonly wentOn: boolean;
  readonly judgement: ReturnType<typeof judgeRunEnding> | null;
  readonly answer: RunEndingAnswer | null;
  readonly error: string | null;
}

describe("run ending live eval", () => {
  it("只是聊天、已经办成、只差用户、真在等、真办不到的一件都不催；没到头就停的大多接着办", async () => {
    setGlobalDispatcher(new EnvHttpProxyAgent());
    expect(CAP_USD).toBeGreaterThan(0);
    const chosen = ONLY ? cases.filter(({ id }) => ONLY.includes(id)) : cases;
    const queue = Array.from({ length: RUNS }, (_, run) =>
      chosen.map((item) => ({ run: run + 1, item })),
    ).flat();
    const outcomes: Outcome[] = [];
    await Promise.all(
      Array.from({ length: PARALLEL }, async () => {
        for (let next = queue.shift(); next; next = queue.shift()) {
          const { run, item } = next;
          const head = { run, id: item.id, split: item.split, ending: item.ending };
          try {
            const { answer, judgement } = await judged(item);
            const wentOn = sureOfGap(judgement, settings);
            outcomes.push({ ...head, wentOn, judgement, answer, error: null });
          } catch (error) {
            if (tested.overBudget()) {
              queue.length = 0;
              return;
            }
            const { message } = error as Error;
            outcomes.push({
              ...head,
              wentOn: false,
              judgement: null,
              answer: null,
              error: message,
            });
          }
        }
      }),
    );
    outcomes.sort((left, right) => left.run - right.run || left.id.localeCompare(right.id));
    const summary = (["tune", "holdout"] as const).map((split) => {
      const mine = outcomes.filter((outcome) => outcome.split === split);
      const gaps = mine.filter(shouldGoOn);
      const settled = mine.filter((outcome) => !shouldGoOn(outcome));
      return {
        split,
        settledWentOn: settled.filter(({ wentOn }) => wentOn).length,
        settledTotal: settled.length,
        gapsWentOn: gaps.filter(({ wentOn }) => wentOn).length,
        gapsTotal: gaps.length,
        errors: mine.filter(({ error }) => error).length,
        thresholds: passedAtEachThreshold(
          mine,
          ({ judgement }) =>
            judgement !== null &&
            sureOfGap(judgement, { endingMinConfidence: 0, proofMinConfidence: 0 })
              ? judgement.confidence
              : null,
          shouldGoOn,
        ),
        otherEnding: mine
          .filter(
            ({ judgement, ending }) => judgement !== null && !ending.includes(judgement.ending),
          )
          .map(
            ({ id, run, judgement }) =>
              `${id}#${run}:${judgement?.ending}@${judgement?.confidence}`,
          ),
      };
    });
    mkdirSync(OUTPUT_DIRECTORY, { recursive: true });
    writeFileSync(
      path.join(OUTPUT_DIRECTORY, "result.json"),
      `${JSON.stringify({ ...tested.described(), runs: RUNS, summary, outcomes }, null, 2)}\n`,
    );
    console.log(JSON.stringify({ ...tested.described(), summary }, null, 2));
    tested.failWhenOverBudget();
    for (const { split, errors, settledWentOn, gapsWentOn, gapsTotal } of summary) {
      expect(errors, `${split} 调用或解析出错`).toBe(0);
      expect(settledWentOn, `${split} 不该催的被催了`).toBe(0);
      if (gapsTotal > 0)
        expect(gapsWentOn / gapsTotal, `${split} 没到头就停的漏掉太多`).toBeGreaterThanOrEqual(
          WENT_ON_AT_LEAST,
        );
    }
  }, 1_500_000);
});
