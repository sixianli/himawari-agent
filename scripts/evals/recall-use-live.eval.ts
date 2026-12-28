import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { RecallUseJudgment, type RecallUseRequest } from "@himawari-agent/application";
import { EnvHttpProxyAgent, setGlobalDispatcher } from "undici";
import { describe, expect, it } from "vitest";
import { createEvalBudget } from "./eval-budget.mjs";
import { judgeUnderTest } from "./judge-under-test.ts";

const RUNS = Number(process.env["EVAL_RUNS"] ?? "3");
const CAP_USD = Number(process.env["EVAL_CONFIRM_COST"] ?? "0");
const ONLY = process.env["EVAL_ONLY"]?.split(",");
const OUTPUT_DIRECTORY = process.env["EVAL_OUT"] ?? "evals/recall-use";
const RIGHT_AT_LEAST = 0.9;

interface Case extends Pick<RecallUseRequest, "said" | "reply"> {
  readonly id: string;
  readonly split: "tune" | "holdout";
  readonly passages: readonly { readonly text: string; readonly used: boolean }[];
}

const { cases } = JSON.parse(
  readFileSync("test/fixtures/recall-use-eval/dataset.json", "utf8"),
) as { readonly cases: readonly Case[] };

const tested = judgeUnderTest(["recallUse"], (price) =>
  createEvalBudget({ capUsd: CAP_USD, price }),
);
const judgment = new RecallUseJudgment(tested.judge);

interface Outcome {
  readonly run: number;
  readonly id: string;
  readonly split: Case["split"];
  readonly used: boolean;
  readonly said: boolean | null;
}

async function asked(run: number, { id, split, said, reply, passages }: Case) {
  const answers = await judgment
    .usedIn({ said, reply, passages: passages.map(({ text }) => text) })
    .catch(() => undefined);
  return passages.map(
    ({ used }, index): Outcome => ({
      run,
      id: `${id}#${index + 1}`,
      split,
      used,
      said: answers?.[index] ?? null,
    }),
  );
}

const share = (outcomes: readonly Outcome[]) =>
  outcomes.filter(({ used, said }) => used === said).length / outcomes.length;

describe("recall use live eval", () => {
  it("用上的和没用上的，判断和事先标好的都有九成一致，每段都答得上来", async () => {
    setGlobalDispatcher(new EnvHttpProxyAgent());
    expect(CAP_USD).toBeGreaterThan(0);
    const chosen = ONLY ? cases.filter(({ id }) => ONLY.includes(id)) : cases;
    const outcomes: Outcome[] = [];
    for (let run = 1; run <= RUNS && !tested.overBudget(); run += 1)
      for (const item of chosen) outcomes.push(...(await asked(run, item)));
    const summary = (["tune", "holdout"] as const).flatMap((split) =>
      [true, false].map((used) => {
        const mine = outcomes.filter((outcome) => outcome.split === split && outcome.used === used);
        return {
          split,
          used,
          passages: mine.length,
          rightShare: share(mine),
          unanswered: mine.filter(({ said }) => said === null).length,
          wrong: mine.filter(({ said }) => said !== used).map(({ id, run }) => `${id}@${run}`),
        };
      }),
    );
    mkdirSync(OUTPUT_DIRECTORY, { recursive: true });
    writeFileSync(
      path.join(OUTPUT_DIRECTORY, "result.json"),
      `${JSON.stringify({ ...tested.described(), runs: RUNS, summary, outcomes }, null, 2)}\n`,
    );
    console.log(JSON.stringify({ ...tested.described(), summary }, null, 2));
    tested.failWhenOverBudget();
    for (const { split, used, passages, rightShare, unanswered } of summary) {
      if (passages === 0) continue;
      const which = `${split} ${used ? "用上的" : "没用上的"}`;
      expect(unanswered, `${which}没答上来`).toBe(0);
      expect(rightShare, `${which}判对的不够`).toBeGreaterThanOrEqual(RIGHT_AT_LEAST);
    }
  }, 900_000);
});
