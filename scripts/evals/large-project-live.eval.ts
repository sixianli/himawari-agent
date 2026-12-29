import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { repositoryRoot } from "../../test/fixtures/product-path-harness.ts";
import { checkMainInProject, requireProjectModelsSocket } from "./eval-projects.ts";
import { readChecks, scoreMediumProject } from "./medium-project-score.mjs";
import {
  openProductPathBench,
  PRODUCT_PATH_MODEL,
  PRODUCT_PATH_UPSTREAM,
} from "./product-path-trial.ts";
import { keepFiles, noteProgress, openInterruptibleGithub } from "./project-exam-record.ts";
import { ExamRepository, readExamGithub, waitingToBuild } from "./project-github-exam.ts";
import { EVAL_RESULT_SCHEMA, questionSha256 } from "./task-tree-score.mjs";
import { withoutRepositoryName } from "./whole-projects-github-score.mjs";

const CAP_USD = Number(process.env["EVAL_CONFIRM_COST"] ?? "0");
const ARTIFACT = process.env["HIMAWARI_TEST_ARTIFACT"];
const CONTEXT = process.env["HIMAWARI_TEST_CONTEXT"];
const OUTPUT_DIRECTORY = process.env["EVAL_OUT"] ?? ".ci-output/large-project";
const FIXTURES = path.join(repositoryRoot, "test/fixtures/large-project-eval");
const MINUTE = 60_000;
const WHOLE_MS = 325 * MINUTE;
const CHECK_WITHIN_MS = 25 * MINUTE;
const SETTLE_MS = WHOLE_MS - 2 * CHECK_WITHIN_MS;
const CHANGE_EVERY_MS = 25 * MINUTE;
const OUTAGE_MS = 12 * MINUTE;
const MODEL_STOPS_AT_MS = 40 * MINUTE;
const RESTARTS_AT_MS = 70 * MINUTE;
const GITHUB_STOPS_AT_MS = 100 * MINUTE;

interface LargeQuestion {
  readonly id: string;
  readonly message: string;
  readonly repository: Readonly<Record<string, string>>;
  readonly changes: readonly { readonly id: string; readonly kind: string; readonly say: string }[];
  readonly expect: { readonly atLeast: number; readonly checks: number };
}

