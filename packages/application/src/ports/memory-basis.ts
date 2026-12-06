import type { AgentId, MemoryId, OwnerId } from "@himawari-agent/domain";
import type { ProductMemoryRecord } from "./memory-projection.js";

export interface MemoryBasisChange {
  readonly id: string;
  readonly consolidationId: string;
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly memoryId: MemoryId;
  readonly relatedMemoryId: MemoryId | null;
  readonly action: "merge" | "supersede" | "archive" | "reflect" | "hold";
  readonly beforeRevision: number | null;
  readonly afterRevision: number;
  readonly beforeStatus: ProductMemoryRecord["status"] | null;
  readonly beforeSupersededBy: MemoryId | null;
  readonly beforeValidTo: string | null;
  readonly createdAt: string;
  readonly undoneAt: string | null;
}

export interface MemoryBasisChainNode {
  readonly memoryId: MemoryId;
  readonly change: MemoryBasisChange | null;
  readonly ledgerId: string | null;
  readonly basis: readonly MemoryBasisChainNode[];
  readonly repeated: boolean;
  readonly truncated: boolean;
}

export interface MemoryBasisStorePort {
  readBasis(changeId: string): Promise<readonly MemoryId[]>;
  readBasisChain(input: {
    readonly ownerId: OwnerId;
    readonly agentId: AgentId;
    readonly memoryId: MemoryId;
  }): Promise<MemoryBasisChainNode>;
  listHeldPairs(input: {
    readonly ownerId: OwnerId;
    readonly agentId: AgentId;
  }): Promise<readonly (readonly [MemoryId, MemoryId])[]>;
}
