import type { AgentId, OwnerId, ProductAuthorityFence, RunId } from "@himawari-agent/domain";
import type { PermissionAllowDecision } from "./authorization.js";
import type { CapabilityResourceCeiling, CapabilitySecretReference } from "./capabilities.js";
import type { DataClassification, PayloadRef } from "./common.js";
import type { AuthorityFence } from "./persistence.js";

export interface CapabilityInvocationAuthority {
  readonly product: ProductAuthorityFence;
  readonly lease: AuthorityFence;
  readonly agentServiceInstanceId: string;
  readonly agentServiceBootId: string;
  readonly workerInstanceId: string;
  readonly workerBootId: string;
}

export interface ConsumeCapabilityInvocationInput {
  readonly receiptRef: string;
  readonly handleRef: string;
  readonly invocationId: string;
  readonly requestScope: {
    readonly deploymentId: string;
    readonly authorityEpoch: number;
    readonly fencingToken: number;
    readonly ownerId: string;
    readonly agentId: string;
    readonly runId: string;
    readonly workerRunId: string;
  };
  readonly capabilityRef: string;
  readonly capabilityVersion: string;
  readonly authorizationRef: string | null;
  readonly idempotencyKey: string;
  readonly operation: string;
  readonly inputRef: PayloadRef;
  readonly delegatedContextRefs: readonly PayloadRef[];
  readonly secretRefs: readonly CapabilitySecretReference[];
  readonly dataClassification: DataClassification;
  readonly resourceCeiling: CapabilityResourceCeiling;
  readonly requestedAt: string;
  readonly deadlineAt: string;
  readonly authority: CapabilityInvocationAuthority;
  readonly consumedAt: string;
}

export interface ReadCapabilityInvocationInput {
  readonly handleRef: string;
  readonly invocationId: string;
  readonly authority: CapabilityInvocationAuthority;
  readonly now: string;
}

export interface FrozenCapabilityInvocationReceipt {
  readonly receiptVersion: "capability-invocation.v1";
  readonly receiptRef: string;
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly runId: RunId;
  readonly handleRef: string;
  readonly handleRevision: number;
  readonly invocationId: string;
  readonly workerRunId: string;
  readonly idempotencyKey: string;
  readonly capabilityRef: string;
  readonly capabilityVersion: string;
  readonly authorization: PermissionAllowDecision["basis"];
  readonly authorizationRef: string;
  readonly operation: string;
  readonly inputRef: PayloadRef;
  readonly delegatedContextRefs: readonly PayloadRef[];
  readonly secretRefs: readonly CapabilitySecretReference[];
  readonly dataClassification: DataClassification;
  readonly resourceCeiling: CapabilityResourceCeiling;
  readonly requestedAt: string;
  readonly deadlineAt: string;
  readonly effectiveExpiresAt: string;
  readonly authority: CapabilityInvocationAuthority;
  readonly semanticFingerprint: string;
  readonly consumedAt: string;
}

export interface CapabilityInvocationConsumeResult {
  readonly replayed: boolean;
  readonly receipt: FrozenCapabilityInvocationReceipt;
}

export interface CapabilityInvocationReceiptPort {
  consume(input: ConsumeCapabilityInvocationInput): Promise<CapabilityInvocationConsumeResult>;
  read(
    input: ReadCapabilityInvocationInput,
  ): Promise<FrozenCapabilityInvocationReceipt | undefined>;
}