describe.skipIf(!(CAP_USD > 0) || !ARTIFACT || !CONTEXT)(
  "从零做一个团队项目管理网站，中途改 6 次要求、断额度、重启、断 GitHub（真实模型、真的 GitHub 仓库，会花钱）",
  () => {
    it(
      "人只说要求，做完从主分支取下来，用没给它看过的 120 条检查去试",
      async () => {
        const beganAt = Date.now();
        const passed = () => Date.now() - beganAt;
        const during = (at: number) => passed() >= at && passed() < at + OUTAGE_MS;
        const dataset = JSON.parse(readFileSync(path.join(FIXTURES, "questions.json"), "utf8"));
        const [question] = dataset.questions as LargeQuestion[];
        if (!question) throw new Error("LARGE_PROJECT_QUESTION_MISSING");
        const program = readFileSync(path.join(FIXTURES, "check-team-projects.mjs"), "utf8");
        const github = readExamGithub();
        const product = await openInterruptibleGithub(github, () => during(GITHUB_STOPS_AT_MS));
        const bench = await openProductPathBench({
          artifact: ARTIFACT as string,
          context: CONTEXT as string,
          capUsd: CAP_USD,
          projectModelSocketPath: requireProjectModelsSocket(),
          projectsGithub: product.exam,
          modelOutage: () =>
            during(MODEL_STOPS_AT_MS)
              ? Response.json({ error: { message: "Rate limit exceeded" } }, { status: 429 })
              : undefined,
        });
        const repository = new ExamRepository(github);
        const progress = noteProgress(
          OUTPUT_DIRECTORY,
          question.id,
          repository,
          () => bench.spentUsd,
        );
        let watching: ReturnType<ExamRepository["watch"]> | undefined;
        let restarted = false;
        let commitBeforeSharedFormat: string | undefined;
        let trial: { id: string; ok: boolean } | undefined;
        try {
          await repository.fill(
            Object.fromEntries(
              Object.entries(question.repository).map(([name, file]) => [
                name,
                readFileSync(path.join(FIXTURES, file), "utf8"),
              ]),
            ),
          );
          const outcome = await bench.run({
            id: question.id,
            trial: 1,
            message: question.message.replace("{repository}", github.repository),
            turns: question.changes.map(({ id, kind, say }, index) => ({
              say,
              readyWhen: () => {
                const ready =
                  repository.merged > index && passed() >= (index + 1) * CHANGE_EVERY_MS;
                if (ready) {
                  progress.say(`改要求：${id}`);
                  if (kind === "shared-format") commitBeforeSharedFormat = repository.mainCommit;
                }
                return ready;
              },
            })),
            approves: ["owner.project.manage"],
            settleMs: SETTLE_MS,
            endsAt: beganAt + SETTLE_MS,
            installed: (door) => {
              progress.from(door.databasePath);
              watching = repository.watch(() => repository.tell(door));
            },
            disturb: async (service) => {
              if (restarted || passed() < RESTARTS_AT_MS) return;
              restarted = true;
              await service.stop();
              await service.start();
              progress.say("重启了一次");
            },
            stillWaiting: waitingToBuild,
            stopWhen: () => bench.overBudget !== undefined,
            inspect: async ({ ownerId, computers, projects: [project] }) =>
              project?.line
                ? checkMainInProject(
                    computers,
                    { ownerId, project: project.id, line: project.line },
                    { repository: github.repository, branch: github.defaultBranch },
                    {
                      program,
                      origin: "http://127.0.0.1:8000",
                      start: "bash ./start.sh",
                      withinMs: CHECK_WITHIN_MS,
                      oldCommit: commitBeforeSharedFormat,
                    },
                  )
                : undefined,
          });
          const troubles = (await watching?.stop()) ?? [];
          const checks = readChecks(
            (outcome.inspected as { printed: string } | null)?.printed ?? "",
          );
          const versions = await repository.versionsOnMain();
          for (const [index, { commit, tree }] of versions.entries())
            keepFiles(
              path.resolve(
                OUTPUT_DIRECTORY,
                "versions",
                `${String(index).padStart(3, "0")}-${commit.slice(0, 7)}`,
              ),
              await repository.everythingIn(tree),
              repository.name,
            );
          const { pulls } = repository;
          const scored = scoreMediumProject(question, { outcome, pulls, checks });
          if (outcome.turnsSent < question.changes.length)
            scored.reasons.push(`只改了 ${outcome.turnsSent} 次要求`);
          const ok = scored.reasons.length === 0;
          trial = withoutRepositoryName(
            {
              id: question.id,
              ...scored,
              ok,
              spentUsd: bench.spentUsd,
              minutes: passed() / MINUTE,
              commitBeforeSharedFormat,
              pulls,
              troubles,
              checks,
              outcome,
            },
            repository.name,
          );
          progress.say(
            `${ok ? "过" : "不过"} 隐藏检查 ${scored.passed}/${scored.of} $${bench.spentUsd.toFixed(3)} ${scored.reasons.join("；")}`,
          );
        } finally {
          progress.stop();
          await watching?.stop();
          await repository.restore();
          mkdirSync(OUTPUT_DIRECTORY, { recursive: true });
          writeFileSync(
            path.join(OUTPUT_DIRECTORY, `${new Date().toISOString().replace(/[:.]/gu, "-")}.json`),
            `${JSON.stringify({ upstream: PRODUCT_PATH_UPSTREAM, model: PRODUCT_PATH_MODEL.model, spentUsd: bench.spentUsd, trials: trial ? [trial] : [] }, null, 1)}\n`,
          );
          await bench.close();
          await product.close();
        }
        if (process.env["EVAL_RESULT"] && trial)
          writeFileSync(
            process.env["EVAL_RESULT"],
            `${JSON.stringify({
              schema: EVAL_RESULT_SCHEMA,
              metric: { name: dataset.metric, value: Number(trial.ok), higherIsBetter: true },
              questions: [
                {
                  id: trial.id,
                  sha256: questionSha256(question),
                  ok: trial.ok,
                  trials: 1,
                  passes: Number(trial.ok),
                },
              ],
            })}\n`,
          );
        expect(trial, "没做完").toBeDefined();
      },
      WHOLE_MS,
    );
  },
);
