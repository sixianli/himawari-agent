import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { repositoryRoot } from "../../scripts/ci/contracts.mjs";
import { supportedEfforts } from "../../scripts/evals/eval-effort.mjs";
import { datasetProblems, scoreLongTask } from "../../scripts/evals/long-task-score.mjs";

const { questions } = JSON.parse(
  readFileSync(path.join(repositoryRoot, "test/fixtures/hard-task-eval/questions.json"), "utf8"),
);
const seededFiles = (question) =>
  Object.fromEntries(question.files.map((file) => [file.path, file.content]));
const firstChoices = (groups) => (groups ?? []).map((group) => group[0]);

function correctOutcome(question) {
  const written = question.expect.workspace.map((check, index) => [
    `${check.dir}/${check.nameIncludes ?? ""}-${index}.csv`,
    firstChoices(check.includesAll).join("\n"),
  ]);
  return {
    ending: "quiet",
    turnsSent: question.turns.length,
    toolCalls: 30,
    answers: [
      firstChoices(question.expect.answerIncludesAny).join(" "),
      firstChoices(question.expect.finalAnswerIncludesAny).join(" "),
    ],
    workspace: { ...seededFiles(question), ...Object.fromEntries(written) },
  };
}

describe("难题题集", () => {
  it("有 12 道，格式都对，只用程序判分", () => {
    expect(datasetProblems({ questions }, [])).toEqual([]);
    expect(questions).toHaveLength(12);
    for (const question of questions) {
      expect(question.id).toMatch(/^hard\//u);
      expect(question.expect.judge).toBeUndefined();
      expect(question.expect.workspace.length).toBeGreaterThan(0);
    }
  });

  it.each(questions.map((question) => [question.id, question]))(
    "%s 照答案做能过，没交文件或没报结果都不过",
    (_id, question) => {
      const correct = correctOutcome(question);
      expect(scoreLongTask(question, correct).reasons).toEqual([]);
      expect(scoreLongTask(question, { ...correct, workspace: seededFiles(question) }).ok).toBe(
        false,
      );
      expect(scoreLongTask(question, { ...correct, answers: ["做好了", "做好了"] }).ok).toBe(false);
    },
  );

  it.each(questions.map((question) => [question.id, question]))(
    "%s 要报的结果没有写在主人的话里",
    (_id, question) => {
      const said = [question.message, ...question.turns.map((turn) => turn.say)].join("\n");
      const expected = [
        ...(question.expect.answerIncludesAny ?? []),
        ...(question.expect.finalAnswerIncludesAny ?? []),
      ];
      expect(expected.length).toBeGreaterThan(0);
      expect(expected.every((group) => group.some((text) => said.includes(text)))).toBe(false);
    },
  );
});

describe("评测里指定想多深", () => {
  const model = {
    capabilities: {
      effort: {
        supported: true,
        low: { supported: true },
        medium: { supported: true },
        max: { supported: false },
      },
    },
  };

  it("档位只认模型自己报的", () => {
    expect(supportedEfforts(model, "medium")).toEqual(["low", "medium"]);
  });

  it("模型没有这一档就停下，不拿别的档顶替", () => {
    expect(() => supportedEfforts(model, "max")).toThrow("EVAL_EFFORT_UNSUPPORTED max");
    expect(() => supportedEfforts({ capabilities: null }, "low")).toThrow(
      "EVAL_EFFORT_UNSUPPORTED low",
    );
  });
});
