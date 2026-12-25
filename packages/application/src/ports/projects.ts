import type { OwnerRuleScope } from "./owner-rules.js";

export const PROJECT_KINDS = ["project", "online"] as const;
export type ProjectKind = (typeof PROJECT_KINDS)[number];

export interface ProjectLineRecord {
  readonly threadId: string;
  readonly projectId: string;
  readonly projectName: string;
  readonly kind: ProjectKind;
  readonly computer: string | null;
  readonly requirementsRef: string | null;
  readonly checksThreadId: string | null;
  readonly reminders: number;
  readonly repairsMain: boolean;
  readonly afterThreadId: string | null;
  readonly createdAt: string;
}

export interface EndedProjectRun {
  readonly threadId: string;
  readonly runId: string;
  readonly status: "completed" | "failed" | "cancelled";
  readonly failuresInARow: number;
}

export interface LeftOnlineComputer {
  readonly projectId: string;
  readonly threadId: string;
  readonly jobRef: string | null;
}

export interface ProjectOrderRecord {
  readonly number: number;
  readonly contentRef: string;
  readonly budgetMicros: number;
  readonly spentBeforeMicros: number;
  readonly agreedAt: string;
}

export interface ProjectVersionRecord {
  readonly number: number;
  readonly commit: string;
  readonly checkId: string;
  readonly lineThreadId: string;
  readonly titleRef: string;
  readonly backTo: number | null;
  readonly createdAt: string;
}

export interface ProjectRecord {
  readonly id: string;
  readonly name: string;
  readonly createdAt: string;
  readonly order: ProjectOrderRecord | null;
  readonly lines: readonly ProjectLineRecord[];
  readonly versions: readonly ProjectVersionRecord[];
  readonly spentMicros: number;
}

export interface ProjectStorePort {
  placeOrder(
    input: OwnerRuleScope & {
      readonly projectId: string;
      readonly projectName: string;
      readonly orderKey: string;
      readonly contentRef: string;
      readonly budgetMicros: number;
      readonly raisesBudgetOnly: boolean;
      readonly now: string;
    },
  ): Promise<ProjectRecord>;
  read(
    input: OwnerRuleScope & ({ readonly name: string } | { readonly projectId: string }),
  ): Promise<ProjectRecord | undefined>;
  list(input: OwnerRuleScope): Promise<readonly ProjectRecord[]>;
  openLine(
    input: OwnerRuleScope & {
      readonly threadId: string;
      readonly projectId: string;
      readonly requirementsRef: string | null;
      readonly checksThreadId: string | null;
      readonly repairsMain?: boolean;
      readonly afterThreadId?: string;
      readonly now: string;
    },
  ): Promise<ProjectLineRecord>;
  openOnline(
    input: OwnerRuleScope & {
      readonly threadId: string;
      readonly jobRef: string;
      readonly now: string;
    },
  ): Promise<ProjectLineRecord>;
  setComputer(
    input: OwnerRuleScope & { readonly threadId: string; readonly computer: string },
  ): Promise<void>;
  listLeftOnline(input: OwnerRuleScope): Promise<readonly LeftOnlineComputer[]>;
  closeOnline(
    input: OwnerRuleScope & { readonly projectId: string; readonly now: string },
  ): Promise<void>;
  readBudget(
    input: OwnerRuleScope & { readonly threadId: string },
  ): Promise<{ readonly capMicros: number; readonly spentMicros: number } | undefined>;
  readLine(
    input: OwnerRuleScope & { readonly threadId: string },
  ): Promise<ProjectLineRecord | undefined>;
  setRequirements(
    input: OwnerRuleScope & { readonly threadId: string; readonly requirementsRef: string },
  ): Promise<void>;
  setReminders(
    input: OwnerRuleScope & { readonly threadId: string; readonly reminders: number },
  ): Promise<void>;
  resumeLine(
    input: OwnerRuleScope & { readonly threadId: string; readonly now: string },
  ): Promise<void>;
  addVersion(
    input: OwnerRuleScope & {
      readonly projectId: string;
      readonly commit: string;
      readonly checkId: string;
      readonly lineThreadId: string;
      readonly titleRef: string;
      readonly backTo: number | null;
      readonly now: string;
    },
  ): Promise<ProjectVersionRecord>;
  rememberRun(
    input: OwnerRuleScope & {
      readonly projectId: string;
      readonly runId: string;
      readonly now: string;
    },
  ): Promise<void>;
  projectsOfRuns(
    input: OwnerRuleScope & { readonly runIds: readonly string[] },
  ): Promise<readonly { readonly runId: string; readonly projectId: string }[]>;
  listEndedRuns(
    input: OwnerRuleScope & { readonly kind: ProjectKind },
  ): Promise<readonly EndedProjectRun[]>;
  markReported(
    input: OwnerRuleScope & { readonly threadId: string; readonly runId: string },
  ): Promise<void>;
}
