import { describe, expect, it } from "vitest";
import { readSkillTrialPlan, SkillTrialPlanError } from "../src/skill-trial-plan.js";

const plan = {
  tasks: [
    { objective: "把收据做成报销表", materials: "receipts/11 月", deliver: "一份 Excel" },
    { objective: "把收据做成报销表", materials: "receipts/10 月", deliver: "一份 Excel" },
  ],
  checks: [
    { text: "日期用收据上的", quote: "日期要用收据上的，不要用今天" },
    { text: "分类各有小计", quote: "每个分类下面加个小计" },
  ],
  readFor: ["帮我报一下上个月的销", "把这些收据做成表"],
  notFor: ["东京天气怎么样", "把这张表改成蓝色"],
};

function problem(value: unknown): string {
  try {
    readSkillTrialPlan(value);
  } catch (error) {
    if (error instanceof SkillTrialPlanError) return error.problem;
    throw error;
  }
  return "";
}

describe("[ADR-0368] the tasks and checks a skill is tried with", () => {
  it("numbers the two tasks and the checks, and keeps the owner's words each check came from", () => {
    const read = readSkillTrialPlan(plan);
    expect(read.tasks.map(({ id, materials }) => [id, materials])).toEqual([
      ["task-1", "receipts/11 月"],
      ["task-2", "receipts/10 月"],
    ]);
    expect(read.checks[1]).toEqual({
      id: "check-2",
      text: "分类各有小计",
      quote: "每个分类下面加个小计",
    });
  });

  it.each([
    ["only the task it was learned from", { ...plan, tasks: plan.tasks.slice(0, 1) }, "正好 2 个"],
    ["the same task twice", { ...plan, tasks: [plan.tasks[0], plan.tasks[0]] }, "重复"],
    ["no checks", { ...plan, checks: [] }, "checks"],
    ["a check without the owner's words", { ...plan, checks: [{ text: "好看" }] }, "quote"],
    ["the same check twice", { ...plan, checks: [plan.checks[0], plan.checks[0]] }, "重复"],
    ["no words that should not read it", { ...plan, notFor: [] }, "notFor"],
    ["words on both sides", { ...plan, notFor: plan.readFor }, "重复"],
    ["something it does not know", { ...plan, score: 1 }, "score"],
    ["not a plan", "试一下", "对象"],
  ])("REVERSE: refuses %s", (_case, value, said) => {
    expect(problem(value)).toContain(said);
  });
});
