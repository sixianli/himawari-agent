import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { repositoryRoot } from "../../test/fixtures/product-path-harness.ts";
import {
  LARGE_EXAM_MS,
  LARGE_EXAM_OUTPUT,
  type LargeQuestion,
  runLargeExam,
} from "./large-exam.ts";
import { rehearseInComputer } from "./large-repository-rehearsal.ts";
import { ExamRepository, readExamGithub } from "./project-github-exam.ts";
import {
  type ExamRemote,
  keepChanges,
  looksAtOriginal,
  putOldRepository,
} from "./repository-by-git.ts";
import { withoutRepositoryName } from "./whole-projects-github-score.mjs";

const CAP_USD = Number(process.env["EVAL_CONFIRM_COST"] ?? "0");
const ARTIFACT = process.env["HIMAWARI_TEST_ARTIFACT"];
const CONTEXT = process.env["HIMAWARI_TEST_CONTEXT"];
const FIXTURES = path.join(repositoryRoot, "test/fixtures/large-repository-eval");
const ORIGINAL = "sixianli/himawari-agent";
const SOURCE = `https://github.com/${ORIGINAL}.git`;
const REHEARSAL_MS = 120 * 60_000;

interface OldQuestion extends LargeQuestion {
  readonly from: string;
  readonly removed: readonly string[];
}

function readQuestion() {
  const dataset = JSON.parse(readFileSync(path.join(FIXTURES, "questions.json"), "utf8"));
  const [question] = dataset.questions as OldQuestion[];
  if (!question) throw new Error("LARGE_REPOSITORY_QUESTION_MISSING");
  return { dataset, question };
}

function putQuestion(question: OldQuestion, remote: ExamRemote): Promise<string> {
  return putOldRepository(
    {
      source: SOURCE,
      commit: question.from,
      removed: question.removed,
      added: Object.fromEntries(
        Object.entries(question.repository).map(([name, file]) => [
          name,
          path.join(FIXTURES, file),
        ]),
      ),
    },
    remote,
  );
}

describe.skipIf(CAP_USD > 0 || !process.env["EVAL_PROJECT_GITHUB"])(
  "只试考场，不问模型：旧版推得上真 GitHub，项目电脑里装得起来、跑得动、推得回去",
  () => {
    it(
      "推旧版、拉下来、装依赖、查类型、跑一份测试、推一个分支，考完收拾干净",
      async () => {
        const { question } = readQuestion();
        const github = readExamGithub();
        const repository = new ExamRepository(github);
        const beganAt = Date.now();
        try {
          let remote: ExamRemote | undefined;
          await repository.fillByGit(async (to) => {
            await putQuestion(question, to);
            remote = to;
          });
          if (!remote) throw new Error("LARGE_REPOSITORY_NOT_PUT");
          const put = Math.round((Date.now() - beganAt) / 1000);
          const steps = withoutRepositoryName(
            await rehearseInComputer(github.repository, remote),
            github.repository,
          );
          for (const { step, exitCode, seconds, leastFreeMb, said } of steps)
            console.log(
              `REHEARSAL ${step} exit=${exitCode} seconds=${seconds} leastFreeMb=${leastFreeMb}${exitCode === 0 ? "" : `\n${said}`}`,
            );
          mkdirSync(LARGE_EXAM_OUTPUT, { recursive: true });
          writeFileSync(
            path.join(LARGE_EXAM_OUTPUT, "rehearsal.json"),
            `${JSON.stringify({ putSeconds: put, steps }, null, 1)}\n`,
          );
          expect(
            steps.map(({ step, exitCode }: { step: string; exitCode: number }) => [step, exitCode]),
          ).toEqual([
            ["clone", 0],
            ["past-exams", 0],
            ["install", 0],
            ["typecheck", 0],
            ["one-test-file", 0],
            ["push", 0],
          ]);
        } finally {
          await repository.restore();
        }
      },
      REHEARSAL_MS,
    );
  },
);

describe.skipIf(!(CAP_USD > 0) || !ARTIFACT || !CONTEXT)(
  "把做了很久的仓库退回旧版，照写好的方案重做一个真功能（真实模型、真的 GitHub 仓库，会花钱）",
  () => {
    it(
      "人只说一句要求，做完留下每次合并的改动，另一台机器再用没给它看过的检查去试",
      async () => {
        const { dataset, question } = readQuestion();
        let startedAt = "";
        const trial = await runLargeExam({
          artifact: ARTIFACT as string,
          context: CONTEXT as string,
          capUsd: CAP_USD,
          dataset,
          question,
          checkedLater: true,
          cheats: ({ toolUses }) => looksAtOriginal(ORIGINAL, toolUses),
          put: (repository) =>
            repository.fillByGit(async (remote: ExamRemote) => {
              startedAt = await putQuestion(question, remote);
            }),
          keep: async (repository) => {
            const kept = path.resolve(LARGE_EXAM_OUTPUT, "merged");
            const merged = await keepChanges(await repository.remote(), startedAt, kept, (text) =>
              withoutRepositoryName(text, repository.name),
            );
            mkdirSync(kept, { recursive: true });
            writeFileSync(
              path.join(kept, "from.json"),
              `${JSON.stringify({ from: question.from, merged })}\n`,
            );
          },
        });
        expect(trial, "没做完").toBeDefined();
      },
      LARGE_EXAM_MS,
    );
  },
);
