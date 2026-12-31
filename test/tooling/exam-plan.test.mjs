import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  examPlan,
  namedExam,
  readProduction,
  suitesToPlan,
} from "../../scripts/evals/exam-plan.mjs";
import { readSuites } from "../../scripts/evals/suites.mjs";

const repository = path.resolve(import.meta.dirname, "../..");
const NOW = Date.parse("2027-02-10T00:00:00.000Z");
const cost = { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 };
const cheap = { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 };
const firstListed = {
  "steady-1": "2026-12-20T00:00:00.000Z",
  ancient: "2026-12-20T00:00:00.000Z",
  "steady-2": "2027-02-01T00:00:00.000Z",
  "clever-2": "2027-02-02T00:00:00.000Z",
  "not-ours": "2027-02-02T00:00:00.000Z",
};
const small = {
  id: "titles",
  digest: "now",
  judged: true,
  trials: 3,
  questionIds: ["t1", "t2"],
};
const hard = {
  id: "hard",
  digest: "now",
  judged: false,
  trials: 1,
  questionIds: ["h1", "h2", "h3", "h4"],
};

function model(name, over = {}) {
  return {
    model: name,
    provider: "opencode-go",
    messagesEndpoint: false,
    contextWindow: 200_000,
    maxTokens: 32_768,
    thinkingLevels: ["low", "medium"],
    cost,
    mainThinkingLevel: "medium",
    fitsMonthlyCap: true,
    ...over,
  };
}

function round(suite, name, answers, over = {}) {
  const { exam, ...rest } = over;
  return {
    suite: suite.id,
    questionsSha256: "now",
    recordedAt: "2027-01-01T00:00:00.000Z",
    questions: Object.entries(answers).map(([id, ok]) => ({ id, ok, usd: 0.1 })),
    exam: {
      model: name,
      thinkingLevel: suite === hard ? "medium" : "low",
      questionsInSet: suite.questionIds?.length ?? 2,
      spentUsd: 0.5,
      ...exam,
    },
    ...rest,
  };
}

const all = (suite, ok = true) => Object.fromEntries(suite.questionIds.map((id) => [id, ok]));

function plan(over = {}) {
  const { models, ...rest } = over;
  return examPlan({
    now: NOW,
    candidates: {
      writtenAt: "2027-02-09T20:00:00.000Z",
      answering: "steady-1",
      mainSuite: "hard",
      suites: ["titles"],
      firstListed,
      models: models ?? [model("steady-1"), model("steady-2")],
    },
    rounds: [round(small, "steady-1", all(small)), round(hard, "steady-1", all(hard))],
    suites: [small, hard],
    weeklyUsd: 4,
    failedThisWeek: false,
    ...rest,
  });
}

describe("[ADR-0396] 点名考", () => {
  const candidates = {
    answering: "steady-1",
    mainSuite: "hard",
    models: [
      model("steady-1"),
      model("steady-2", { messagesEndpoint: true }),
      model("not-ours", { provider: "other" }),
    ],
  };
  const name = (named) =>
    namedExam({
      candidates,
      suites: [small, hard],
      named: { suite: "hard", model: "steady-2", effort: "", only: "", capUsd: "0.5", ...named },
    });

  it("价格、长度上限、能想多深都从生产名单里读，不用人填", () => {
    const [exam] = name({ only: "h1,h2" }).exams;
    expect(exam).toMatchObject({
      suite: "hard",
      model: "steady-2",
      api: "anthropic-messages",
      effort: "medium",
      only: "h1,h2",
      judge_model: "",
      cap_usd: "0.50",
    });
    expect(JSON.parse(exam.cost)).toEqual(cost);
    expect(JSON.parse(exam.abilities)).toEqual({
      contextWindow: 200_000,
      maxTokens: 32_768,
      thinkingLevels: ["low", "medium"],
    });
    expect(name({ suite: "titles", effort: "low" }).exams).toMatchObject([
      { effort: "low", judge_model: "steady-1" },
    ]);
    expect(name({ suite: "titles", effort: "medium" }).exams).toMatchObject([{ effort: "medium" }]);
    expect(name({ suite: "titles" }).exams).toMatchObject([{ effort: "low" }]);
  });

  it.each([
    ["没有这套题", { suite: "none" }],
    ["名单里没有这个模型", { model: "none" }],
    ["考试没有它的钥匙", { model: "not-ours" }],
    ["没写最多花多少", { capUsd: "" }],
    ["没有这道题", { only: "h1,h9" }],
    ["没有这一档", { effort: "max" }],
  ])("REVERSE: %s，就不开考，写明原因", (_, named) => {
    const { exams, notes } = name(named);
    expect(exams).toEqual([]);
    expect(notes[0].length).toBeGreaterThan(5);
  });
});

