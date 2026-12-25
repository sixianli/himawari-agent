import type { OwnerRuleScope } from "./owner-rules.js";

export const TRIAL_ENDINGS = [
  "returned",
  "unreturned",
  "over_budget",
  "stopped",
  "unprepared",
] as const;

export type TrialEnding = (typeof TRIAL_ENDINGS)[number];

export interface TrialRecord {
  readonly threadId: string;
  readonly kind: string;
  readonly subjectRef: string;
  readonly subjectVersion: string;
  readonly skillName: string | null;
  readonly skillRef: string | null;
  readonly skillReadAt: string | null;
  readonly startedAt: string;
  readonly ending: TrialEnding | null;
  readonly filesTruncated: boolean;
  readonly settledAt: string | null;
  readonly draftDroppedAt: string | null;
}

export interface UnfinishedTrial extends TrialRecord {
  readonly work: "unqueued" | "underway" | "over";
}

export interface TrialAction {
  readonly runId: string;
  readonly toolCallId: string;
  readonly step: string;
  readonly tool: string;
  readonly detailRef: string;
  readonly recordedAt: string;
}

export interface TrialFile {
  readonly path: string;
  readonly kind: "created" | "modified" | "deleted";
  readonly sizeBytes: number;
  readonly sha256: string | null;
  readonly contentRef: string | null;
}

export interface TrialGivenFile {
  readonly path: string;
  readonly sha256: string | null;
  readonly contentRef: string | null;
}

type TrialInput = OwnerRuleScope & { readonly threadId: string };

export interface TrialStorePort {
  start(
    input: TrialInput &
      Pick<
        TrialRecord,
        "kind" | "subjectRef" | "subjectVersion" | "skillName" | "skillRef" | "startedAt"
      > & { readonly givenFiles: readonly TrialGivenFile[] },
  ): Promise<TrialRecord>;
  read(input: TrialInput): Promise<TrialRecord | undefined>;
  listUnfinished(input: OwnerRuleScope): Promise<readonly UnfinishedTrial[]>;
  listBySubject(
    input: OwnerRuleScope & { readonly kind: string; readonly subjectRef: string },
  ): Promise<readonly TrialRecord[]>;
  listGivenFiles(input: TrialInput): Promise<readonly TrialGivenFile[]>;
  noteSkillRead(input: TrialInput & { readonly now: string }): Promise<void>;
  recordAction(input: TrialInput & TrialAction): Promise<void>;
  listActions(input: TrialInput): Promise<readonly TrialAction[]>;
  listRuns(input: TrialInput): Promise<readonly string[]>;
  settle(
    input: TrialInput & {
      readonly ending: TrialEnding;
      readonly files: readonly TrialFile[];
      readonly filesTruncated: boolean;
      readonly now: string;
    },
  ): Promise<TrialRecord>;
  listFiles(input: TrialInput): Promise<readonly TrialFile[]>;
  noteDraftDropped(input: TrialInput & { readonly now: string }): Promise<void>;
  expire(
    input: OwnerRuleScope & { readonly settledBefore: string; readonly limit: number },
  ): Promise<number>;
}
