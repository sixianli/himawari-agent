import type { AgentId, MemoryId, OwnerId } from "@himawari-agent/domain";
import type { MemoryCategory } from "./memory-projection.js";

export const EXTERNAL_MEMORY_PROPOSAL_STATUSES = [
  "pending",
  "committed",
  "rejected",
  "superseded",
] as const;

export type ExternalMemoryProposalStatus = (typeof EXTERNAL_MEMORY_PROPOSAL_STATUSES)[number];

export interface ExternalMemoryProposalScope {
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
}

export interface ExternalMemoryProposalRecord extends ExternalMemoryProposalScope {
  readonly id: string;
  readonly subjectRef: string;
  readonly client: string;
  readonly sourceKey: string | null;
  readonly textSha256: string;
  readonly normalization: string;
  readonly contentRef: string | null;
  readonly category: Exclude<MemoryCategory, "rule">;
  readonly dataClassification: "private";
  readonly status: ExternalMemoryProposalStatus;
  readonly receivedAt: string;
  readonly decidedAt: string | null;
  readonly batchId: string | null;
  readonly memoryId: MemoryId | null;
  readonly supersededBy: string | null;
}

export type ExternalMemoryProposalSubmission = Pick<
  ExternalMemoryProposalRecord,
  | "ownerId"
  | "agentId"
  | "id"
  | "subjectRef"
  | "client"
  | "sourceKey"
  | "textSha256"
  | "normalization"
  | "contentRef"
  | "category"
  | "dataClassification"
  | "receivedAt"
>;

export interface ExternalMemoryProposalSubmitResult {
  readonly proposal: ExternalMemoryProposalRecord;
  readonly created: boolean;
  readonly superseded: readonly string[];
}

export interface ExternalMemoryProposalItem extends ExternalMemoryProposalRecord {
  readonly position: number;
}

export interface ExternalMemoryProposalWaiting {
  readonly subjectRef: string;
  readonly client: string;
  readonly total: number;
  readonly through: number;
  readonly receivedAt: string;
}

export interface ExternalMemoryProposalBatch {
  readonly batchId: string;
  readonly subjectRef: string;
  readonly client: string;
  readonly decidedAt: string;
  readonly committed: number;
  readonly rejected: number;
}

export interface ExternalMemoryProposalSavedCursor {
  readonly decidedAt: string;
  readonly batchId: string;
  readonly position: number;
}

export interface ExternalMemoryProposalSaved extends ExternalMemoryProposalSavedCursor {
  readonly memoryId: MemoryId;
  readonly contentRef: string;
  readonly batchSize: number;
}

export type ExternalMemoryProposalUndoTarget = "pending" | "rejected";

export interface ExternalMemoryProposalStorePort {
  submit(input: ExternalMemoryProposalSubmission): Promise<ExternalMemoryProposalSubmitResult>;
  read(
    input: ExternalMemoryProposalScope & { readonly id: string },
  ): Promise<ExternalMemoryProposalRecord | undefined>;
  readMany(
    input: ExternalMemoryProposalScope & { readonly ids: readonly string[] },
  ): Promise<readonly ExternalMemoryProposalRecord[]>;
  listWaiting(
    scope: ExternalMemoryProposalScope,
  ): Promise<readonly ExternalMemoryProposalWaiting[]>;
  listPending(
    input: ExternalMemoryProposalScope & {
      readonly limit: number;
      readonly subjectRef?: string;
      readonly after?: number;
      readonly through?: number;
    },
  ): Promise<{ readonly items: readonly ExternalMemoryProposalItem[]; readonly total: number }>;
  decide(
    input: ExternalMemoryProposalScope & {
      readonly id: string;
      readonly status: "committed" | "rejected";
      readonly decidedAt: string;
      readonly batchId: string | null;
      readonly memoryId: MemoryId | null;
    },
  ): Promise<boolean>;
  listBatch(
    input: ExternalMemoryProposalScope & { readonly batchId: string },
  ): Promise<readonly ExternalMemoryProposalItem[]>;
  listBatches(
    input: ExternalMemoryProposalScope & {
      readonly limit: number;
      readonly exceptPrefix?: string;
    },
  ): Promise<readonly ExternalMemoryProposalBatch[]>;
  countSaved(
    scope: ExternalMemoryProposalScope,
  ): Promise<readonly { readonly subjectRef: string; readonly saved: number }[]>;
  listSaved(
    input: ExternalMemoryProposalScope & {
      readonly subjectRef: string;
      readonly after: ExternalMemoryProposalSavedCursor | null;
      readonly limit: number;
    },
  ): Promise<readonly ExternalMemoryProposalSaved[]>;
  undoBatch(
    input: ExternalMemoryProposalScope & {
      readonly batchId: string;
      readonly target: ExternalMemoryProposalUndoTarget;
      readonly undoneAt: string;
      readonly undo: readonly string[];
      readonly trashed: readonly string[];
      readonly complete: boolean;
    },
  ): Promise<readonly string[]>;
  dropDiscardedText(
    input: ExternalMemoryProposalScope & { readonly decidedBefore: string },
  ): Promise<number>;
}
