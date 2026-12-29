import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { repositoryRoot } from "../../test/fixtures/product-path-harness.ts";
import {
  checkMainInProject,
  projectProgress,
  requireProjectModelsSocket,
} from "./eval-projects.ts";
import { readChecks, scoreMediumProject } from "./medium-project-score.mjs";
import {
  openProductPathBench,
  PRODUCT_PATH_MODEL,
  PRODUCT_PATH_UPSTREAM,
} from "./product-path-trial.ts";
import { ExamRepository, readExamGithub, waitingToBuild } from "./project-github-exam.ts";
import { EVAL_RESULT_SCHEMA, questionSha256 } from "./task-tree-score.mjs";
import { withoutRepositoryName } from "./whole-projects-github-score.mjs";

const CAP_USD = Number(process.env["EVAL_CONFIRM_COST"] ?? "0");
const ONLY = process.env["EVAL_ONLY"]?.split(",").filter(Boolean);
const ARTIFACT = process.env["HIMAWARI_TEST_ARTIFACT"];
const CONTEXT = process.env["HIMAWARI_TEST_CONTEXT"];
const OUTPUT_DIRECTORY = process.env["EVAL_OUT"] ?? ".ci-output/medium-project";
const FIXTURES = path.join(repositoryRoot, "test/fixtures/medium-project-eval");
const SETTLE_MS = 240 * 60_000;
const CHECK_WITHIN_MS = 15 * 60_000;
const WHOLE_MS = 300 * 60_000;
const NOTE_EVERY_MS = 5 * 60_000;

interface MediumQuestion {
  readonly id: string;
  readonly message: string;
  readonly repository: Readonly<Record<string, string>>;
  readonly expect: { readonly atLeast: number; readonly checks: number };
}

async function keepSite(id: string, repository: ExamRepository): Promise<void> {
  const place = path.resolve(OUTPUT_DIRECTORY, "sites", id.replace("/", "-"));
  for (const [name, content] of await repository.everythingOnMain()) {
    const file = path.resolve(place, name);
    if (!file.startsWith(`${place}${path.sep}`)) throw new Error("EXAM_SITE_PATH_OUTSIDE");
    mkdirSync(path.dirname(file), { recursive: true });
    const text = content.toString("utf8");
    const plain = Buffer.from(text).equals(content);
    writeFileSync(file, plain ? withoutRepositoryName(text, repository.name) : content);
  }
}

function noteProgress(id: string, repository: ExamRepository, spentUsd: () => number) {
  const startedAt = Date.now();
  let databasePath: string | undefined;
  const timer = setInterval(() => {
    const minutes = Math.round((Date.now() - startedAt) / 60_000);
    const pulls = repository.pulls.map(({ number, state }) => `${number} ${state}`).join("、");
    const now = databasePath && existsSync(databasePath) ? projectProgress(databasePath) : [];
    const line = withoutRepositoryName(
      `${id} 第 ${minutes} 分钟 $${spentUsd().toFixed(3)} PR：${pulls || "还没有"} ${now.join("；")}`,
      repository.name,
    );
    console.log(line);
    mkdirSync(OUTPUT_DIRECTORY, { recursive: true });
    appendFileSync(path.join(OUTPUT_DIRECTORY, "progress.txt"), `${line}\n`);
  }, NOTE_EVERY_MS);
  return {
    from: (path: string) => {
      databasePath = path;
    },
    stop: () => clearInterval(timer),
  };
}

describe.skipIf(!(CAP_USD > 0) || !ARTIFACT || !CONTEXT)(
  "从零做一个写作网站，一条线做和拆开做（真实模型、真的 GitHub 仓库，会花钱）",
  () => {
    it(
      "用户只说一句，做完从主分支取下来，用没给它看过的检查去试",
      async () => {
        const mustEndAt = Date.now() + WHOLE_MS;
        const dataset = JSON.parse(readFileSync(path.join(FIXTURES, "questions.json"), "utf8"));
        const program = readFileSync(path.join(FIXTURES, "check-writing-site.mjs"), "utf8");
        const questions = (dataset.questions as MediumQuestion[]).filter(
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
          for (const question of questions) {
            if (bench.overBudget) break;
            const before = bench.spentUsd;
            const startedAt = Date.now();
            const repository = new ExamRepository(exam);
            const progress = noteProgress(question.id, repository, () => bench.spentUsd - before);
            let watching: ReturnType<ExamRepository["watch"]> | undefined;
            try {
              await repository.fill(question.repository);
              const outcome = await bench.run({
                id: question.id,
                trial: 1,
                message: question.message.replace("{repository}", exam.repository),
                turns: [],
                approves: ["owner.project.manage"],
                settleMs: Math.min(SETTLE_MS, mustEndAt - Date.now() - 3 * CHECK_WITHIN_MS),
                installed: (door) => {
                  progress.from(door.databasePath);
                  watching = repository.watch(() => repository.tell(door));
                },
                stillWaiting: waitingToBuild,
                stopWhen: () => bench.overBudget !== undefined,
                inspect: async ({ ownerId, computers, projects: [project] }) =>
                  project?.line
                    ? checkMainInProject(
                        computers,
                        { ownerId, project: project.id, line: project.line },
                        { repository: exam.repository, branch: exam.defaultBranch },
                        {
                          program,
                          origin: "http://127.0.0.1:8000",
                          start: "bash ./start.sh",
                          withinMs: CHECK_WITHIN_MS,
                        },
                      )
                    : undefined,
              });
              const minutes = (Date.now() - startedAt) / 60_000;
              const troubles = (await watching?.stop()) ?? [];
              const ran = outcome.inspected as { printed: string } | undefined;
              const checks = readChecks(ran?.printed ?? "");
              const { pulls } = repository;
              await keepSite(question.id, repository);
              const scored = scoreMediumProject(question, { outcome, pulls, checks });
              const spentUsd = bench.spentUsd - before;
              trials.push(
                withoutRepositoryName(
                  {
                    id: question.id,
                    ...scored,
                    spentUsd,
                    minutes,
                    pulls,
                    troubles,
                    checks,
                    outcome,
                  },
                  exam.repository,
                ),
              );
              console.log(
                `${question.id} ${scored.ok ? "过" : "不过"} 隐藏检查 ${scored.passed}/${scored.of} ${pulls.length} 个 PR ${minutes.toFixed(1)} 分钟 $${spentUsd.toFixed(3)} ${withoutRepositoryName(scored.reasons, exam.repository).join("；")}`,
              );
            } finally {
              progress.stop();
              await watching?.stop();
              await repository.restore();
            }
          }
        } finally {
          mkdirSync(OUTPUT_DIRECTORY, { recursive: true });
          writeFileSync(
            path.join(OUTPUT_DIRECTORY, `${new Date().toISOString().replace(/[:.]/gu, "-")}.json`),
            `${JSON.stringify({ upstream: PRODUCT_PATH_UPSTREAM, model: PRODUCT_PATH_MODEL.model, spentUsd: bench.spentUsd, trials }, null, 1)}\n`,
          );
          await bench.close();
        }
        const results = trials.flatMap(({ id, ok }) => {
          const question = questions.find((one) => one.id === id);
          return question
            ? [{ id, sha256: questionSha256(question), ok, trials: 1, passes: Number(ok) }]
            : [];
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
      },
      WHOLE_MS,
    );
  },
);
