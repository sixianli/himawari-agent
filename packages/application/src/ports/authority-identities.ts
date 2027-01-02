import type {
  AgentId,
  DeploymentAuthorityState,
  DeploymentId,
  OwnerId,
  RunExecutionLeaseId,
  RunId,
  ServiceStart,
} from "@himawari-agent/domain";

export interface ApplicationServiceIdentityFactory {
  createExecutionLeaseId(input: {
    readonly instanceId: string;
    readonly runId: RunId;
    readonly expectedLeaseRevision: number;
  }): RunExecutionLeaseId;
}

export type {
  AgentId,
  DeploymentAuthorityState,
  DeploymentId,
  OwnerId,
  ServiceStart,
  RunExecutionLeaseId,
  RunId,
};
