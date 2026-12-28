import type { SkillTrialArm } from "../ports/skill-trials.js";
import {
  baselineIsEnough,
  type CheckOutcomes,
  judgeSkillTrial,
  type SkillTrialJudgement,
} from "./skill-trial-verdict.js";

export type SkillTrialEnding = "returned" | "unreturned" | "over_budget" | "stopped" | "unprepared";

export interface SkillTrialAttempt {
  readonly taskId: string;
  readonly arm: SkillTrialArm;
  readonly ending: SkillTrialEnding | null;
  readonly outcomes: CheckOutcomes | null;
}

export interface SkillTrialPlannedTask {
  readonly id: string;
  readonly checkIds: readonly string[];
}

export type SkillTrialStep =
  | { readonly kind: "run"; readonly taskId: string; readonly arm: SkillTrialArm }
  | { readonly kind: "grade"; readonly taskId: string; readonly arm: SkillTrialArm }
  | { readonly kind: "wait" }
  | { readonly kind: "settle"; readonly judgement: SkillTrialJudgement };

const UNREAD: CheckOutcomes = Object.freeze({});

export function nextSkillTrialSteps(
  tasks: readonly SkillTrialPlannedTask[],
  attempts: readonly SkillTrialAttempt[],
): readonly SkillTrialStep[] {
  const [firstTask] = tasks;
  if (!firstTask || tasks.some(({ checkIds }) => checkIds.length === 0))
    return [{ kind: "settle", judgement: judgeSkillTrial([]) }];
  const attemptOf = (taskId: string, arm: SkillTrialArm) =>
    attempts.find((attempt) => attempt.taskId === taskId && attempt.arm === arm);
  const outcomesOf = (taskId: string, arm: SkillTrialArm) =>
    attemptOf(taskId, arm)?.outcomes ?? UNREAD;
  const opening = { taskId: firstTask.id, arm: "baseline" } as const;
  const first = attemptOf(firstTask.id, "baseline");
  if (first?.outcomes && baselineIsEnough(firstTask.checkIds, first.outcomes))
    return [
      {
        kind: "settle",
        judgement: {
          ...judgeSkillTrial([
            {
              taskId: firstTask.id,
              checkIds: firstTask.checkIds,
              candidate: UNREAD,
              baseline: first.outcomes,
            },
          ]),
          verdict: "not-needed",
        },
      },
    ];
  const wanted = first?.outcomes
    ? tasks.flatMap(({ id: taskId }) =>
        (["baseline", "candidate"] as const).map((arm) => ({ taskId, arm })),
      )
    : [opening];
  const steps = wanted.flatMap(({ taskId, arm }): readonly SkillTrialStep[] => {
    const attempt = attemptOf(taskId, arm);
    if (!attempt) return [{ kind: "run", taskId, arm }];
    if (attempt.outcomes) return [];
    return attempt.ending === null ? [{ kind: "wait" }] : [{ kind: "grade", taskId, arm }];
  });
  if (steps.length > 0) return steps;
  return [
    {
      kind: "settle",
      judgement: judgeSkillTrial(
        tasks.map(({ id, checkIds }) => ({
          taskId: id,
          checkIds,
          candidate: outcomesOf(id, "candidate"),
          baseline: outcomesOf(id, "baseline"),
        })),
      ),
    },
  ];
}
