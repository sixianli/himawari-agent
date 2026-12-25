import type { OwnerRuleScope } from "./owner-rules.js";
import type { OwnerSkillSource } from "./owner-skills.js";

export type SkillTrialArm = "candidate" | "baseline";
export type SkillTrialSettledState =
  | "better"
  | "not_better"
  | "not_needed"
  | "not_read"
  | "undecided"
  | "stopped";
export type SkillTrialState = "running" | SkillTrialSettledState;

export interface SkillTrial {
  readonly id: string;
  readonly name: string;
  readonly source: OwnerSkillSource;
  readonly baseVersion: number | null;
  readonly contentRef: string;
  readonly digest: string;
  readonly planRef: string;
  readonly evidenceRef: string;
  readonly runId: string;
  readonly toolCallId: string;
  readonly state: SkillTrialState;
  readonly resultRef: string | null;
  readonly createdAt: string;
  readonly settledAt: string | null;
}

export interface SkillTrialGrade {
  readonly trialId: string;
  readonly taskId: string;
  readonly arm: SkillTrialArm;
  readonly gradeRef: string;
  readonly spentMicros: number;
  readonly gradedAt: string;
}

type TrialId = OwnerRuleScope & { readonly id: string };

export interface SkillTrialStorePort {
  open(
    input: TrialId &
      Omit<SkillTrial, "id" | "state" | "resultRef" | "createdAt" | "settledAt"> & {
        readonly now: string;
      },
  ): Promise<SkillTrial>;
  read(input: TrialId): Promise<SkillTrial | undefined>;
  list(
    input: OwnerRuleScope & {
      readonly state: SkillTrialState | null;
      readonly name: string | null;
    },
  ): Promise<readonly SkillTrial[]>;
  grades(input: TrialId): Promise<readonly SkillTrialGrade[]>;
  grade(
    input: TrialId & Omit<SkillTrialGrade, "trialId" | "gradedAt"> & { readonly now: string },
  ): Promise<void>;
  settle(
    input: TrialId & {
      readonly state: SkillTrialSettledState;
      readonly resultRef: string;
      readonly now: string;
    },
  ): Promise<SkillTrial>;
  spentMicros(input: OwnerRuleScope & { readonly since: string }): Promise<number>;
}
