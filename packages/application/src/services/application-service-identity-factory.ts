import {
  createAgent,
  createAgentAuthorityLease,
  createAuthorityHolderId,
  createAuthorityLeaseId,
  createOwner,
  createOwnerId,
  createRunExecutionLeaseId,
} from "@himawari-agent/domain";
import type { ApplicationServiceIdentityFactory } from "../ports/authority-identities.js";

function assertExecutionLeaseRevision(value: number): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new TypeError("expectedLeaseRevision must be a safe integer >= 0");
  }
}

export function createApplicationServiceIdentityFactory(): ApplicationServiceIdentityFactory {
  const factory: ApplicationServiceIdentityFactory = {
    createAuthorityLease(input) {
      const owner = createOwner(createOwnerId(input.ownerId));
      const agent = createAgent({ id: input.agentId, owner });
      return createAgentAuthorityLease({
        id: createAuthorityLeaseId(input.leaseId),
        agent,
        holderId: createAuthorityHolderId(input.holderId),
      });
    },
    createExecutionLeaseId(input) {
      assertExecutionLeaseRevision(input.expectedLeaseRevision);
      return createRunExecutionLeaseId(
        `execution:${input.instanceId}:${input.runId}:${input.expectedLeaseRevision}`,
      );
    },
  };
  return Object.freeze(factory);
}
