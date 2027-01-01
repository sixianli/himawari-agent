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
  readonly brokeInARow: readonly string[];
  readonly modelRefusedAt: string | null;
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

export interface ProjectWordsRecord {
  readonly id: string;
  readonly projectId: string;
  readonly messageId: string;
  readonly questionMessageId: string | null;
  readonly saidThreadId: string;
  readonly saidRunId: string;
  readonly saidAt: string;
  readonly answeredAt: string | null;
}

export interface ProjectLimitRecord {
  readonly budgetMicros: number | null;
}

export interface HeardProjectWordsRecord extends ProjectWordsRecord {
  readonly heardByRunId: string;
  readonly heardStatus: "completed" | "failed" | "cancelled";
}

export interface ProjectRecord {
  readonly id: string;
  readonly name: string;
  readonly createdAt: string;
  readonly coordinatorThreadId: string | null;
  readonly order: ProjectOrderRecord | null;
  readonly lines: readonly ProjectLineRecord[];
  readonly versions: readonly ProjectVersionRecord[];
  readonly spentMicros: number;
}

export interface ProjectNoteRecord {
  readonly id: string;
  readonly contentRef: string;
  readonly notedAt: string;
}

export interface ProjectLetterRecord {
  readonly id: string;
  readonly fromThreadId: string;
  readonly toThreadId: string | null;
  readonly answersId: string | null;
  readonly contentRef: string;
  readonly sentAt: string;
  readonly settledAt: string | null;
}

export interface ProjectStorePort {
  keepForFinal(
    input: OwnerRuleScope & {
      readonly projectId: string;
      readonly requirements: number;
      readonly now: string;
    },
  ): Promise<number>;
  addLetter(
    input: OwnerRuleScope & {
      readonly id: string;
      readonly projectId: string;
      readonly fromThreadId: string;
      readonly toThreadId: string | null;
      readonly answersId: string | null;
      readonly contentRef: string;
      readonly now: string;
    },
  ): Promise<void>;
  settleLetter(
    input: OwnerRuleScope & { readonly id: string; readonly now: string },
  ): Promise<void>;
  listLetters(
    input: OwnerRuleScope & { readonly projectId: string },
  ): Promise<readonly ProjectLetterRecord[]>;
  drop(
    input: OwnerRuleScope & {
      readonly projectId: string;
      readonly subject: string;
      readonly now: string;
    },
  ): Promise<void>;
  listDrops(input: OwnerRuleScope & { readonly projectId: string }): Promise<readonly string[]>;
  addNote(
    input: OwnerRuleScope & {
      readonly id: string;
      readonly projectId: string;
      readonly contentRef: string;
      readonly now: string;
    },
  ): Promise<void>;
  removeNote(
    input: OwnerRuleScope & { readonly projectId: string; readonly id: string },
  ): Promise<boolean>;
  listNotes(
    input: OwnerRuleScope & { readonly projectId: string },
  ): Promise<readonly ProjectNoteRecord[]>;
  create(
    input: OwnerRuleScope & {
      readonly projectId: string;
      readonly projectName: string;
      readonly now: string;
    },
  ): Promise<ProjectRecord>;
  setCoordinator(
    input: OwnerRuleScope & {
      readonly projectId: string;
      readonly threadId: string;
      readonly now: string;
    },
  ): Promise<void>;
  coordinatedBy(
    input: OwnerRuleScope & { readonly threadId: string },
  ): Promise<ProjectRecord | undefined>;
  keepWords(
    input: OwnerRuleScope & {
      readonly id: string;
      readonly projectId: string;
      readonly messageId: string;
      readonly questionMessageId?: string;
      readonly saidRunId: string;
      readonly now: string;
    },
  ): Promise<boolean>;
  listWords(
    input: OwnerRuleScope & { readonly projectId: string },
  ): Promise<readonly ProjectWordsRecord[]>;
  listHeardWords(
    input: OwnerRuleScope & { readonly sourceKind: string },
  ): Promise<readonly HeardProjectWordsRecord[]>;
  listOwnerMessages(
    input: OwnerRuleScope & {
      readonly threadId: string;
      readonly before: number | null;
      readonly limit: number;
    },
  ): Promise<readonly { readonly messageId: string; readonly sequence: number }[]>;
  questionBefore(input: OwnerRuleScope & { readonly messageId: string }): Promise<string | null>;
  noteSaying(
    input: OwnerRuleScope & {
      readonly projectId: string;
      readonly messageId: string;
      readonly now: string;
    },
  ): Promise<void>;
  noteQuestion(
    input: OwnerRuleScope & {
      readonly projectId: string;
      readonly subject: string;
      readonly now: string;
    },
  ): Promise<void>;
  askedAt(
    input: OwnerRuleScope & { readonly projectId: string; readonly subject: string },
  ): Promise<string | null>;
  readLimit(input: OwnerRuleScope): Promise<ProjectLimitRecord | null>;
  setLimit(
    input: OwnerRuleScope & { readonly budgetMicros: number | null; readonly now: string },
  ): Promise<void>;
  markAnswered(
    input: OwnerRuleScope & { readonly id: string; readonly now: string },
  ): Promise<void>;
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
    input: OwnerRuleScope & {
      readonly threadId: string;
      readonly requirementsRef: string;
      readonly insteadOf?: string;
    },
  ): Promise<boolean>;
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
  toldMoreSince(
    input: OwnerRuleScope & { readonly threadId: string; readonly runId: string },
  ): Promise<boolean>;
  listEndedRuns(
    input: OwnerRuleScope & { readonly kind: ProjectKind },
  ): Promise<readonly EndedProjectRun[]>;
  markReported(
    input: OwnerRuleScope & { readonly threadId: string; readonly runId: string },
  ): Promise<void>;
}
