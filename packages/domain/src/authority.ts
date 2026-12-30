import type { Agent } from "./entities.ts";
import type { AgentId, AuthorityHolderId, AuthorityLeaseId, OwnerId } from "./identifiers.ts";

export interface AgentAuthorityLease {
  readonly id: AuthorityLeaseId;
  readonly agentId: AgentId;
  readonly ownerId: OwnerId;
  readonly holderId: AuthorityHolderId;
}

export function createAgentAuthorityLease(input: {
  readonly id: AuthorityLeaseId;
  readonly agent: Agent;
  readonly holderId: AuthorityHolderId;
}): AgentAuthorityLease {
  return Object.freeze({
    id: input.id,
    agentId: input.agent.id,
    ownerId: input.agent.ownerId,
    holderId: input.holderId,
  });
}
