import type {
  AgentId,
  OccurrenceId,
  OwnerId,
  ProductAuthorityFence,
  ProductDataClassification,
  RunId,
} from "@himawari-agent/domain";
import type { AuthorityFence } from "./persistence.js";
import type { RunExecutionLeaseClaim } from "./run-dispatch.js";

export type ModelBudgetAccountParent =
  | { readonly kind: "run"; readonly runId: RunId }
  | { readonly kind: "thread-title"; readonly runId: RunId }
  | { readonly kind: "occurrence"; readonly occurrenceId: OccurrenceId }
  | { readonly kind: "memory-projection"; readonly jobId: string }
  | { readonly kind: "memory-batch"; readonly batchId: string }
  | { readonly kind: "round-titles"; readonly threadId: string };

export type ModelBudgetActiveParent =
  | {
      readonly kind: "memory-projection";
      readonly jobId: string;
      readonly claimedBy: string;
      readonly attemptCount: number;
    }
  | {
      readonly kind: "memory-batch";
      readonly batchId: string;
      readonly claimedBy: string;
    }
  | {
      readonly kind: "round-titles";
      readonly threadId: string;
      readonly claimedBy: string;
    }
  | ModelBudgetRunLeaseParent<"run">
  | ModelBudgetRunLeaseParent<"thread-title">
  | {
      readonly kind: "occurrence";
      readonly occurrenceId: OccurrenceId;
      readonly expectedRevision: number;
      readonly workLeaseId: string;
      readonly workLeaseHolderId: string;
    };

export interface ModelBudgetRunLeaseParent<Kind extends "run" | "thread-title"> {
  readonly kind: Kind;
  readonly runId: RunId;
  readonly executionLease: RunExecutionLeaseClaim;
}

export interface ModelBudgetScope {
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly authority: ProductAuthorityFence;
  readonly authorityLease: AuthorityFence;
}

export interface ModelBudgetAllocationIdentity {
  readonly parent: ModelBudgetAccountParent;
  readonly operationKey: string;
}

export interface ModelBudgetReserveInput {
  readonly parent: ModelBudgetActiveParent;
  readonly operationKey: string;
  readonly modelRef: string;
  readonly dataClassification: ProductDataClassification;
  readonly estimatedCostMicros: number;
  readonly reservedAt: string;
}

export interface ModelBudgetMarkStartedInput {
  readonly parent: ModelBudgetActiveParent;
  readonly operationKey: string;
  readonly startedAt: string;
}

export interface ModelBudgetSettlementInput extends ModelBudgetAllocationIdentity {
  readonly actualCostMicros: number;
  readonly settledAt: string;
}

export interface ModelBudgetUnknownInput extends ModelBudgetAllocationIdentity {
  readonly observedAt: string;
  readonly reasonCode: "provider_unresolved" | "transport_unresolved" | "cancel_unresolved";
}

export interface ModelBudgetReleaseReservedInput extends ModelBudgetAllocationIdentity {
  readonly releasedAt: string;
}

export interface ModelBudgetFinalizeInput {
  readonly parent: Extract<ModelBudgetAccountParent, { readonly kind: "run" }>;
  readonly finalizedAt: string;
}

export type ModelBudgetAllocationStatus =
  | "reserved"
  | "started"
  | "unknown"
  | "settled"
  | "released";
export type ModelBudgetAccountStatus = "active" | "reconcile_required" | "over_budget";

export interface ModelBudgetAccount {
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly accountId: string;
  readonly parent: ModelBudgetAccountParent;
  readonly dataClassification: ProductDataClassification;
  readonly reservedCostMicros: number;
  readonly spentCostMicros: number;
  readonly status: ModelBudgetAccountStatus;
  readonly revision: number;
}

export interface ModelBudgetAllocation {
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly accountId: string;
  readonly operationKey: string;
  readonly modelRef: string;
  readonly dataClassification: ProductDataClassification;
  readonly estimatedCostMicros: number;
  readonly actualCostMicros: number | null;
  readonly status: ModelBudgetAllocationStatus;
  readonly reservedAt: string;
  readonly startedAt: string | null;
  readonly observedAt: string | null;
  readonly settledAt: string | null;
  readonly reasonCode: ModelBudgetUnknownInput["reasonCode"] | "owner_lost" | null;
}

export interface ModelBudgetSnapshot {
  readonly account: ModelBudgetAccount;
  readonly allocations: readonly ModelBudgetAllocation[];
  readonly nextOperationKey: string | null;
}

export interface ModelBudgetOperationResult {
  readonly account: ModelBudgetAccount;
  readonly allocation: ModelBudgetAllocation;
  readonly replayed: boolean;
}

export interface ModelBudgetReadInput {
  readonly parent: ModelBudgetAccountParent;
  readonly limit: number;
  readonly afterOperationKey?: string | null;
}

export interface ModelBudgetPort {
  read(input: ModelBudgetReadInput): Promise<ModelBudgetSnapshot | undefined>;
  reserve(input: ModelBudgetReserveInput): Promise<ModelBudgetOperationResult>;
  markStarted(input: ModelBudgetMarkStartedInput): Promise<ModelBudgetOperationResult>;
  settle(input: ModelBudgetSettlementInput): Promise<ModelBudgetOperationResult>;
  markUnknown(input: ModelBudgetUnknownInput): Promise<ModelBudgetOperationResult>;
  releaseReserved(input: ModelBudgetReleaseReservedInput): Promise<ModelBudgetOperationResult>;
  finalize(input: ModelBudgetFinalizeInput): Promise<ModelBudgetAccount>;
}
