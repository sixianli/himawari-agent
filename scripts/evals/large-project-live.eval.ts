import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { repositoryRoot } from "../../test/fixtures/product-path-harness.ts";
import { checkMainInProject } from "./eval-projects.ts";
import {
  CHECK_WITHIN_MS,
  LARGE_EXAM_MS,
  LARGE_EXAM_OUTPUT,
  type LargeQuestion,
  runLargeExam,
} from "./large-exam.ts";
import { keepFiles } from "./project-exam-record.ts";

const CAP_USD = Number(process.env["EVAL_CONFIRM_COST"] ?? "0");
const ARTIFACT = process.env["HIMAWARI_TEST_ARTIFACT"];
const CONTEXT = process.env["HIMAWARI_TEST_CONTEXT"];
const FIXTURES = path.join(repositoryRoot, "test/fixtures/large-project-eval");
const read = (name: string) => readFileSync(path.join(FIXTURES, name), "utf8");

describe.skipIf(!(CAP_USD > 0) || !ARTIFACT || !CONTEXT)(
  "从零做一个团队项目管理网站，中途改 6 次要求、断额度、重启、断 GitHub（真实模型、真的 GitHub 仓库，会花钱）",
  () => {
    it(
      "人只说要求，做完从主分支取下来，用没给它看过的 120 条检查去试",
      async () => {
        const dataset = JSON.parse(read("questions.json"));
        const [question] = dataset.questions as LargeQuestion[];
        if (!question) throw new Error("LARGE_PROJECT_QUESTION_MISSING");
        const trial = await runLargeExam({
          artifact: ARTIFACT as string,
          context: CONTEXT as string,
          capUsd: CAP_USD,
          agreedQuota: { weekly: 70 },
          dataset,
          question,
          put: (repository) =>
            repository.fill(
              Object.fromEntries(
                Object.entries(question.repository).map(([name, file]) => [name, read(file)]),
              ),
            ),
          inspect: async ({ ownerId, computers, projects: [project] }, github, oldCommit) =>
            project?.line
              ? checkMainInProject(
                  computers,
                  { ownerId, project: project.id, line: project.line },
                  { repository: github.repository, branch: github.defaultBranch },
                  {
                    program: read("check-team-projects.mjs"),
                    origin: "http://127.0.0.1:8000",
                    start: "bash ./start.sh",
                    withinMs: CHECK_WITHIN_MS,
                    oldCommit,
                  },
                )
              : undefined,
          keep: async (repository) => {
            for (const [index, { commit, tree }] of (await repository.versionsOnMain()).entries())
              keepFiles(
                path.resolve(
                  LARGE_EXAM_OUTPUT,
                  "versions",
                  `${String(index).padStart(3, "0")}-${commit.slice(0, 7)}`,
                ),
                await repository.everythingIn(tree),
                repository.name,
              );
          },
        });
        expect(trial, "没做完").toBeDefined();
      },
      LARGE_EXAM_MS,
    );
  },
);
