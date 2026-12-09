import { createHash } from "node:crypto";
import type { MemoryBasisChainNode, MemoryBasisChange } from "@himawari-agent/application";
import type { AgentId, MemoryId, OwnerId } from "@himawari-agent/domain";
import type Database from "better-sqlite3";
import type { SqliteApplicationFailure } from "./sqlite-durable-operations.js";

export const MEMORY_BASIS_CHAIN_MAX_DEPTH = 8;
const MEMORY_BASIS_CHAIN_MAX_NODES = 200;

export function memoryBasisLedgerId(changeId: string): string {
  return `ledger:${createHash("sha256").update(changeId).digest("hex").slice(0, 40)}`;
}

export interface DerivedMemoryNode {
  readonly memoryId: MemoryId;
  readonly via: string;
  readonly depth: number;
}

export interface DerivedMemoryTree {
  readonly nodes: readonly DerivedMemoryNode[];
  readonly truncated: boolean;
}

export function derivedMemories(
  database: Database.Database,
  input: { readonly ownerId: string; readonly agentId: string; readonly memoryId: string },
  maxDepth: number,
): DerivedMemoryTree {
  const children = database.prepare(
    `SELECT DISTINCT change.memory_id AS memoryId
    FROM memory_consolidation_change_basis basis
    JOIN memory_consolidation_changes change ON change.id = basis.change_id
    WHERE basis.memory_id = ? AND change.owner_id = ? AND change.agent_id = ?
      AND change.action = 'reflect' AND change.undone_at IS NULL AND change.memory_id <> basis.memory_id
    ORDER BY change.memory_id`,
  );
  const seen = new Set<string>([input.memoryId]);
  const found: DerivedMemoryNode[] = [];
  let frontier: string[] = [input.memoryId];
  let truncated = false;
  for (let depth = 0; frontier.length > 0; depth += 1) {
    const next: string[] = [];
    for (const memoryId of frontier)
      for (const { memoryId: child } of children.all(memoryId, input.ownerId, input.agentId) as {
        memoryId: MemoryId;
      }[]) {
        if (seen.has(child)) continue;
        if (depth >= maxDepth || found.length >= MEMORY_BASIS_CHAIN_MAX_NODES) {
          truncated = true;
          continue;
        }
        seen.add(child);
        found.push(Object.freeze({ memoryId: child, via: memoryId, depth: depth + 1 }));
        next.push(child);
      }
    frontier = next;
  }
  return Object.freeze({ nodes: Object.freeze(found), truncated });
}

const changeSelect = `SELECT id, consolidation_id AS consolidationId, owner_id AS ownerId,
  agent_id AS agentId, memory_id AS memoryId, related_memory_id AS relatedMemoryId, action,
  before_revision AS beforeRevision, after_revision AS afterRevision,
  before_status AS beforeStatus, before_superseded_by AS beforeSupersededBy,
  before_valid_to AS beforeValidTo, created_at AS createdAt, undone_at AS undoneAt
  FROM memory_consolidation_changes`;

export class SqliteMemoryBasisOperations {
  private readonly database: Database.Database;
  private readonly fail: SqliteApplicationFailure;

  constructor(database: Database.Database, fail: SqliteApplicationFailure) {
    this.database = database;
    this.fail = fail;
  }

  execute(operation: string, payload: unknown): unknown {
    switch (operation) {
      case "memoryBasis.readBasis":
        return this.readBasis((payload as { changeId: string }).changeId);
      case "memoryBasis.readBasisChain":
        return this.readBasisChain(
          payload as { ownerId: OwnerId; agentId: AgentId; memoryId: MemoryId },
        );
      case "memoryBasis.listHeldPairs":
        return this.listHeldPairs(payload as { ownerId: OwnerId; agentId: AgentId });
      default:
        return this.fail("PORT_INVALID_OPERATION", `Unknown memory basis operation ${operation}`);
    }
  }

  private listHeldPairs(input: {
    ownerId: OwnerId;
    agentId: AgentId;
  }): readonly (readonly [MemoryId, MemoryId])[] {
    return Object.freeze(
      (
        this.database
          .prepare(
            `SELECT memory_id AS memoryId, related_memory_id AS relatedMemoryId
            FROM memory_consolidation_changes
            WHERE owner_id = ? AND agent_id = ? AND action = 'hold' AND related_memory_id IS NOT NULL
              AND undone_at IS NULL
            ORDER BY created_at DESC, id DESC`,
          )
          .all(input.ownerId, input.agentId) as {
          memoryId: MemoryId;
          relatedMemoryId: MemoryId;
        }[]
      ).map(({ memoryId, relatedMemoryId }) => Object.freeze([memoryId, relatedMemoryId] as const)),
    );
  }

  private readBasis(changeId: string): readonly MemoryId[] {
    return Object.freeze(
      (
        this.database
          .prepare(
            "SELECT memory_id AS memoryId FROM memory_consolidation_change_basis WHERE change_id = ? ORDER BY position",
          )
          .all(changeId) as { memoryId: MemoryId }[]
      ).map(({ memoryId }) => memoryId),
    );
  }

  private readBasisChain(input: {
    ownerId: OwnerId;
    agentId: AgentId;
    memoryId: MemoryId;
  }): MemoryBasisChainNode {
    const seen = new Set<string>();
    let nodes = 0;
    const walk = (memoryId: MemoryId, depth: number): MemoryBasisChainNode => {
      const changes = this.database
        .prepare(
          `${changeSelect} WHERE owner_id = ? AND agent_id = ? AND memory_id = ?
          AND undone_at IS NULL ORDER BY created_at DESC, id DESC`,
        )
        .all(input.ownerId, input.agentId, memoryId) as MemoryBasisChange[];
      const change = changes[0];
      if (!change)
        return Object.freeze({
          memoryId,
          change: null,
          ledgerId: null,
          basis: Object.freeze([]),
          repeated: false,
          truncated: false,
        });
      const parents = [
        ...new Set(changes.flatMap(({ id }) => this.readBasis(id)).filter((id) => id !== memoryId)),
      ];
      if (seen.has(memoryId))
        return Object.freeze({
          memoryId,
          change: Object.freeze(change),
          ledgerId: memoryBasisLedgerId(change.id),
          basis: Object.freeze([]),
          repeated: true,
          truncated: false,
        });
      seen.add(memoryId);
      nodes += 1;
      const truncated =
        (depth >= MEMORY_BASIS_CHAIN_MAX_DEPTH ||
          nodes + parents.length > MEMORY_BASIS_CHAIN_MAX_NODES) &&
        parents.length > 0;
      return Object.freeze({
        memoryId,
        change: Object.freeze(change),
        ledgerId: memoryBasisLedgerId(change.id),
        basis: Object.freeze(truncated ? [] : parents.map((id) => walk(id, depth + 1))),
        repeated: false,
        truncated,
      });
    };
    return walk(input.memoryId, 0);
  }
}
