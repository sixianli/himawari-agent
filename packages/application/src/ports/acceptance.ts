import type { OwnerRuleScope } from "./owner-rules.js";

export const ACCEPTANCE_SUBJECT_KINDS = ["project_line", "subthread", "skill_trial"] as const;
export type AcceptanceSubjectKind = (typeof ACCEPTANCE_SUBJECT_KINDS)[number];

export const PUBLISHES_NOTHING_REQUIREMENT_ID = "r:publishes-nothing";
export const CHECKS_NOT_LOOSER_REQUIREMENT_ID = "r:checks-not-looser";
export const ADVISORY_REQUIREMENT_IDS: readonly string[] = [
  PUBLISHES_NOTHING_REQUIREMENT_ID,
  CHECKS_NOT_LOOSER_REQUIREMENT_ID,
];
export const ACCEPTANCE_OUTCOMES = ["met", "unmet", "unchecked"] as const;
export type AcceptanceOutcome = (typeof ACCEPTANCE_OUTCOMES)[number];

export const ACCEPTANCE_EVIDENCE_KINDS = ["screenshot", "command_output", "text", "file"] as const;
export type AcceptanceEvidenceKind = (typeof ACCEPTANCE_EVIDENCE_KINDS)[number];

export interface AcceptanceSubject {
  readonly kind: AcceptanceSubjectKind;
  readonly id: string;
}

export interface AcceptanceEvidenceRecord {
  readonly kind: AcceptanceEvidenceKind;
  readonly contentRef: string;
  readonly runId: string;
  readonly toolCallId: string;
}

export interface AcceptanceResultRecord {
  readonly requirementId: string;
  readonly outcome: AcceptanceOutcome;
  readonly reasonRef: string;
  readonly runId: string | null;
  readonly evidence: readonly AcceptanceEvidenceRecord[];
  readonly recordedAt: string;
}

export interface AcceptanceCheckRecord {
  readonly id: string;
  readonly subject: AcceptanceSubject;
  readonly version: string | null;
  readonly makerRunId: string;
  readonly requirementsRef: string;
  readonly requirementIds: readonly string[];
  readonly runIds: readonly string[];
  readonly results: readonly AcceptanceResultRecord[];
  readonly status: "open" | "finished" | "void";
  readonly passed: boolean;
  readonly startedAt: string;
  readonly endedAt: string | null;
}

export const ACCEPTANCE_REFUSALS = [
  "ACCEPTANCE_CHECK_MISSING",
  "ACCEPTANCE_CHECK_CLOSED",
  "ACCEPTANCE_CHECKER_IS_MAKER",
  "ACCEPTANCE_RUN_NOT_CHECKER",
  "ACCEPTANCE_REQUIREMENT_UNKNOWN",
  "ACCEPTANCE_EVIDENCE_MISSING",
  "ACCEPTANCE_EVIDENCE_NOT_FROM_CHECK",
  "ACCEPTANCE_RESULTS_INCOMPLETE",
] as const;
export type AcceptanceRefusal = (typeof ACCEPTANCE_REFUSALS)[number];

export type AcceptanceAnswer =
  | { readonly accepted: true; readonly check: AcceptanceCheckRecord }
  | { readonly accepted: false; readonly reason: AcceptanceRefusal };

export interface AcceptanceStorePort {
  begin(
    input: OwnerRuleScope & {
      readonly id: string;
      readonly subject: AcceptanceSubject;
      readonly version: string | null;
      readonly makerRunId: string;
      readonly requirementsRef: string;
      readonly requirementIds: readonly string[];
      readonly alongside?: readonly string[];
      readonly now: string;
    },
  ): Promise<AcceptanceCheckRecord>;
  addRun(
    input: OwnerRuleScope & { readonly id: string; readonly runId: string; readonly now: string },
  ): Promise<AcceptanceAnswer>;
  report(
    input: OwnerRuleScope & {
      readonly id: string;
      readonly runId: string;
      readonly requirementId: string;
      readonly outcome: AcceptanceOutcome;
      readonly reasonRef: string;
      readonly evidence: readonly Omit<AcceptanceEvidenceRecord, "runId">[];
      readonly now: string;
    },
  ): Promise<AcceptanceAnswer>;
  finish(
    input: OwnerRuleScope & {
      readonly id: string;
      readonly version: string | null;
      readonly unreportedReasonRef: string;
      readonly now: string;
    },
  ): Promise<AcceptanceAnswer>;
  read(input: OwnerRuleScope & { readonly id: string }): Promise<AcceptanceCheckRecord | undefined>;
  list(
    input: OwnerRuleScope & { readonly subject: AcceptanceSubject; readonly limit: number },
  ): Promise<readonly AcceptanceCheckRecord[]>;
}
