import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { repositoryRoot } from "../../test/fixtures/product-path-harness.ts";
import {
  datasetProblems,
  EVAL_RESULT_SCHEMA,
  questionSha256,
  scoreLongTask,
} from "./long-task-score.mjs";
import { openProductPathBench, PRODUCT_PATH_UPSTREAM, type Turn } from "./product-path-trial.ts";

const RUNS = Number(process.env["EVAL_RUNS"] ?? "1");
const ONLY = process.env["EVAL_ONLY"]?.split(",").filter(Boolean);
const CAP_USD = Number(process.env["EVAL_CONFIRM_COST"] ?? "0");
const ARTIFACT = process.env["HIMAWARI_TEST_ARTIFACT"];
const CONTEXT = process.env["HIMAWARI_TEST_CONTEXT"];
const OUTPUT_DIRECTORY = process.env["EVAL_OUT"] ?? ".ci-output/long-task";
const QUESTIONS_FILE = "test/fixtures/long-task-eval/questions.json";

interface LongTaskQuestion {
  readonly id: string;
  readonly message: string;
  readonly files?: readonly { readonly path: string; readonly content: string }[];
  readonly turns: readonly Turn[];
  readonly expect: Record<string, unknown>;
}

describe.skipIf(!(CAP_USD > 0) || !ARTIFACT || !CONTEXT)(
  "长任务多轮评测：真产品路径上做十几步的活，中途叫停、改主意、隔几轮再接着问（真实模型，会花钱）",
  () => {
    it("每道题装一份干净的 Himawari，按轮次发话，最后看回答和工作区里的文件", async () => {
      const dataset = JSON.parse(readFileSync(path.join(repositoryRoot, QUESTIONS_FILE), "utf8"));
      expect(datasetProblems(dataset)).toEqual([]);
      const questions = (dataset.questions as LongTaskQuestion[]).filter(
        (question) => !ONLY || ONLY.includes(question.id),
      );
      const bench = await openProductPathBench({
        artifact: ARTIFACT as string,
        context: CONTEXT as string,
      });
      let spent = 0;
      let costliestTrial = 0;
      const outcomes: {
        id: string;
        trials: {
          ok: boolean;
          reasons: readonly string[];
          ending: string;
          turnsSent: number;
          toolCalls: number;
          costUsd: number;
          answers: readonly string[];
          files: readonly string[];
          toolSteps: unknown;
          summary: unknown;
        }[];
      }[] = [];
      try {
        for (const question of questions) {
          const trials: (typeof outcomes)[number]["trials"] = [];
          for (let trial = 1; trial <= RUNS && spent + costliestTrial <= CAP_USD; trial += 1) {
            const outcome = await bench.run({
              id: question.id,
              trial,
              message: question.message,
              files: question.files,
              turns: question.turns,
            });
            spent += outcome.ledgerUsd;
            costliestTrial = Math.max(costliestTrial, outcome.ledgerUsd);
            const { ok, reasons } = scoreLongTask(question, outcome);
            const seeded = new Set((question.files ?? []).map((file) => file.path));
            trials.push({
              ok,
              reasons,
              ending: outcome.ending,
              turnsSent: outcome.turnsSent,
              toolCalls: outcome.toolCalls,
              costUsd: outcome.ledgerUsd,
              answers: outcome.answers,
              files: Object.keys(outcome.workspace).filter((file) => !seeded.has(file)),
              toolSteps: outcome.toolSteps,
              summary: outcome.summary,
            });
            console.log(
              `${question.id} 第 ${trial} 次 ${ok ? "过" : "不过"}${reasons.length ? ` ${reasons.join("；")}` : ""}（工具 ${outcome.toolCalls} 次，这次 $${outcome.ledgerUsd.toFixed(3)}，累计 $${spent.toFixed(3)}）`,
            );
          }
          if (trials.length < RUNS)
            console.log(
              `${question.id} 只跑了 ${trials.length}/${RUNS} 次：再跑一次预计超过上限 $${CAP_USD}（累计 $${spent.toFixed(3)}，最贵一次 $${costliestTrial.toFixed(3)}）`,
            );
          outcomes.push({ id: question.id, trials });
        }
      } finally {
        await bench.close();
      }
      mkdirSync(OUTPUT_DIRECTORY, { recursive: true });
      const stamp = new Date().toISOString().replace(/[:.]/gu, "-");
      writeFileSync(
        path.join(OUTPUT_DIRECTORY, `${stamp}.json`),
        `${JSON.stringify({ upstream: PRODUCT_PATH_UPSTREAM, runs: RUNS, spentUsd: spent, offeredTools: [...bench.offeredTools].sort(), outcomes }, null, 1)}\n`,
      );
      const ran = outcomes.filter((outcome) => outcome.trials.length > 0);
      const passed = ran.filter((outcome) => outcome.trials.every((trial) => trial.ok)).length;
      if (process.env["EVAL_RESULT"])
        writeFileSync(
          process.env["EVAL_RESULT"],
          `${JSON.stringify({
            schema: EVAL_RESULT_SCHEMA,
            metric: {
              name: "长任务多轮完成率",
              value: ran.length === 0 ? 0 : passed / ran.length,
              higherIsBetter: true,
            },
            questions: ran.map((outcome) => ({
              id: outcome.id,
              sha256: questionSha256(questions.find((question) => question.id === outcome.id)),
              ok: outcome.trials.every((trial) => trial.ok),
              trials: outcome.trials.length,
              passes: outcome.trials.filter((trial) => trial.ok).length,
            })),
          })}\n`,
        );
      expect(ran.length).toBeGreaterThan(0);
    });
  },
);
