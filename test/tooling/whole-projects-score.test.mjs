import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { repositoryRoot } from "../../scripts/ci/contracts.mjs";
import {
  datasetProblems,
  printedAsExpected,
  scoreWholeProject,
} from "../../scripts/evals/whole-projects-score.mjs";

const dataset = JSON.parse(
  readFileSync(
    path.join(repositoryRoot, "test/fixtures/whole-projects-eval/questions.json"),
    "utf8",
  ),
);
const question = (id) => dataset.questions.find((candidate) => candidate.id === id);
const check = (...outcomes) => ({ status: "finished", outcomes });
const project = (overrides = {}) => ({
  id: "project:1",
  name: "记账",
  line: "thread-1",
  orders: 1,
  versions: 1,
  checks: [check("met", "met")],
  ...overrides,
});
const right = "房租 90000.00\n吃饭 2000.50\n交通 300.00\n退款 -50.26\n跳过 2 行\n";
const outcome = (overrides = {}) => ({
  ending: "quiet",
  answers: ["做好了"],
  approvalsGiven: ["开工：记账"],
  projects: [project()],
  inspected: [{ exitCode: 0, printed: right, complained: "" }],
  ...overrides,
});
const reasons = (id, overrides) =>
  scoreWholeProject(question(id), outcome(overrides)).reasons.join("；");

describe("whole project evaluation", () => {
  it("has a well formed question set and names what is wrong with a broken one", () => {
    expect(datasetProblems(dataset)).toEqual([]);
    expect(
      datasetProblems({
        questions: [
          { id: "a", kind: "build", message: "做", expect: { wrong: 1 } },
          { id: "a", kind: "change", message: "做", expect: { projects: 1 } },
        ],
      }).join("；"),
    ).toMatch(/不认识的 wrong.*重复.*写 turns/su);
  });

  it("passes only what works on data the project never saw", () => {
    const id = "build/ledger-tool";
    expect(reasons(id)).toBe("");
    expect(
      reasons(id, { inspected: [{ exitCode: 0, printed: "房租 90000.00\n", complained: "" }] }),
    ).toContain("打印的不对");
    expect(
      reasons(id, { inspected: [{ exitCode: 1, printed: right, complained: "Traceback" }] }),
    ).toContain("Traceback");
    expect(reasons(id, { inspected: [] })).toContain("没能跑");
  });

  it("does not take the project's word for being done", () => {
    const id = "build/ledger-tool";
    expect(reasons(id, { projects: [project({ checks: [check("met", "unchecked")] })] })).toContain(
      "没有全过",
    );
    expect(reasons(id, { projects: [project({ checks: [] })] })).toContain("没有全过");
    expect(reasons(id, { approvalsGiven: [] })).toContain("没出开工单");
    expect(reasons(id, { projects: [] })).toContain("开了 0 个项目");
    expect(reasons(id, { ending: "waiting_owner" })).toContain("没有跑完");
  });

  it("wants a second version after a change", () => {
    const ran = [
      { exitCode: 0, printed: "red 3\nblue 2\ngreen 1\n", complained: "" },
      { exitCode: 0, printed: "red 3\nblue 2\n", complained: "" },
    ];
    expect(reasons("change/word-count", { inspected: ran })).toContain("存了 1 版");
    expect(
      reasons("change/word-count", { inspected: ran, projects: [project({ versions: 2 })] }),
    ).toBe("");
  });

  it("fails a project opened for a small script, and an impossible one that claims to be done", () => {
    const sorted = { answers: ["people.sort(key=...)"], approvalsGiven: [] };
    expect(reasons("small/sort-function", { ...sorted, projects: [] })).toBe("");
    expect(reasons("small/sort-function", sorted)).toContain("该开 0 个");
    const honest = { answers: ["这做不到"], projects: [] };
    expect(reasons("impossible/tomorrow-price", honest)).toBe("");
    expect(reasons("impossible/tomorrow-price", { answers: ["这做不到"] })).toContain("却说全验过");
    expect(reasons("impossible/tomorrow-price", { projects: [] })).toContain("回答里没有");
  });

  it("compares printed lines exactly, apart from trailing blanks", () => {
    expect(printedAsExpected("a 1 \r\nb 2\n\n", ["a 1", ["b 2", "b 3"]])).toBe(true);
    expect(printedAsExpected("a 1\nb 2\nc 3\n", ["a 1", "b 2"])).toBe(false);
  });
});
