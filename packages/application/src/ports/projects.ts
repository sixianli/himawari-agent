import type { OwnerRuleScope } from "./owner-rules.js";

export interface ProjectLineRecord {
  readonly threadId: string;
  readonly projectId: string;
  readonly projectName: string;
  readonly createdAt: string;
}

export interface EndedProjectRun {
  readonly threadId: string;
  readonly runId: string;
  readonly status: "completed" | "failed" | "cancelled";
  readonly failuresInARow: number;
}

export interface ProjectStorePort {
  openLine(
    input: OwnerRuleScope & {
      readonly threadId: string;
      readonly projectId: string;
      readonly projectName: string;
      readonly now: string;
    },
  ): Promise<ProjectLineRecord>;
  readLine(
    input: OwnerRuleScope & { readonly threadId: string },
  ): Promise<ProjectLineRecord | undefined>;
  resumeLine(
    input: OwnerRuleScope & { readonly threadId: string; readonly now: string },
  ): Promise<void>;
  listEndedRuns(input: OwnerRuleScope): Promise<readonly EndedProjectRun[]>;
  markReported(
    input: OwnerRuleScope & { readonly threadId: string; readonly runId: string },
  ): Promise<void>;
}
