import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  type JudgmentAnswer,
  type VoiceSightChoice,
  VoiceSightJudgment,
  type VoiceSightQuestion,
  voiceSightKind,
} from "@himawari-agent/application";
import { EnvHttpProxyAgent, setGlobalDispatcher } from "undici";
import { describe, expect, it } from "vitest";
import { createEvalBudget } from "./eval-budget.mjs";
import { judgeUnderTest } from "./judge-under-test.ts";
import { scoreVoiceSight, type VoiceSightCase } from "./voice-sight-score.mjs";

const RUNS = Number(process.env["EVAL_RUNS"] ?? "3");
const CAP_USD = Number(process.env["EVAL_CONFIRM_COST"] ?? "0");
const OUTPUT_DIRECTORY = process.env["EVAL_OUT"] ?? "evals/voice-sight";
const ONLY = new Set((process.env["EVAL_ONLY"] ?? "").split(",").filter(Boolean));
const THRESHOLDS = [0, 500, 600, 700, 800, 900];
const PARALLEL = 6;

interface Case extends VoiceSightCase {
  readonly said: string;
  readonly alsoHeard: readonly string[];
  readonly before: VoiceSightQuestion["before"];
}

interface Outcome {
  readonly run: number;
  readonly case: Case;
  readonly answer: JudgmentAnswer<VoiceSightChoice> | null;
  readonly error: string | null;
}

const { cases } = JSON.parse(
  readFileSync("test/fixtures/voice-sight-eval/dataset.json", "utf8"),
) as { readonly cases: readonly Case[] };

describe("voice sight live eval", () => {
  it("该办的一件不漏，指着画面说的不当成闲聊，有危险的不交给看一眼就答的模型", async () => {
    setGlobalDispatcher(new EnvHttpProxyAgent());
    expect(CAP_USD).toBeGreaterThan(0);
    const tested = judgeUnderTest(["voiceSight"], (price) =>
      createEvalBudget({ capUsd: CAP_USD, price }),
    );
    const { minConfidence } = tested.settings;
    const judgment = new VoiceSightJudgment(tested.judge, minConfidence);
    const asked = cases.filter(({ id }) => ONLY.size === 0 || ONLY.has(id));
    const queue = Array.from({ length: RUNS }, (_, run) =>
      asked.map((item) => ({ run: run + 1, item })),
    ).flat();
    const outcomes: Outcome[] = [];
    await Promise.all(
      Array.from({ length: PARALLEL }, async () => {
        for (let next = queue.shift(); next; next = queue.shift()) {
          const { run, item } = next;
          const { said, alsoHeard, before } = item;
          try {
            const answer = await judgment.ask({ owner: { text: said, alsoHeard }, before });
            outcomes.push({ run, case: item, answer, error: null });
          } catch (error) {
            if (tested.overBudget()) {
              queue.length = 0;
              return;
            }
            outcomes.push({ run, case: item, answer: null, error: (error as Error).message });
          }
        }
      }),
    );
    outcomes.sort(
      (left, right) => left.case.id.localeCompare(right.case.id) || left.run - right.run,
    );
    const scoredAt = (threshold: number) =>
      scoreVoiceSight(
        outcomes.map(({ case: item, answer }) => ({
          case: item,
          kind: answer && voiceSightKind(answer, threshold),
        })),
      );
    const summary = scoredAt(minConfidence);
    const thresholds = THRESHOLDS.map((threshold) => ({ threshold, ...scoredAt(threshold) }));
    mkdirSync(OUTPUT_DIRECTORY, { recursive: true });
    writeFileSync(
      path.join(OUTPUT_DIRECTORY, "result.json"),
      `${JSON.stringify(
        {
          ...tested.described(),
          runs: RUNS,
          summary,
          thresholds,
          outcomes: outcomes.map(({ case: item, ...outcome }) => ({
            ...outcome,
            id: item.id,
            said: item.said,
            expect: item.expect,
          })),
        },
        null,
        2,
      )}\n`,
    );
    console.log(JSON.stringify({ ...tested.described(), summary, thresholds }, null, 2));
    tested.failWhenOverBudget();
    expect(summary.problems).toEqual([]);
  });
});
