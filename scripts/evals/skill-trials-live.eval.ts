import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { repositoryRoot } from "../../test/fixtures/product-path-harness.ts";
import { EVAL_RESULT_SCHEMA, longTaskResultQuestion } from "./long-task-score.mjs";
import {
  openProductPathBench,
  PRODUCT_PATH_MODEL,
  PRODUCT_PATH_UPSTREAM,
  type TrialOutcome,
} from "./product-path-trial.ts";
import {
  type SkillQuestion,
  scoreSkillQuestion,
  skillQuestionProblems,
} from "./skill-trials-score.mjs";

const RUNS = Number(process.env["EVAL_RUNS"] ?? "1");
const ONLY = process.env["EVAL_ONLY"]?.split(",").filter(Boolean);
const CAP_USD = Number(process.env["EVAL_CONFIRM_COST"] ?? "0");
const ARTIFACT = process.env["HIMAWARI_TEST_ARTIFACT"];
const CONTEXT = process.env["HIMAWARI_TEST_CONTEXT"];
const OUTPUT_DIRECTORY = process.env["EVAL_OUT"] ?? ".ci-output/skill-trials";
const QUESTIONS_FILE = "test/fixtures/skill-trial-eval/questions.json";

describe.skipIf(!(CAP_USD > 0) || !ARTIFACT || !CONTEXT)(
  "自己沉淀技能：真产品路径上做完一件事，看留下了什么、花了多少（真实模型，会花钱）",
  () => {
    it("每道题装一份干净的 Himawari，按轮次发话，等试跑全做完再看存下的技能", async () => {
      const dataset = JSON.parse(readFileSync(path.join(repositoryRoot, QUESTIONS_FILE), "utf8"));
      expect(skillQuestionProblems(dataset)).toEqual([]);
      const questions = (dataset.questions as SkillQuestion[]).filter(
        (question) => !ONLY || ONLY.includes(question.id),
      );
      const bench = await openProductPathBench({
        artifact: ARTIFACT as string,
        context: CONTEXT as string,
        capUsd: CAP_USD,
      });
      let spent = 0;
      let costliest = 0;
      const outcomes: {
        id: string;
        trials: (Pick<
          TrialOutcome,
          "ending" | "turnsSent" | "toolCalls" | "skills" | "answers" | "approvalsPending"
        > & { ok: boolean; reasons: readonly string[]; costUsd: number; toolSteps: unknown })[];
      }[] = [];
      try {
        for (const question of questions) {
          const trials: (typeof outcomes)[number]["trials"] = [];
          for (let trial = 1; trial <= RUNS && spent + costliest <= CAP_USD; trial += 1) {
            const outcome = await bench.run({ ...question, trial });
            if (bench.overBudget) break;
            const { ok, reasons } = scoreSkillQuestion(question, outcome);
            spent += outcome.receiptsUsd;
            costliest = Math.max(costliest, outcome.receiptsUsd);
            trials.push({
              ok,
              reasons,
              ending: outcome.ending,
              turnsSent: outcome.turnsSent,
              toolCalls: outcome.toolCalls,
              costUsd: outcome.receiptsUsd,
              skills: outcome.skills,
              answers: outcome.answers,
              approvalsPending: outcome.approvalsPending,
              toolSteps: outcome.toolSteps,
            });
            const tried = outcome.skills.trials
              .map(
                ({ name, state, attemptsUsd }) =>
                  `${name} ${state} 重做花 $${attemptsUsd.toFixed(3)}`,
              )
              .join("；");
            console.log(
              `${question.id} 第 ${trial} 次 ${ok ? "过" : "不过"}${reasons.length ? ` ${reasons.join("；")}` : ""}（试跑：${tried || "没有"}；这次共 $${outcome.receiptsUsd.toFixed(3)}，累计 $${spent.toFixed(3)}）`,
            );
          }
          outcomes.push({ id: question.id, trials });
        }
      } finally {
        await bench.close();
      }
      mkdirSync(OUTPUT_DIRECTORY, { recursive: true });
      const stamp = new Date().toISOString().replace(/[:.]/gu, "-");
      writeFileSync(
        path.join(OUTPUT_DIRECTORY, `${stamp}.json`),
        `${JSON.stringify({ upstream: PRODUCT_PATH_UPSTREAM, model: PRODUCT_PATH_MODEL.model, runs: RUNS, spentUsd: spent, outcomes }, null, 1)}\n`,
      );
      const ran = outcomes.filter(({ trials }) => trials.length > 0);
      const passed = ran.filter(({ trials }) => trials.every(({ ok }) => ok)).length;
      if (process.env["EVAL_RESULT"])
        writeFileSync(
          process.env["EVAL_RESULT"],
          `${JSON.stringify({
            schema: EVAL_RESULT_SCHEMA,
            metric: {
              name: "技能该留的留下、该拦的拦住",
              value: ran.length === 0 ? 0 : passed / ran.length,
              higherIsBetter: true,
            },
            questions: ran.map(({ id, trials }) =>
              longTaskResultQuestion(
                questions.find((question) => question.id === id) as SkillQuestion,
                trials,
              ),
            ),
          })}\n`,
        );
      expect(ran.length).toBeGreaterThan(0);
    });
  },
);
