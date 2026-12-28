export type CheckOutcome = "passed" | "failed" | "unverified";
export type CheckOutcomes = Readonly<Record<string, CheckOutcome>>;

export interface TrialTaskOutcome {
  readonly taskId: string;
  readonly checkIds: readonly string[];
  readonly candidate: CheckOutcomes;
  readonly baseline: CheckOutcomes;
}

export type SkillTrialVerdict = "better" | "not-needed" | "not-better" | "undecided";

export interface SkillTrialCheckTally {
  readonly id: string;
  readonly candidate: number;
  readonly baseline: number;
  readonly tasks: number;
}

export interface SkillTrialJudgement {
  readonly verdict: SkillTrialVerdict;
  readonly checks: readonly SkillTrialCheckTally[];
}

interface Pair {
  readonly id: string;
  readonly candidate: CheckOutcome;
  readonly baseline: CheckOutcome;
}

function pairsOf(tasks: readonly TrialTaskOutcome[]): readonly Pair[] {
  return tasks.flatMap((task) =>
    task.checkIds.map((id) => ({
      id,
      candidate: task.candidate[id] ?? "unverified",
      baseline: task.baseline[id] ?? "unverified",
    })),
  );
}

function decided(
  pairs: readonly Pair[],
  unverified: { readonly candidate: boolean; readonly baseline: boolean },
): Exclude<SkillTrialVerdict, "undecided"> {
  const read = pairs.map(({ candidate, baseline }) => ({
    candidate: candidate === "unverified" ? unverified.candidate : candidate === "passed",
    baseline: baseline === "unverified" ? unverified.baseline : baseline === "passed",
  }));
  if (read.every(({ baseline }) => baseline)) return "not-needed";
  const worse = read.some(({ candidate, baseline }) => baseline && !candidate);
  const gained = read.some(({ candidate, baseline }) => candidate && !baseline);
  return gained && !worse ? "better" : "not-better";
}

export function judgeSkillTrial(tasks: readonly TrialTaskOutcome[]): SkillTrialJudgement {
  const pairs = pairsOf(tasks);
  const checks = [...new Set(pairs.map(({ id }) => id))].map((id) => {
    const asked = pairs.filter((pair) => pair.id === id);
    return {
      id,
      candidate: asked.filter(({ candidate }) => candidate === "passed").length,
      baseline: asked.filter(({ baseline }) => baseline === "passed").length,
      tasks: asked.length,
    };
  });
  if (pairs.length === 0) return { verdict: "undecided", checks };
  const verdicts = new Set(
    [true, false].flatMap((candidate) =>
      [true, false].map((baseline) => decided(pairs, { candidate, baseline })),
    ),
  );
  const [verdict = "undecided"] = verdicts;
  return { verdict: verdicts.size === 1 ? verdict : "undecided", checks };
}

export function baselineIsEnough(checkIds: readonly string[], baseline: CheckOutcomes): boolean {
  return checkIds.length > 0 && checkIds.every((id) => baseline[id] === "passed");
}

export interface SkillReadingAnswer {
  readonly shouldRead: boolean;
  readonly read: boolean;
}

export function isReadWhenItShould(answers: readonly SkillReadingAnswer[]): boolean {
  return [true, false].every((shouldRead) => {
    const asked = answers.filter((answer) => answer.shouldRead === shouldRead);
    const right = asked.filter(({ read }) => read === shouldRead).length;
    return asked.length > 0 && right * 2 > asked.length;
  });
}
