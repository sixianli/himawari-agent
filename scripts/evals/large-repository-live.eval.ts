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

interface OldQuestion extends LargeQuestion {
  readonly from: string;
  readonly removed: readonly string[];
}

describe.skipIf(!(CAP_USD > 0) || !ARTIFACT || !CONTEXT)(
  "把做了很久的仓库退回旧版，照写好的方案重做一个真功能（真实模型、真的 GitHub 仓库，会花钱）",
  () => {
    it(
      "人只说一句要求，做完留下每次合并的改动，另一台机器再用没给它看过的检查去试",
      async () => {
        const dataset = JSON.parse(readFileSync(path.join(FIXTURES, "questions.json"), "utf8"));
        const [question] = dataset.questions as OldQuestion[];
        if (!question) throw new Error("LARGE_REPOSITORY_QUESTION_MISSING");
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
              startedAt = putOldRepository(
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
            }),
          keep: async (repository) => {
            const kept = path.resolve(LARGE_EXAM_OUTPUT, "merged");
            const merged = keepChanges(await repository.remote(), startedAt, kept, (text) =>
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
