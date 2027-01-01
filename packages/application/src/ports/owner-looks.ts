import type { AgentId, OwnerId } from "@himawari-agent/domain";

export interface OwnerLookScope {
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
}

export interface OwnerLook {
  readonly lookId: string | null;
  readonly ownerHasSpoken: boolean;
}

export interface OwnerLookStorePort {
  read(input: OwnerLookScope): Promise<OwnerLook>;
  choose(
    input: OwnerLookScope & { readonly lookId: string; readonly now: string },
  ): Promise<OwnerLook>;
}
