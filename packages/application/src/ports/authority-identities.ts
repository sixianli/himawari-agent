import type {
  AgentAuthorityLease,
  AgentId,
  AuthorityHolderId,
  AuthorityLeaseId,
  DeploymentAuthorityState,
  DeploymentId,
  OwnerId,
  ProductAuthorityFence,
  RunExecutionLeaseId,
  RunId,
} from "@himawari-agent/domain";

export interface ApplicationServiceIdentityFactory {
  createAuthorityLease(input: {
    readonly ownerId: OwnerId;
    readonly agentId: AgentId;
    readonly leaseId: string;
    readonly holderId: string;
  }): AgentAuthorityLease;
  createExecutionLeaseId(input: {
    readonly instanceId: string;
    readonly runId: RunId;
    readonly expectedLeaseRevision: number;
  }): RunExecutionLeaseId;
}

export type {
  AgentAuthorityLease,
  AgentId,
  AuthorityHolderId,
  AuthorityLeaseId,
  DeploymentAuthorityState,
  DeploymentId,
  OwnerId,
  ProductAuthorityFence,
  RunExecutionLeaseId,
  RunId,
};
