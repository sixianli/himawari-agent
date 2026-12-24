import type { OwnerRuleScope } from "./owner-rules.js";

export interface ProjectRepositoryRecord {
  readonly projectId: string;
  readonly repository: string;
  readonly defaultBranch: string;
  readonly madeHere: boolean;
  readonly connectedAt: string;
}

export type ProjectPullState = "open" | "merged" | "closed";
export type ProjectPullChecks = "none" | "running" | "passed" | "failed" | "not_started";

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
}

export interface ProjectGithubStorePort {
  connect(
    input: OwnerRuleScope & Omit<ProjectRepositoryRecord, "connectedAt"> & { readonly now: string },
  ): Promise<ProjectRepositoryRecord>;
  repository(
    input: OwnerRuleScope & { readonly projectId: string },
  ): Promise<ProjectRepositoryRecord | undefined>;
  pulls(
    input: OwnerRuleScope & { readonly projectId: string },
  ): Promise<readonly ProjectPullRecord[]>;
  savePull(input: OwnerRuleScope & ProjectPullRecord): Promise<void>;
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
