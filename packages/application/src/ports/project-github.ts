import type { OwnerRuleScope } from "./owner-rules.js";

export interface ProjectRepositoryRecord {
  readonly projectId: string;
  readonly repository: string;
  readonly defaultBranch: string;
  readonly madeHere: boolean;
  readonly autoMerge: boolean;
  readonly connectedAt: string;
}

export type ProjectPullState = "open" | "merged" | "closed";
export type ProjectPullChecks = "none" | "running" | "passed" | "failed" | "not_started";

export type ProjectMergeState = "asked" | "queued" | "merged";

export interface ProjectMergeRecord {
  readonly state: ProjectMergeState;
  readonly acceptedCommit: string;
  readonly updatedCommit: string | null;
  readonly mergedCommit: string | null;
  readonly checkId: string;
  readonly version: number | null;
  readonly approvedByOwner: boolean;
  readonly runId: string;
  readonly resultRef: string;
  readonly acceptedAt: string;
  readonly mergedAt: string | null;
  readonly mainCheckedAt: string | null;
}

export interface ProjectPlannedLine {
  readonly id: string;
  readonly projectId: string;
  readonly afterThreadIds: readonly string[];
  readonly runId: string;
  readonly contentRef: string;
  readonly plannedAt: string;
}

export interface ProjectPullRecord {
  readonly threadId: string;
  readonly number: number;
  readonly state: ProjectPullState;
  readonly headCommit: string;
  readonly checks: ProjectPullChecks;
  readonly noteRef: string | null;
  readonly heardUntil: string;
  readonly waitingRunId: string | null;
  readonly waitingSince: string | null;
  readonly notifiedAt: string | null;
  readonly lookedAt: string;
  readonly merge: ProjectMergeRecord | null;
}

export interface ProjectGithubStorePort {
  connect(
    input: OwnerRuleScope &
      Omit<ProjectRepositoryRecord, "autoMerge" | "connectedAt"> & { readonly now: string },
  ): Promise<ProjectRepositoryRecord>;
  repository(
    input: OwnerRuleScope & { readonly projectId: string },
  ): Promise<ProjectRepositoryRecord | undefined>;
  pulls(
    input: OwnerRuleScope & { readonly projectId: string },
  ): Promise<readonly ProjectPullRecord[]>;
  savePull(input: OwnerRuleScope & Omit<ProjectPullRecord, "merge">): Promise<void>;
  setAutoMerge(
    input: OwnerRuleScope & { readonly projectId: string; readonly on: boolean },
  ): Promise<void>;
  saveMerge(
    input: OwnerRuleScope &
      ProjectMergeRecord & { readonly threadId: string; readonly number: number },
  ): Promise<void>;
  dropMerge(
    input: OwnerRuleScope & { readonly threadId: string; readonly number: number },
  ): Promise<void>;
  planLine(input: OwnerRuleScope & ProjectPlannedLine): Promise<void>;
  plannedLines(input: OwnerRuleScope): Promise<readonly ProjectPlannedLine[]>;
  dropPlannedLine(input: OwnerRuleScope & { readonly id: string }): Promise<void>;
  notify(
    input: OwnerRuleScope & { readonly repository: string; readonly now: string },
  ): Promise<{ readonly projects: number; readonly pulls: number }>;
  listDue(
    input: OwnerRuleScope & {
      readonly lookedBefore: string;
      readonly waitingLookedBefore: string;
    },
  ): Promise<readonly ProjectPullRecord[]>;
}
