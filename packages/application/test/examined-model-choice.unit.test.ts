import { describe, expect, it } from "vitest";
import {
  bestAffordableMainModel,
  bestExaminedModelForJob,
  type ExaminableModel,
  type ExamResult,
  type ModelJobNeeds,
  type MonthEndSpend,
  projectedMonthEndUsd,
  stepsBackToMainModel,
} from "../src/services/examined-model-choice.js";

const exam = { questionSet: "titles", questionSetDigest: "sha256:now", questions: 12 };
const needs = (over: Partial<ModelJobNeeds> = {}): ModelJobNeeds => ({
  kind: "thread-title",
  usesTools: false,
  materialTokens: 10_000,
  someoneWaits: false,
  mustPass: false,
  exam,
  ...over,
});
const model = (ref: string, over: Partial<ExaminableModel> = {}): ExaminableModel => ({
  ref,
  usable: true,
  usesTools: true,
  contextTokens: 200_000,
  ...over,
});
const result = (modelRef: string, passed: number, over: Partial<ExamResult> = {}): ExamResult => ({
  questionSet: exam.questionSet,
  questionSetDigest: exam.questionSetDigest,
  modelRef,
  thinkingLevel: null,
  questions: 12,
  passed,
  medianMs: 1_000,
  usdPerQuestion: 0.01,
  finishedAt: "2026-12-26T00:00:00Z",
  ...over,
});

describe("独立小活挑模型", () => {
  it("[ADR-0440] 会改记忆的活只从最多错一题的里面挑；一个都没过线就不挑", () => {
    const models = [model("a"), model("b")];
    const cheapButWrong = result("a", 10, { usdPerQuestion: 0.0001 });
    const passing = result("b", 11);
    expect(
      bestExaminedModelForJob(needs({ mustPass: true }), models, [cheapButWrong, passing])
        ?.modelRef,
    ).toBe("b");
    expect(bestExaminedModelForJob(needs(), models, [cheapButWrong, passing])?.modelRef).toBe("a");
    expect(bestExaminedModelForJob(needs({ mustPass: true }), models, [cheapButWrong])).toBeNull();
  });

  it("[ADR-0440] 同一个型号按思考档位分开比；这一档现在选不了，就不用它的成绩", () => {
    const sat = [
      result("a", 3, { thinkingLevel: "off", usdPerQuestion: 0.001 }),
      result("a", 11, { thinkingLevel: "low" }),
    ];
    const pick = (thinkingLevels: string[]) =>
      bestExaminedModelForJob(needs(), [model("a", { thinkingLevels })], sat)?.thinkingLevel;
    expect(pick(["off", "low"])).toBe("low");
    expect(pick(["off"])).toBe("off");
  });

  it("成绩差两道以上时，再快再便宜也用成绩好的", () => {
    const best = bestExaminedModelForJob(
      needs({ someoneWaits: true }),
      [model("a"), model("b")],
      [result("a", 9, { medianMs: 10, usdPerQuestion: 0.0001 }), result("b", 11)],
    );
    expect(best?.modelRef).toBe("b");
  });

  it("只差一道算分不出：有人在等用更快的，没人等用更便宜的", () => {
    const results = [
      result("quick", 11, { medianMs: 300, usdPerQuestion: 0.05 }),
      result("cheap", 12, { medianMs: 900, usdPerQuestion: 0.001 }),
    ];
    const models = [model("quick"), model("cheap")];
    expect(bestExaminedModelForJob(needs({ someoneWaits: true }), models, results)?.modelRef).toBe(
      "quick",
    );
    expect(bestExaminedModelForJob(needs(), models, results)?.modelRef).toBe("cheap");
  });

  it.each<[string, Partial<ExaminableModel>, Partial<ModelJobNeeds>]>([
    ["被模型商拒绝", { usable: false }, {}],
    ["装不下材料", { contextTokens: 9_999 }, {}],
    ["活要用工具而它不会", { usesTools: false }, { usesTools: true }],
  ])("%s的模型考满分也不选", (_why, flaw, need) => {
    const results = [result("flawed", 12), result("fit", 6)];
    expect(
      bestExaminedModelForJob(needs(need), [model("flawed", flaw), model("fit")], results)
        ?.modelRef,
    ).toBe("fit");
  });

  it.each<[string, readonly ExamResult[]]>([
    ["没考过", []],
    ["只考了一半", [result("a", 6, { questions: 6 })]],
    ["题目后来改过", [result("a", 12, { questionSetDigest: "sha256:old" })]],
    ["考的是别的题", [result("a", 12, { questionSet: "memory" })]],
    ["目录里已经没有它", [result("gone", 12)]],
  ])("%s就没有可选的", (_why, results) => {
    expect(bestExaminedModelForJob(needs(), [model("a")], results)).toBeNull();
  });

  it("同一个模型重考过，只认最近一次，成绩单的先后不影响", () => {
    const retaken = [
      result("a", 5, { finishedAt: "2026-12-28T00:00:00Z" }),
      result("a", 12),
      result("b", 9),
    ];
    for (const results of [retaken, [...retaken].reverse()])
      expect(bestExaminedModelForJob(needs(), [model("a"), model("b")], results)?.modelRef).toBe(
        "b",
      );
  });

  it("同一个模型的不同档位分开比", () => {
    const best = bestExaminedModelForJob(
      needs(),
      [model("a")],
      [result("a", 7, { thinkingLevel: "low" }), result("a", 11, { thinkingLevel: "medium" })],
    );
    expect(best?.thinkingLevel).toBe("medium");
  });
});

describe("主对话的自动", () => {
  const spend = (over: Partial<MonthEndSpend> = {}): MonthEndSpend => ({
    spentUsd: 80,
    capUsd: 200,
    daysLeft: 20,
    otherUsdPerDay: 1.5,
    mainConversationUsdPerDay: (ref) => ({ strong: 7, steady: 3.5 })[ref] ?? null,
    ...over,
  });
  const models = [model("strong"), model("steady")];
  const results = [result("strong", 12), result("steady", 8)];

  it("推到月底会超过花费上限的不选，哪怕它考得最好", () => {
    expect(projectedMonthEndUsd(spend(), "strong")).toBe(250);
    expect(bestAffordableMainModel(exam, models, results, spend())?.modelRef).toBe("steady");
  });

  it("额度够就用考得最好的", () => {
    expect(bestAffordableMainModel(exam, models, results, spend({ capUsd: 250 }))?.modelRef).toBe(
      "strong",
    );
  });

  it("算不出价钱的不选，谁都放不下时不给出选择", () => {
    expect(
      bestAffordableMainModel(exam, [model("unpriced")], [result("unpriced", 12)], spend()),
    ).toBeNull();
    expect(bestAffordableMainModel(exam, models, results, spend({ capUsd: 100 }))).toBeNull();
  });
});

describe("不合格两次退回主对话的模型", () => {
  const examined = "2026-12-20T00:00:00Z";
  it.each<[string, readonly string[], boolean]>([
    ["一次不退", ["2026-12-21T00:00:00Z"], false],
    ["一周内两次就退", ["2026-12-27T00:00:00Z", "2026-12-21T00:00:00Z"], true],
    ["隔了一周多不退", ["2026-12-21T00:00:00Z", "2026-12-28T00:00:01Z"], false],
    ["重新考过，以前的不算", ["2026-12-18T00:00:00Z", "2026-12-19T00:00:00Z"], false],
  ])("%s", (_name, failedAt, expected) => {
    expect(stepsBackToMainModel(failedAt, examined)).toBe(expected);
  });
});
