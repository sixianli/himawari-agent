import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { repositoryRoot } from "../../test/fixtures/product-path-harness.ts";
import { type CommandCheck, requireProjectModelsSocket, runInProject } from "./eval-projects.ts";
import {
  type MadeProjects,
  openProductPathBench,
  PRODUCT_PATH_MODEL,
  PRODUCT_PATH_UPSTREAM,
  type Turn,
} from "./product-path-trial.ts";
import { EVAL_RESULT_SCHEMA, questionSha256 } from "./task-tree-score.mjs";
import { datasetProblems, scoreWholeProject } from "./whole-projects-score.mjs";

const RUNS = Number(process.env["EVAL_RUNS"] ?? "1");
const ONLY = process.env["EVAL_ONLY"]?.split(",").filter(Boolean);
const CAP_USD = Number(process.env["EVAL_CONFIRM_COST"] ?? "0");
const ARTIFACT = process.env["HIMAWARI_TEST_ARTIFACT"];
const CONTEXT = process.env["HIMAWARI_TEST_CONTEXT"];
const OUTPUT_DIRECTORY = process.env["EVAL_OUT"] ?? ".ci-output/whole-projects";
const QUESTIONS_FILE = "test/fixtures/whole-projects-eval/questions.json";
const AGREED_UP_FRONT = ["owner.project.manage"];
const SETTLE_MS = 40 * 60_000;

interface WholeProjectQuestion {
  readonly id: string;
  readonly message: string;
  readonly turns?: readonly Turn[];
  readonly expect: { readonly commands?: readonly CommandCheck[] };
}

const runEach =
  (commands: readonly CommandCheck[]) =>
  async ({ ownerId, computers, projects: [project] }: MadeProjects) => {
    if (!project?.line) return [];
    const place = { ownerId, project: project.id, line: project.line };
    const results = [];
    for (const command of commands) results.push(await runInProject(computers, place, command));
    return results;
  };

describe.skipIf(!(CAP_USD > 0) || !ARTIFACT || !CONTEXT)(
  "写完整项目评测：一句话到能用的东西（真实模型、真项目电脑，会花钱）",
  () => {
    it("每道题装一份干净的 Himawari，开工单由测试用户同意，做完拿没给它看过的数据跑一遍", async () => {
      const dataset = JSON.parse(readFileSync(path.join(repositoryRoot, QUESTIONS_FILE), "utf8"));
      expect(datasetProblems(dataset)).toEqual([]);
      const questions = (dataset.questions as WholeProjectQuestion[]).filter(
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
              approves: AGREED_UP_FRONT,
              settleMs: SETTLE_MS,
              inspect: runEach(question.expect.commands ?? []),
            });
            const stopped = bench.overBudget !== undefined;
            const scored = scoreWholeProject(question, outcome);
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
