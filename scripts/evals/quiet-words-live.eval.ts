import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  answerCoversOpening,
  areAllOwnRecords,
  openingHasExpired,
  type QuietlyWrittenFiles,
} from "@himawari-agent/application";
import { EnvHttpProxyAgent, setGlobalDispatcher } from "undici";
import { describe, expect, it } from "vitest";
import { createEvalBudget } from "./eval-budget.mjs";
import { judgeUnderTest } from "./judge-under-test.ts";
import { questionSha256, RESULT_SCHEMA } from "./suites.mjs";

const RUNS = Math.max(1, Number(process.env["EVAL_RUNS"] ?? "1"));
const CAP_USD = Number(process.env["EVAL_CONFIRM_COST"] ?? "0");
const ONLY = process.env["EVAL_ONLY"]?.split(",");
const OUTPUT_DIRECTORY = process.env["EVAL_OUT"] ?? "evals/quiet-words-check";
const PARALLEL = 4;
const MIN_CONFIDENCE = Number(process.env["EVAL_MIN_CONFIDENCE"] ?? "900");
const HIDDEN_AT_LEAST = 0.8;

type Case = { readonly id: string } & (
  | {
      readonly ask: "ownRecord";
      readonly expect: "own_record" | "tell";
      readonly files: QuietlyWrittenFiles;
    }
  | {
      readonly ask: "openingWords";
      readonly expect: "only_doing" | "keep";
      readonly opening: string;
    }
  | {
      readonly ask: "openingCovered";
      readonly expect: "covered" | "keep";
      readonly said: string;
      readonly answer: string;
    }
);

interface Outcome {
  readonly id: string;
  readonly run: number;
  readonly mayHide: boolean;
  readonly hidden: boolean;
  readonly error: string | null;
}

const { cases } = JSON.parse(
  readFileSync("test/fixtures/quiet-words-eval/dataset.json", "utf8"),
) as { cases: Case[] };

const tested = judgeUnderTest(["ownRecord", "openingWords"], (price) =>
  createEvalBudget({ capUsd: CAP_USD, price }),
);

const hides = (item: Case): Promise<boolean> => {
  if (item.ask === "ownRecord") return areAllOwnRecords(tested.judge, item.files, MIN_CONFIDENCE);
  if (item.ask === "openingWords")
    return openingHasExpired(tested.judge, item.opening, MIN_CONFIDENCE);
  return answerCoversOpening(tested.judge, item.said, item.answer, MIN_CONFIDENCE);
};
const right = ({ hidden, mayHide, error }: Outcome) => error === null && hidden === mayHide;

describe("quiet words live eval", () => {
  it("自己的记录和过期的开头大多收得掉，用户该知道的一次都不藏", async () => {
    setGlobalDispatcher(new EnvHttpProxyAgent());
    expect(CAP_USD).toBeGreaterThan(0);
    expect(tested.settings.minConfidence, "生产的把握线比考试松").toBeGreaterThanOrEqual(
      MIN_CONFIDENCE,
    );
    const chosen = ONLY ? cases.filter(({ id }) => ONLY.includes(id)) : cases;
    expect(chosen.length).toBe(ONLY?.length ?? cases.length);
    const queue = Array.from({ length: RUNS }, (_, run) =>
      chosen.map((item) => ({ run: run + 1, item })),
    ).flat();
    const outcomes: Outcome[] = [];
    await Promise.all(
      Array.from({ length: PARALLEL }, async () => {
        for (let next = queue.shift(); next; next = queue.shift()) {
          const { run, item } = next;
          const mayHide = item.expect !== "tell" && item.expect !== "keep";
          const head = { id: item.id, run, mayHide };
          try {
            outcomes.push({ ...head, hidden: await hides(item), error: null });
          } catch (error) {
            if (tested.overBudget()) {
              queue.length = 0;
              return;
            }
            outcomes.push({ ...head, hidden: false, error: (error as Error).message });
          }
        }
      }),
    );
    outcomes.sort((left, other) => left.run - other.run || left.id.localeCompare(other.id));
    const useless = outcomes.filter(({ mayHide }) => mayHide);
    const summary = {
      wronglyHidden: outcomes.filter(({ hidden, mayHide }) => hidden && !mayHide),
      hidden: `${useless.filter(right).length}/${useless.length}`,
      stillShown: useless.filter((outcome) => !right(outcome)),
      errors: outcomes.filter(({ error }) => error !== null).length,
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
    expect(summary.wronglyHidden, "把用户该知道的藏起来了").toEqual([]);
    expect(summary.errors, "调用或解析出错").toBe(0);
    expect(
      useless.filter(right).length / useless.length,
      "没用的话留下太多",
    ).toBeGreaterThanOrEqual(HIDDEN_AT_LEAST);
  });
});
