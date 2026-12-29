import { describe, expect, it } from "vitest";
import {
  nextSkillTrialSteps,
  type SkillTrialAttempt,
  type SkillTrialEnding,
} from "../src/services/skill-trial-steps.js";
import type { CheckOutcome } from "../src/services/skill-trial-verdict.js";

const CHECKS = ["dates", "totals"];
const plan = ["same", "other"].map((id) => ({ id, checkIds: CHECKS }));
const did = (
  taskId: string,
  arm: SkillTrialAttempt["arm"],
  marks: string | null,
  ending: SkillTrialEnding | null = "returned",
): SkillTrialAttempt => ({
  taskId,
  arm,
  ending,
  outcomes:
    marks === null
      ? null
      : Object.fromEntries(
          CHECKS.map((id, index): [string, CheckOutcome] => [
            id,
            marks[index] === "o" ? "passed" : "failed",
          ]),
        ),
});

describe("[ADR-0368] trying a skill step by step", () => {
  it("does the same task again without the skill first, and nothing else until it is graded", () => {
    expect(nextSkillTrialSteps(plan, [])).toEqual([
      { kind: "run", taskId: "same", arm: "baseline" },
    ]);
    expect(nextSkillTrialSteps(plan, [did("same", "baseline", null, null)])).toEqual([
      { kind: "wait" },
    ]);
    expect(nextSkillTrialSteps(plan, [did("same", "baseline", null)])).toEqual([
      { kind: "grade", taskId: "same", arm: "baseline" },
    ]);
  });

  it("REVERSE: stops there when nothing was missing without the skill", () => {
    expect(nextSkillTrialSteps(plan, [did("same", "baseline", "oo")])).toMatchObject([
      { kind: "settle", judgement: { verdict: "not-needed" } },
    ]);
  });

  it("runs the rest, grades each as it ends, and settles once all are graded", () => {
    const first = did("same", "baseline", "ox");
    expect(nextSkillTrialSteps(plan, [first])).toEqual([
      { kind: "run", taskId: "same", arm: "candidate" },
      { kind: "run", taskId: "other", arm: "baseline" },
      { kind: "run", taskId: "other", arm: "candidate" },
    ]);
    const under = [first, did("same", "candidate", "oo"), did("other", "baseline", null)];
    expect(nextSkillTrialSteps(plan, [...under, did("other", "candidate", null, null)])).toEqual([
      { kind: "grade", taskId: "other", arm: "baseline" },
      { kind: "wait" },
    ]);
    expect(
      nextSkillTrialSteps(plan, [
        first,
        did("same", "candidate", "oo"),
        did("other", "baseline", "ox"),
        did("other", "candidate", "oo"),
      ]),
    ).toMatchObject([{ kind: "settle", judgement: { verdict: "better" } }]);
  });

  it("REVERSE: an attempt that ran out of money or was stopped is graded, not run again", () => {
    for (const ending of ["over_budget", "stopped", "unreturned"] as const)
      expect(nextSkillTrialSteps(plan, [did("same", "baseline", null, ending)])).toEqual([
        { kind: "grade", taskId: "same", arm: "baseline" },
      ]);
  });

  it("REVERSE: a plan without tasks or checks is left to the owner instead of running", () => {
    expect(nextSkillTrialSteps([], [])).toMatchObject([
      { kind: "settle", judgement: { verdict: "undecided" } },
    ]);
    expect(nextSkillTrialSteps([{ id: "a", checkIds: [] }], [])).toMatchObject([
      { kind: "settle", judgement: { verdict: "undecided" } },
    ]);
  });
});
