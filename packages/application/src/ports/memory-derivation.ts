import type { AgentId, MemoryId, OwnerId } from "@himawari-agent/domain";

export const MEMORY_DERIVATION_MAX_BASIS = 50;

export interface MemoryDerivationBasis {
  readonly memoryId: MemoryId;
  readonly revision: number;
}

export interface MemoryDerivationWrite {
  readonly batchId: string;
  readonly basis: readonly MemoryDerivationBasis[];
}

export interface MemoryDerivationNode {
  readonly memoryId: MemoryId;
  readonly via: MemoryId;
  readonly depth: number;
}

export interface MemoryDerivationTree {
  readonly nodes: readonly MemoryDerivationNode[];
  readonly truncated: boolean;
}

export interface MemoryDerivationQuery {
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly memoryId: MemoryId;
  readonly maxDepth: number;
  readonly maxNodes: number;
}
