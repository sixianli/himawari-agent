import { describe, expect, it } from "vitest";
import {
  baselineIsEnough,
  type CheckOutcome,
  isReadWhenItShould,
  judgeSkillTrial,
} from "../src/services/skill-trial-verdict.js";

const MARKS: Readonly<Record<string, CheckOutcome>> = {
  o: "passed",
  x: "failed",
  "?": "unverified",
};
const CHECKS = ["dates", "totals", "receipts"];

const outcomes = (marks: string) =>
  Object.fromEntries(CHECKS.map((id, index) => [id, MARKS[marks[index] ?? "?"] as CheckOutcome]));
const verdict = (...tasks: readonly (readonly [candidate: string, baseline: string])[]) =>
  judgeSkillTrial(
    tasks.map(([candidate, baseline], index) => ({
      taskId: `task-${index}`,
      checkIds: CHECKS,
      candidate: outcomes(candidate),
      baseline: outcomes(baseline),
    })),
  );

describe("[ADR-0368] deciding whether a skill is worth keeping", () => {
  it("keeps one that does more and makes nothing worse, and shows how often each check was met", () => {
    expect(verdict(["ooo", "oxo"], ["ooo", "xxo"])).toEqual({
      verdict: "better",
      checks: [
        { id: "dates", candidate: 2, baseline: 1, tasks: 2 },
        { id: "totals", candidate: 2, baseline: 0, tasks: 2 },
        { id: "receipts", candidate: 2, baseline: 2, tasks: 2 },
      ],
    });
  });

  it("REVERSE: does not keep one that makes any check worse, however much else it gains", () => {
    expect(verdict(["oox", "xxo"], ["ooo", "xxx"]).verdict).toBe("not-better");
    expect(verdict(["oxo", "xoo"], ["xoo", "oxo"]).verdict).toBe("not-better");
  });

  it("REVERSE: a new version that breaks what an earlier task asked for is not kept", () => {
    const tasks = (old: CheckOutcome) => [
      {
        taskId: "new",
        checkIds: ["currency"],
        candidate: { currency: "passed" as const },
        baseline: { currency: "failed" as const },
      },
      {
        taskId: "old",
        checkIds: ["dates"],
        candidate: { dates: old },
        baseline: { dates: "passed" as const },
      },
    ];
    expect(judgeSkillTrial(tasks("passed"))).toMatchObject({
      verdict: "better",
      checks: [
        { id: "currency", tasks: 1 },
        { id: "dates", tasks: 1 },
      ],
    });
    expect(judgeSkillTrial(tasks("failed")).verdict).toBe("not-better");
  });

  it("REVERSE: does not keep one that changes nothing or is not needed", () => {
    expect(verdict(["oxo", "oxo"], ["oxo", "oxo"]).verdict).toBe("not-better");
    expect(verdict(["ooo", "ooo"], ["ooo", "ooo"]).verdict).toBe("not-needed");
    expect(verdict(["oxo", "ooo"], ["ooo", "ooo"]).verdict).toBe("not-needed");
  });

  it("leaves it to the owner only when what could not be checked would change the answer", () => {
    expect(verdict(["oo?", "oxo"], ["ooo", "oxo"]).verdict).toBe("undecided");
    expect(verdict(["ox?", "ooo"], ["ooo", "oxo"]).verdict).toBe("not-better");
    expect(verdict(["oo?", "oxx"], ["ooo", "oxo"]).verdict).toBe("better");
    expect(verdict().verdict).toBe("undecided");
    expect(
      judgeSkillTrial([{ taskId: "a", checkIds: [], candidate: {}, baseline: {} }]).verdict,
    ).toBe("undecided");
  });

  it("stops after the first run without the skill only when every check was met", () => {
    expect(baselineIsEnough(CHECKS, outcomes("ooo"))).toBe(true);
    expect(baselineIsEnough(CHECKS, outcomes("oo?"))).toBe(false);
    expect(baselineIsEnough([], {})).toBe(false);
  });

  it("wants most of the words that should read it to read it, and most of the others not to", () => {
    const answers = (should: string, shouldNot: string) => [
      ...[...should].map((mark) => ({ shouldRead: true, read: mark === "o" })),
      ...[...shouldNot].map((mark) => ({ shouldRead: false, read: mark === "o" })),
    ];
    expect(isReadWhenItShould(answers("oox", "xxo"))).toBe(true);
    expect(isReadWhenItShould(answers("ooo", "oox"))).toBe(false);
    expect(isReadWhenItShould(answers("ox", "xx"))).toBe(false);
    expect(isReadWhenItShould(answers("ooo", ""))).toBe(false);
  });
});
