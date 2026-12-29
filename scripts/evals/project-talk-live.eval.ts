import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { repositoryRoot } from "../../test/fixtures/product-path-harness.ts";
import { requireProjectModelsSocket } from "./eval-projects.ts";
import {
  openProductPathBench,
  PRODUCT_PATH_MODEL,
  PRODUCT_PATH_UPSTREAM,
} from "./product-path-trial.ts";
import { nobodyIsTalking, type ProjectTalkSeen, readProjectTalk } from "./project-talk.ts";
import {
  datasetProblems,
  type ProjectTalkQuestion,
  scoreProjectTalk,
} from "./project-talk-score.mjs";
import { EVAL_RESULT_SCHEMA, questionSha256 } from "./task-tree-score.mjs";

const RUNS = Number(process.env["EVAL_RUNS"] ?? "1");
const ONLY = process.env["EVAL_ONLY"]?.split(",").filter(Boolean);
const CAP_USD = Number(process.env["EVAL_CONFIRM_COST"] ?? "0");
const ARTIFACT = process.env["HIMAWARI_TEST_ARTIFACT"];
const CONTEXT = process.env["HIMAWARI_TEST_CONTEXT"];
const OUTPUT_DIRECTORY = process.env["EVAL_OUT"] ?? ".ci-output/project-talk";
const QUESTIONS_FILE = "test/fixtures/project-talk-eval/questions.json";
const SETTLE_MS = 8 * 60_000;

const STILL_FOR_MS = 6_000;

function talkEnds() {
  let since: number | undefined;
  let turn = 0;
  return ({ databasePath, sentAt }: { databasePath: string; sentAt: number }) => {
    if (turn !== sentAt || !nobodyIsTalking(databasePath)) since = undefined;
    else since ??= Date.now();
    turn = sentAt;
    return since !== undefined && Date.now() - since >= STILL_FOR_MS;
  };
}

describe.skipIf(!(CAP_USD > 0) || !ARTIFACT || !CONTEXT)(
  "和项目说话评测：会不会自己开工、拆得对不对、话归哪个项目（真实模型，会花钱）",
  () => {
    it("每道题装一份干净的 Himawari，照题说话，统筹说完就停，不等代码写完", async () => {
      const dataset = JSON.parse(readFileSync(path.join(repositoryRoot, QUESTIONS_FILE), "utf8"));
      expect(datasetProblems(dataset)).toEqual([]);
      const questions = (dataset.questions as ProjectTalkQuestion[]).filter(
        (question) => !ONLY || ONLY.includes(question.id),
      );
      expect(questions.length).toBeGreaterThan(0);
      const bench = await openProductPathBench({
        artifact: ARTIFACT as string,
        context: CONTEXT as string,
        capUsd: CAP_USD,
        projectModelSocketPath: requireProjectModelsSocket(),
      });
      const trials: Record<string, unknown>[] = [];
      try {
        for (const question of questions)
          for (let trial = 1; trial <= RUNS && !bench.overBudget; trial += 1) {
            const before = bench.spentUsd;
            const startedAt = Date.now();
            const outcome = await bench.run({
              id: question.id,
              trial,
              message: question.message,
              turns: question.turns ?? [],
              settleMs: SETTLE_MS,
              stopWhen: talkEnds(),
              inspect: async ({ databasePath }) => readProjectTalk(databasePath),
            });
            const stopped = bench.overBudget !== undefined;
            const scored = scoreProjectTalk(question, {
              ...outcome,
              talk: outcome.inspected as ProjectTalkSeen,
            });
            const spentUsd = bench.spentUsd - before;
            const minutes = (Date.now() - startedAt) / 60_000;
            trials.push({ id: question.id, trial, stopped, ...scored, spentUsd, minutes, outcome });
            console.log(
              `${question.id} 第 ${trial} 次 ${stopped ? "到上限没做完" : scored.ok ? "过" : "不过"} ${minutes.toFixed(1)} 分钟 $${spentUsd.toFixed(3)} ${scored.reasons.join("；")}`,
            );
          }
      } finally {
        mkdirSync(OUTPUT_DIRECTORY, { recursive: true });
        writeFileSync(
          path.join(OUTPUT_DIRECTORY, `${new Date().toISOString().replace(/[:.]/gu, "-")}.json`),
          `${JSON.stringify({ upstream: PRODUCT_PATH_UPSTREAM, model: PRODUCT_PATH_MODEL.model, runs: RUNS, spentUsd: bench.spentUsd, offeredTools: [...bench.offeredTools].sort(), trials }, null, 1)}\n`,
        );
        await bench.close();
      }
      const finished = trials.filter(({ stopped }) => !stopped);
      const results = questions.flatMap((question) => {
        const own = finished.filter(({ id }) => id === question.id);
        const passes = own.filter(({ ok }) => ok).length;
        return own.length === 0
          ? []
          : [
              {
                id: question.id,
                sha256: questionSha256(question),
                ok: passes === own.length,
                trials: own.length,
                passes,
              },
            ];
      });
      if (process.env["EVAL_RESULT"])
        writeFileSync(
          process.env["EVAL_RESULT"],
          `${JSON.stringify({
            schema: EVAL_RESULT_SCHEMA,
            metric: {
              name: dataset.metric,
              value: results.filter(({ ok }) => ok).length / Math.max(1, results.length),
              higherIsBetter: true,
            },
            questions: results,
          })}\n`,
        );
      expect(results.length, "一题都没做完").toBeGreaterThan(0);
    });
  },
);
