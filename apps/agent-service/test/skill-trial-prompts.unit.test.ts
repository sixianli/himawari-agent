import * as prompts from "@himawari-agent/prompt-catalog";
import { describe, expect, it } from "vitest";
import { skillIndexText } from "../src/skill-catalog.js";

const TRIAL_PROMPTS = [
  prompts.SKILL_TRIAL_DONE_WHEN,
  prompts.SKILL_TRIAL_AVOID,
  prompts.SKILL_TRIAL_OWNER_WORDS,
  prompts.TRIAL_CHECK_WORK,
  prompts.TOOL_TRIAL_WORK,
  prompts.TOOL_ACCEPTANCE_REPORT,
  prompts.TOOL_RESULT_ACCEPTANCE_REPORTED,
  prompts.TOOL_RESULT_ACCEPTANCE_QUOTE,
  prompts.TOOL_RESULT_ACCEPTANCE_INVALID,
  prompts.TOOL_RESULT_TRIAL_WORK_GONE,
  prompts.SKILL_READING_BRIEF,
  prompts.SKILL_DESCRIPTION_BRIEF,
  prompts.TOOL_SKILL_CHOICE,
  prompts.TOOL_SKILL_DESCRIPTION,
  prompts.TOOL_RESULT_SKILL_CHOICE_INVALID,
  prompts.TOOL_RESULT_SKILL_DESCRIPTION_INVALID,
  prompts.TOOL_RESULT_TRIAL_TOOL_FAILED,
  prompts.SKILL_TRIAL_REPORT_EVENT,
  prompts.SKILL_TRIAL_VERDICT_BETTER,
  prompts.SKILL_TRIAL_VERDICT_NOT_READ,
  prompts.SKILL_TRIAL_VERDICT_NOT_BETTER,
  prompts.SKILL_TRIAL_VERDICT_NOT_NEEDED,
  prompts.SKILL_TRIAL_VERDICT_UNDECIDED,
  prompts.SKILL_PLANNING_BRIEF,
  prompts.TOOL_SKILL_TRIAL_PLAN,
  prompts.TOOL_RESULT_SKILL_TRIAL_PLAN_INVALID,
  prompts.SKILL_TRIAL_VERDICT_UNTRIED,
  prompts.SKILL_IMPORT_REPORT_EVENT,
];

describe("[ADR-0368] what the model is told about skills it proposes and tries", () => {
  it("lists every trial prompt for review", () => {
    const listed = prompts.promptCatalogEntries().map(({ id }) => id);
    expect(listed).toEqual(expect.arrayContaining(TRIAL_PROMPTS.map(({ id }) => id)));
  });

  it("sends the fixed text of every trial prompt to the model unmasked", () => {
    const written = prompts.trustedPromptTexts(TRIAL_PROMPTS);
    expect(written.length).toBeGreaterThan(0);
    expect(prompts.TRUSTED_PROMPT_TEXTS).toEqual(expect.arrayContaining([...written]));
  });

  it("asks for a proposal after hard-won work, and for none after one-off work", () => {
    const told = skillIndexText([{ name: "expense-report", description: "报销", version: 1 }]);
    expect(told).toContain("用 skill_write 的 propose 提议存下来");
    expect(told).toContain("只做这一次的不提");
  });

  it("has the review look back at finished work for a skill without speaking up for it", () => {
    const told = prompts.renderPrompt(prompts.REVIEW_DUE_EVENT, {
      due: "9:00",
      basis: "",
      focus: "",
      owed: "",
      rules: "",
    });
    expect(told).toContain("再用 skill_write 的 propose 提出来");
    expect(told).toContain("不用为这个开口");
  });

  it("sends a way of doing things to a skill at the moment the model would store it as a memory", () => {
    expect(prompts.TOOL_MEMORY_SAVE.text).toContain(
      "是做法，不存成规矩，也不按 preference 存，用 skill_write 存成技能",
    );
    expect(prompts.TOOL_GUIDELINE_REMEMBERING.text).toContain(
      "不记成记忆，用 skill_write 存成技能",
    );
  });

  it("says in the one line shown before the tool is loaded that it also takes unasked proposals", () => {
    expect(prompts.TOOL_SKILL_WRITE.text.split("。")[0]).toContain("不等用户开口也用它提议");
  });
});