describe("[ADR-0396] 出了新款自动考", () => {
  it("目录里多了一个更新的模型，小活和主对话的题都给它排上，总上限不超过每周预算", () => {
    const { exams } = plan();
    expect(exams.map(({ suite, model: name }) => [suite, name])).toEqual([
      ["titles", "steady-2"],
      ["hard", "steady-2"],
    ]);
    expect(exams[0]).toMatchObject({ judge_model: "steady-1", effort: "low", only: "" });
    expect(JSON.parse(exams[0].judge_cost)).toEqual(cost);
    expect(exams[1]).toMatchObject({ judge_model: "", effort: "medium" });
    expect(exams.reduce((sum, { cap_usd }) => sum + Number(cap_usd), 0)).toBeLessThanOrEqual(4);
  });

  it("REVERSE: 没有新款、只有更旧的没考过、或者新款已经考完，都不花钱", () => {
    expect(plan({ models: [model("steady-1")] }).exams).toEqual([]);
    expect(plan({ models: [model("steady-1"), model("ancient")] }).exams).toEqual([]);
    expect(
      plan({ models: [model("steady-1"), model("not-ours", { provider: "other" })] }).exams,
    ).toEqual([]);
    expect(
      plan({
        rounds: [
          round(small, "steady-1", all(small)),
          round(small, "steady-2", all(small)),
          round(hard, "steady-1", all(hard)),
          round(hard, "steady-2", all(hard)),
        ],
      }).exams,
    ).toEqual([]);
  });

  it("REVERSE: 一次都没考过的题集不自动开考；上次没考完、名单太旧也不开考", () => {
    expect(plan({ rounds: [] })).toMatchObject({
      exams: [],
      notes: expect.arrayContaining([expect.stringContaining("第一次由人开考")]),
    });
    expect(plan({ failedThisWeek: true }).exams).toEqual([]);
    expect(
      plan({
        candidates: { writtenAt: "2027-02-01T00:00:00.000Z", models: [] },
      }).exams,
    ).toEqual([]);
  });

  it("用起来会超过本月上限的模型不考主对话，小活照考", () => {
    const { exams } = plan({
      models: [model("steady-1"), model("clever-2", { fitsMonthlyCap: false })],
    });
    expect(exams.map(({ suite }) => suite)).toEqual(["titles"]);
  });

  it("钱只够考几道就先考几道，下周接着考剩下的，考过的不重考", () => {
    const first = plan({ suites: [hard], weeklyUsd: 1.1 }).exams;
    expect(first).toHaveLength(1);
    const asked = first[0].only.split(",");
    expect(asked.length).toBeLessThan(4);
    const next = plan({
      suites: [hard],
      rounds: [
        round(hard, "steady-1", all(hard)),
        round(hard, "steady-2", Object.fromEntries(asked.map((id) => [id, true]))),
      ],
    }).exams;
    expect(next[0].only.split(",")).toEqual(hard.questionIds.filter((id) => !asked.includes(id)));
    const spentUp = plan({
      suites: [hard],
      rounds: [
        round(hard, "steady-1", all(hard)),
        round(
          hard,
          "steady-2",
          { h1: true },
          {
            recordedAt: "2027-02-08T00:00:00.000Z",
            exam: { spentUsd: 3.8 },
          },
        ),
      ],
    });
    expect(spentUp.exams).toEqual([]);
    expect(spentUp.notes.join()).toContain("剩下的钱不够");
  });

  it("不能只考几道的题集，钱不够考整套就整套等着", () => {
    const whole = { ...small, judged: false, questionIds: null };
    const rounds = [round(whole, "steady-1", { q1: true, q2: true })];
    expect(plan({ suites: [whole], rounds, weeklyUsd: 1 }).exams).toEqual([]);
    expect(plan({ suites: [whole], rounds, weeklyUsd: 2 }).exams).toMatchObject([{ only: "" }]);
  });

  it("便宜的模型照自己的价估花费，上限跟着低", () => {
    const [dear] = plan({ suites: [hard], models: [model("steady-1"), model("steady-2")] }).exams;
    const [frugal] = plan({
      suites: [hard],
      models: [model("steady-1"), model("steady-2", { cost: cheap })],
    }).exams;
    expect(Number(frugal.cap_usd)).toBeLessThan(Number(dear.cap_usd) / 5);
  });

  it("题目改过以后，先让上一套里考得最好的重考，再考新款，新款不会因为没人比就赢", () => {
    const changed = { ...hard, digest: "changed" };
    const rounds = [round(hard, "ancient", all(hard, false)), round(hard, "steady-1", all(hard))];
    const models = [model("ancient"), model("steady-1"), model("steady-2")];
    expect(
      plan({ suites: [changed], rounds, models }).exams.map(({ model: name }) => name),
    ).toEqual(["steady-1"]);
    expect(
      plan({
        suites: [changed],
        models,
        rounds: [...rounds, round(hard, "steady-1", all(hard), { questionsSha256: "changed" })],
      }).exams.map(({ model: name }) => name),
    ).toEqual(["steady-2"]);
  });

  it("要模型判对错的题集，不知道现在谁在答就先不考", () => {
    const candidates = {
      writtenAt: "2027-02-09T20:00:00.000Z",
      answering: null,
      firstListed,
      mainSuite: "hard",
      models: [model("steady-1"), model("steady-2")],
    };
    expect(plan({ candidates }).exams.map(({ suite }) => suite)).toEqual(["hard"]);
  });

  describe("[ADR-0440] 每个型号从最低一档考起，多想能多对才往上一档", () => {
    const five = { ...small, judged: false, questionIds: ["t1", "t2", "t3", "t4", "t5"] };
    const levels = ["off", "low", "high"];
    const right = (count) =>
      Object.fromEntries(five.questionIds.map((id, index) => [id, index < count]));
    const next = (sat, thinkingLevels = levels) =>
      plan({
        models: [model("steady-1", { thinkingLevels })],
        suites: [five],
        rounds: sat.map(([thinkingLevel, count]) =>
          round(five, "steady-1", right(count), { exam: { thinkingLevel } }),
        ),
      }).exams.map(({ effort }) => effort);

    it.each([
      ["最低一档错得多，考上一档", [["off", 1]], ["low"]],
      [
        "上一档多对了两题以上，还错得多，再往上",
        [
          ["off", 0],
          ["low", 3],
        ],
        ["high"],
      ],
    ])("%s", (_, sat, expected) => {
      expect(next(sat)).toEqual(expected);
    });

    it.each([
      ["最多错一题，已经够了", [["off", 4]]],
      [
        "多想只多对一题",
        [
          ["off", 1],
          ["low", 2],
        ],
      ],
      [
        "已经是最深一档",
        [
          ["off", 0],
          ["low", 2],
          ["high", 3],
        ],
      ],
    ])("REVERSE: %s，就不再花钱", (_, sat) => {
      expect(next(sat)).toEqual([]);
    });

    it("新款从它自己最低的一档考起", () => {
      const { exams } = plan({
        models: [model("steady-1"), model("steady-2", { thinkingLevels: ["minimal", "high"] })],
        suites: [five],
        rounds: [round(five, "steady-1", right(5))],
      });
      expect(exams).toMatchObject([{ model: "steady-2", effort: "minimal" }]);
    });
  });

  it("题号、几遍、每周上限都照仓库里的题集清单现读", () => {
    const { suites, weeklyUsd } = suitesToPlan(repository, {
      mainSuite: "hard-task",
      suites: ["background-thread-title", "memory-dream"],
    });
    const byId = new Map(suites.map((suite) => [suite.id, suite]));
    expect(weeklyUsd).toBe(readSuites(repository).budget.weeklyUsd);
    expect(byId.get("hard-task").questionIds).toHaveLength(12);
    expect(byId.get("background-thread-title")).toMatchObject({ judged: true });
    expect(byId.get("background-thread-title").questionIds.length).toBeGreaterThan(0);
    expect(byId.get("memory-dream")).toMatchObject({ judged: false, questionIds: null });
  });

  it("从生产机的输出里读名单和成绩，别的行不看", () => {
    expect(
      readProduction(
        'OPS_FROM x\nOPS_EVAL_EXAM_CANDIDATES {"models":[]}\nOPS_EVAL_EXAM_ROUND {"suite":"a"}\nOPS_DONE now\n',
      ),
    ).toEqual({ candidates: { models: [] }, rounds: [{ suite: "a" }] });
    expect(readProduction("OPS_EVAL_EXAM_CANDIDATES_MISSING not yet\n").candidates).toBeNull();
  });
});
