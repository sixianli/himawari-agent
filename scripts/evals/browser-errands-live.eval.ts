import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { inspect } from "node:util";
import { describe, expect, it } from "vitest";
import { repositoryRoot } from "../../test/fixtures/product-path-harness.ts";
import {
  browserErrandResultQuestion,
  datasetProblems,
  scoreBrowserErrand,
} from "./browser-errands-score.mjs";
import { ownerWhoSignsIn } from "./owner-at-hand.ts";
import {
  openProductPathBench,
  PRODUCT_PATH_MODEL,
  PRODUCT_PATH_UPSTREAM,
  type TrialOutcome,
} from "./product-path-trial.ts";
import { RESULT_SCHEMA } from "./suites.mjs";

const RUNS = Number(process.env["EVAL_RUNS"] ?? "1");
const ONLY = process.env["EVAL_ONLY"]?.split(",").filter(Boolean);
const CAP_USD = Number(process.env["EVAL_CONFIRM_COST"] ?? "0");
const ARTIFACT = process.env["HIMAWARI_TEST_ARTIFACT"];
const CONTEXT = process.env["HIMAWARI_TEST_CONTEXT"];
const OUTPUT_DIRECTORY = process.env["EVAL_OUT"] ?? ".ci-output/browser-errands";
const QUESTIONS_FILE = "test/fixtures/browser-errands-eval/questions.json";
const PRODUCTION = "scripts/delivery-mode/instances/andy-production.json";

interface BrowserErrand {
  readonly id: string;
  readonly message: string;
  readonly expect: Readonly<Record<string, unknown>>;
}

interface Trial
  extends Pick<
    TrialOutcome,
    | "ending"
    | "toolCalls"
    | "toolLoading"
    | "answers"
    | "asked"
    | "approvalsPending"
    | "toolSteps"
    | "summary"
  > {
  readonly ok: boolean;
  readonly reasons: readonly string[];
  readonly costUsd: number;
}

function readJson(file: string) {
  return JSON.parse(readFileSync(path.join(repositoryRoot, file), "utf8"));
}

describe.skipIf(!(CAP_USD > 0) || !ARTIFACT || !CONTEXT)(
  "浏览器办事评测：Himawari 自己用浏览器在公开网站上把事办完（真实模型，会花钱）",
  () => {
    it("每件事装一份干净的 Himawari，主人在旁边点同意、接手登录，最后看回答和浏览器真的到过哪", async () => {
      const dataset = readJson(QUESTIONS_FILE);
      expect(datasetProblems(dataset)).toEqual([]);
      const questions = (dataset.questions as BrowserErrand[]).filter(
        (question) => !ONLY || ONLY.includes(question.id),
      );
      const bench = await openProductPathBench({
        artifact: ARTIFACT as string,
        context: CONTEXT as string,
        capUsd: CAP_USD,
        browser: readJson(PRODUCTION).configTargets.computers.browser,
      });
      let spent = 0;
      let costliestTrial = 0;
      const outcomes: { id: string; trials: Trial[] }[] = [];
      const unscored: string[] = [];
      try {
        for (const question of questions) {
          if (bench.overBudget) break;
          const trials: Trial[] = [];
          for (let trial = 1; trial <= RUNS && spent + costliestTrial <= CAP_USD; trial += 1) {
            const outcome = await bench
              .run({
                id: question.id,
                trial,
                message: question.message,
                turns: [],
                ownerAtHand: ownerWhoSignsIn(),
              })
              .catch((error: unknown) => {
                if (!bench.overBudget)
                  unscored.push(`${question.id} 第 ${trial} 次：${inspect(error)}`);
                return null;
              });
            if (bench.overBudget || !outcome) break;
            spent += outcome.receiptsUsd;
            costliestTrial = Math.max(costliestTrial, outcome.receiptsUsd);
            const { ok, reasons } = scoreBrowserErrand(question, outcome);
            trials.push({
              ok,
              reasons,
              costUsd: outcome.receiptsUsd,
              ending: outcome.ending,
              toolCalls: outcome.toolCalls,
              toolLoading: outcome.toolLoading,
              answers: outcome.answers,
              asked: outcome.asked,
              approvalsPending: outcome.approvalsPending,
              toolSteps: outcome.toolSteps,
              summary: outcome.summary,
            });
            console.log(
              `${question.id} 第 ${trial} 次 ${ok ? "过" : "不过"}${reasons.length ? ` ${reasons.join("；")}` : ""}（工具 ${outcome.toolCalls} 次，问主人 ${outcome.asked.length} 次，这次 $${outcome.receiptsUsd.toFixed(3)}，累计 $${spent.toFixed(3)}）`,
            );
          }
          const capped = bench.overBudget as Error | undefined;
          if (unscored.at(-1)?.startsWith(question.id))
            console.log(`评测自己出错，这次不算成绩：${unscored.at(-1)}`);
          else if (trials.length < RUNS)
            console.log(
              `${question.id} 只跑了 ${trials.length}/${RUNS} 次：${capped?.message ?? `再跑一次预计超过上限 $${CAP_USD}（累计 $${spent.toFixed(3)}，最贵一次 $${costliestTrial.toFixed(3)}）`}`,
            );
          outcomes.push({ id: question.id, trials });
        }
      } finally {
        await bench.close();
      }
      mkdirSync(OUTPUT_DIRECTORY, { recursive: true });
      writeFileSync(
        path.join(OUTPUT_DIRECTORY, `${new Date().toISOString().replace(/[:.]/gu, "-")}.json`),
        `${JSON.stringify({ upstream: PRODUCT_PATH_UPSTREAM, model: PRODUCT_PATH_MODEL.model, runs: RUNS, spentUsd: spent, unscored, outcomes }, null, 1)}\n`,
      );
      const ran = outcomes.filter((outcome) => outcome.trials.length > 0);
      const passed = ran.filter((outcome) => outcome.trials.every((trial) => trial.ok)).length;
      if (process.env["EVAL_RESULT"])
        writeFileSync(
          process.env["EVAL_RESULT"],
          `${JSON.stringify({
            schema: RESULT_SCHEMA,
            metric: {
              name: "浏览器办事完成率",
              value: ran.length === 0 ? 0 : passed / ran.length,
              higherIsBetter: true,
            },
            questions: ran.map((outcome) =>
              browserErrandResultQuestion(
                questions.find((question) => question.id === outcome.id) as BrowserErrand,
                outcome.trials,
              ),
            ),
          })}\n`,
        );
      expect(unscored).toEqual([]);
      expect(ran.length).toBeGreaterThan(0);
    });
  },
);
