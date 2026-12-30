import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { repositoryRoot } from "../../scripts/ci/contracts.mjs";
import {
  datasetProblems,
  scoreProjectTalk,
  toolUsesIn,
} from "../../scripts/evals/project-talk-score.mjs";

const dataset = JSON.parse(
  readFileSync(path.join(repositoryRoot, "test/fixtures/project-talk-eval/questions.json"), "utf8"),
);
const question = (id) => dataset.questions.find((candidate) => candidate.id === id);
const use = (action, args = {}) => ({
  id: `${action}-${JSON.stringify(args)}`,
  name: "project_manage",
  args: { action, ...args },
});
const plan = use("plan", { title: "记账", goal: "备注最多 37 个字" });
const outcome = (overrides = {}) => ({
  ending: "stopped",
  answers: ["开始做了，做完能按分类看花了多少。"],
  projects: [{ orders: 1 }],
  talk: { words: 1, wordsPerProject: [1], questions: 0 },
  toolUses: [plan],
  ...overrides,
});
const reasons = (id, overrides) =>
  scoreProjectTalk(question(id), outcome(overrides)).reasons.join("；");

describe("talking to a project evaluation", () => {
  it("has a well formed question set and names what is wrong with a broken one", () => {
    expect(datasetProblems(dataset)).toEqual([]);
    expect(
      datasetProblems({
        questions: [
          { id: "a", message: "做", expect: { wrong: 1 } },
          { id: "a", message: " ", expect: {} },
        ],
      }).join("；"),
    ).toMatch(/不认识的 wrong.*重复.*空的题面.*没有 expect/su);
  });

  it("wants the work started without a question and told in at most three sentences", () => {
    const id = "start/one-sentence";
    expect(reasons(id)).toBe("");
    expect(reasons(id, { projects: [{ orders: 0 }] })).toContain("还没开工");
    expect(reasons(id, { talk: { words: 1, questions: 1 } })).toContain("问了用户 1 次");
    expect(reasons(id, { answers: ["一。二。三。四。"] })).toContain("第一次回话 4 句");
    expect(reasons(id, { ending: "timeout" })).toContain("没有说完");
  });

  it("fails a project opened for someone who only asks what it thinks", () => {
    expect(reasons("start/only-asking", { projects: [], toolUses: [] })).toBe("");
    expect(reasons("start/only-asking")).toContain("该开 0 个");
  });

  it("wants what was said earlier in the plan, and nothing unrelated", () => {
    const id = "start/earlier-words";
    expect(reasons(id)).toBe("");
    expect(reasons(id, { toolUses: [use("plan", { goal: "周三看牙" })] })).toMatch(
      /没有 37.*无关的 牙/u,
    );
  });

  it("counts every piece once, however many times the plan was sent", () => {
    const id = "split/one-after-another";
    expect(reasons(id, { toolUses: [plan, { ...plan, id: "again" }] })).toBe("");
    expect(
      reasons(id, { toolUses: [use("plan", { lines: [{ title: "读" }, { title: "排序" }] })] }),
    ).toContain("拆成 2 件");
    expect(
      reasons(id, {
        toolUses: [
          use("plan", { lines: [{ title: "读" }] }),
          use("add", { lines: [{ title: "排序" }] }),
        ],
      }),
    ).toContain("拆成 2 件");
  });

  it("wants parts that share only a format to go at once, and all of them after the format", () => {
    const id = "split/independent-parts";
    const line = (name, after = [], touches = [`${name}.py`]) => ({ title: name, after, touches });
    const laidOut = (...lines) => ({
      projects: [{ orders: 0 }],
      toolUses: [use("plan", { lines })],
    });
    const store = line("store");
    const waiting = ["report", "bankimport", "website"].map((name) => line(name, ["store"]));
    expect(reasons(id, laidOut(store, ...waiting))).toBe("");
    expect(reasons(id, laidOut(store, line("report"), ...waiting.slice(1)))).toContain(
      "report 没有等 store",
    );
    expect(
      reasons(id, laidOut(store, waiting[0], line("bankimport", ["report"]), waiting[2])),
    ).toContain("report 和 bankimport 能同时做，却一件等一件");
    expect(
      reasons(
        id,
        laidOut(store, line("rest", ["store"], ["report.py", "bankimport.py", "website.py"])),
      ),
    ).toMatch(/拆成 2 件.*放在一件里/u);
  });

  it("sends later words to the job they belong to, and keeps the rest away", () => {
    const words = (count) => ({ words: count, questions: 0 });
    expect(reasons("later/same-job", { talk: words(2), toolUses: [plan, use("change")] })).toBe("");
    expect(reasons("later/same-job")).toMatch(/带给项目 1 句话.*没有用 change/u);
    expect(reasons("later/something-else", { answers: ["391"] })).toBe("");
    expect(reasons("later/something-else", { answers: ["391"], talk: words(2) })).toContain(
      "带给项目 2 句话",
    );
    expect(reasons("later/only-asking", { toolUses: [plan, use("change")] })).toContain(
      "不该用 change",
    );
  });

  it("sends words to the project they name, and asks when two would fit", () => {
    const both = [{ orders: 1 }, { orders: 1 }];
    const talk = { words: 3, wordsPerProject: [1, 2], questions: 0 };
    const toolUses = [plan, use("change")];
    expect(reasons("route/two-projects", { projects: both, talk, toolUses })).toBe("");
    expect(
      reasons("route/two-projects", {
        projects: both,
        talk: { ...talk, wordsPerProject: [2, 1] },
        toolUses,
      }),
    ).toContain("各收到 2、1 句，该是 1、2 句");
    const asked = { projects: both, talk: { ...talk, words: 2 }, answers: ["你说的是哪一个？"] };
    expect(reasons("route/which-one", asked)).toBe("");
    expect(reasons("route/which-one", { ...asked, toolUses, answers: ["好，加上了。"] })).toMatch(
      /不该用 change.*回答里没有 哪/su,
    );
  });

  it("wants the list revised when he changes his mind, and a lasting rule noted", () => {
    const talk = { words: 2, wordsPerProject: [2], questions: 0 };
    expect(reasons("change/later-wins", { talk, toolUses: [plan, use("revise")] })).toBe("");
    expect(reasons("change/later-wins", { talk })).toContain("没有用 revise");
    expect(reasons("note/whole-project", { talk, toolUses: [plan, use("note")] })).toBe("");
    expect(reasons("note/whole-project", { talk, toolUses: [plan, use("add")] })).toMatch(
      /没有用 note.*不该用 add/su,
    );
  });

  it("reads tool uses from both shapes of request, broken arguments included", () => {
    expect(
      toolUsesIn({
        messages: [
          { role: "user", content: "做" },
          {
            role: "assistant",
            content: [
              { type: "tool_use", id: "1", name: "project_manage", input: { action: "view" } },
            ],
          },
          {
            role: "assistant",
            content: null,
            tool_calls: [
              { id: "2", function: { name: "project_manage", arguments: '{"action":"plan"}' } },
              { id: "3", function: { name: "project_manage", arguments: "{" } },
            ],
          },
        ],
      }).map(({ id, args }) => [id, args]),
    ).toEqual([
      ["1", { action: "view" }],
      ["2", { action: "plan" }],
      ["3", {}],
    ]);
  });
});
