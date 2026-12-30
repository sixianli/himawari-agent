import type { TrialInput, TrialOutcome } from "./product-path-trial.ts";

export interface SkillQuestion extends Omit<TrialInput, "trial"> {
  readonly expect: { readonly saved: boolean; readonly trial?: string };
}

export function skillQuestionProblems(dataset: {
  readonly questions?: readonly SkillQuestion[];
}): string[];

export function scoreSkillQuestion(
  question: Pick<SkillQuestion, "turns" | "expect">,
  outcome: Pick<TrialOutcome, "ending" | "turnsSent" | "skills">,
): { readonly ok: boolean; readonly reasons: string[] };
