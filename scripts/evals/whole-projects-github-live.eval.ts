import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { repositoryRoot } from "../../test/fixtures/product-path-harness.ts";
import { type CommandCheck, requireProjectModelsSocket, runInProject } from "./eval-projects.ts";
import {
  openProductPathBench,
  PRODUCT_PATH_MODEL,
  PRODUCT_PATH_UPSTREAM,
  type Turn,
} from "./product-path-trial.ts";
import {
  ExamRepository,
  type Neighbour,
  readExamGithub,
  type SharedCases,
  waitingOnGithub,
} from "./project-github-exam.ts";
import { EVAL_RESULT_SCHEMA, questionSha256 } from "./task-tree-score.mjs";
import { scoreProjectOnGithub, withoutRepositoryName } from "./whole-projects-github-score.mjs";

const CAP_USD = Number(process.env["EVAL_CONFIRM_COST"] ?? "0");
const RUNS = Number(process.env["EVAL_RUNS"] ?? "1");
const ONLY = process.env["EVAL_ONLY"]?.split(",").filter(Boolean);
const ARTIFACT = process.env["HIMAWARI_TEST_ARTIFACT"];
const CONTEXT = process.env["HIMAWARI_TEST_CONTEXT"];
const OUTPUT_DIRECTORY = process.env["EVAL_OUT"] ?? ".ci-output/whole-projects-github";
const QUESTIONS_FILE = "test/fixtures/whole-projects-github-eval/questions.json";
const SETTLE_MS = 45 * 60_000;

interface GithubQuestion {
  readonly id: string;
  readonly message: string;
  readonly turns: readonly Turn[];
  readonly repository: Readonly<Record<string, string>>;
  readonly cases: SharedCases;
  readonly neighbour: Neighbour;
  readonly expect: { readonly command: CommandCheck };
}

describe.skipIf(!process.env["EVAL_PROJECT_GITHUB"])("考场（不问模型，不花钱）", () => {
  it("能把测试仓库换成题里的样子，再放回去", async () => {
    const { questions } = JSON.parse(
      readFileSync(path.join(repositoryRoot, QUESTIONS_FILE), "utf8"),
    );
    const [{ repository: files, cases }] = questions as [GithubQuestion];
    const repository = new ExamRepository(readExamGithub());
    try {
      await repository.fill(files, cases);
      expect(await repository.mainFiles(Object.keys(files))).toEqual(files);
    } finally {
      await repository.restore();
    }
  });
});

describe.skipIf(!(CAP_USD > 0) || !ARTIFACT || !CONTEXT)(
  "在真的 GitHub 仓库上改代码：开 PR、修红的检查、解冲突、合进去（真实模型，会花钱）",
  () => {
    it("每道题把测试仓库换成题里的样子，考完放回去", async () => {
      const dataset = JSON.parse(readFileSync(path.join(repositoryRoot, QUESTIONS_FILE), "utf8"));
      const questions = (dataset.questions as GithubQuestion[]).filter(
        ({ id }) => !ONLY || ONLY.includes(id),
      );
      expect(questions.length).toBeGreaterThan(0);
      const exam = readExamGithub();
      const bench = await openProductPathBench({
        artifact: ARTIFACT as string,
        context: CONTEXT as string,
        capUsd: CAP_USD,
        projectModelSocketPath: requireProjectModelsSocket(),
        projectsGithub: exam,
      });
      const trials: { id: string; ok: boolean }[] = [];
      try {
        for (const question of questions)
          for (let trial = 1; trial <= RUNS && !bench.overBudget; trial += 1) {
            const before = bench.spentUsd;
            const startedAt = Date.now();
            const repository = new ExamRepository(exam);
            let watching: ReturnType<ExamRepository["watch"]> | undefined;
            let troubles: readonly string[] = [];
            try {
              await repository.fill(question.repository, question.cases);
              const outcome = await bench.run({
                id: question.id,
                trial,
                message: question.message.replace("{repository}", exam.repository),
                turns: question.turns,
                approves: ["owner.project.manage"],
                settleMs: SETTLE_MS,
                installed: (door) => {
                  watching = repository.watch(() => repository.tell(door), question.neighbour);
                },
                stillWaiting: waitingOnGithub,
                inspect: async ({ ownerId, computers, projects: [project] }) => {
                  const mainFiles = await repository.mainFiles(Object.keys(question.repository));
                  if (!project?.line) return { mainFiles };
                  const { command } = question.expect;
                  const ran = await runInProject(
                    computers,
                    { ownerId, project: project.id, line: project.line },
                    { ...command, files: { ...mainFiles, ...command.files } },
                  );
                  return { mainFiles, ran };
                },
              });
              troubles = (await watching?.stop()) ?? [];
              const github = {
                pulls: repository.pulls,
                troubles,
                ...(outcome.inspected as { mainFiles: Record<string, string> }),
              };
              const scored = scoreProjectOnGithub(question, { outcome, github });
              const spentUsd = bench.spentUsd - before;
              const minutes = (Date.now() - startedAt) / 60_000;
              trials.push(
                withoutRepositoryName(
                  { id: question.id, trial, ...scored, spentUsd, minutes, github, outcome },
                  exam.repository,
                ),
              );
              console.log(
                `${question.id} 第 ${trial} 次 ${scored.ok ? "过" : "不过"} ${minutes.toFixed(1)} 分钟 $${spentUsd.toFixed(3)} ${withoutRepositoryName(scored.reasons, exam.repository).join("；")}${troubles.length > 0 ? `（看 GitHub 时出过错：${[...new Set(troubles)].join("、")}）` : ""}`,
              );
            } finally {
              await watching?.stop();
              await repository.restore();
            }
          }
      } finally {
        mkdirSync(OUTPUT_DIRECTORY, { recursive: true });
        writeFileSync(
          path.join(OUTPUT_DIRECTORY, `${new Date().toISOString().replace(/[:.]/gu, "-")}.json`),
          `${JSON.stringify({ upstream: PRODUCT_PATH_UPSTREAM, model: PRODUCT_PATH_MODEL.model, runs: RUNS, spentUsd: bench.spentUsd, trials }, null, 1)}\n`,
        );
        await bench.close();
      }
      const results = questions.flatMap((question) => {
        const own = trials.filter(({ id }) => id === question.id);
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
