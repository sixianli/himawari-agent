import type { ProductMemoryRecord } from "@himawari-agent/application";
import {
  MEMORY_DERIVATION_MAX_BASIS,
  type MemoryDerivationQuery,
  type MemoryDerivationTree,
  type MemoryDerivationWrite,
} from "@himawari-agent/application/memory-derivation";
import type { MemoryId } from "@himawari-agent/domain";
import type Database from "better-sqlite3";
import type { SqliteApplicationFailure } from "./sqlite-durable-operations.js";

export function recordDerivations(
  database: Database.Database,
  saved: Pick<ProductMemoryRecord, "id" | "ownerId" | "agentId" | "revision">,
  write: MemoryDerivationWrite,
  at: string,
  fail: SqliteApplicationFailure,
): void {
  const basisIds = write.basis.map(({ memoryId }) => memoryId);
  if (
    write.batchId.length === 0 ||
    write.basis.length === 0 ||
    write.basis.length > MEMORY_DERIVATION_MAX_BASIS ||
    new Set(basisIds).size !== basisIds.length ||
    basisIds.includes(saved.id)
  )
    fail("PORT_INVALID_OPERATION", "Memory derivation basis is invalid");
  const placeholders = basisIds.map(() => "?").join(", ");
  const found = database
    .prepare(
      `SELECT id, revision FROM memory_records
       WHERE owner_id = ? AND agent_id = ? AND id IN (${placeholders})`,
    )
    .all(saved.ownerId, saved.agentId, ...basisIds) as { id: string; revision: number }[];
  const revisions = new Map(found.map(({ id, revision }) => [id, revision]));
  if (revisions.size !== basisIds.length)
    fail("PORT_INVALID_OPERATION", "Memory derivation basis is not in the memory scope");
  for (const { memoryId, revision } of write.basis)
    if (!Number.isInteger(revision) || revision < 1 || revision > (revisions.get(memoryId) ?? 0))
      fail("PORT_INVALID_OPERATION", "Memory derivation basis revision is invalid");
  const cycle = database
    .prepare(
      `WITH RECURSIVE down(id) AS (
         SELECT downstream_memory_id FROM memory_derivations
         WHERE upstream_memory_id = ? AND valid_to IS NULL
         UNION
         SELECT edge.downstream_memory_id FROM memory_derivations edge
         JOIN down ON edge.upstream_memory_id = down.id WHERE edge.valid_to IS NULL
       )
       SELECT 1 FROM down WHERE id IN (${placeholders}) LIMIT 1`,
    )
    .get(saved.id, ...basisIds);
  if (cycle) fail("PORT_INVALID_OPERATION", "Memory derivation would make a cycle");
  closeDerivations(database, saved, at);
  const insert = database.prepare(
    `INSERT OR IGNORE INTO memory_derivations (
       owner_id, agent_id, downstream_memory_id, downstream_revision, upstream_memory_id,
       upstream_revision, batch_id, valid_from, valid_to
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
  );
  for (const { memoryId, revision } of write.basis)
    insert.run(
      saved.ownerId,
      saved.agentId,
      saved.id,
      saved.revision,
      memoryId,
      revision,
      write.batchId,
      at,
    );
}

export function closeDerivations(
  database: Database.Database,
  saved: Pick<ProductMemoryRecord, "id" | "revision">,
  at: string,
): void {
  database
    .prepare(
      `UPDATE memory_derivations
       SET valid_to = CASE WHEN valid_from > ? THEN valid_from ELSE ? END
       WHERE downstream_memory_id = ? AND valid_to IS NULL AND downstream_revision <> ?`,
    )
    .run(at, at, saved.id, saved.revision);
}

export function mergeIntoKept(
  database: Database.Database,
  dropped: Pick<ProductMemoryRecord, "id" | "ownerId" | "agentId" | "revision" | "status">,
  keptId: MemoryId,
  at: string,
  fail: SqliteApplicationFailure,
): void {
  const kept = database
    .prepare(
      `SELECT revision FROM memory_records
       WHERE id = ? AND id <> ? AND owner_id = ? AND agent_id = ? AND status = 'active'`,
    )
    .get(keptId, dropped.id, dropped.ownerId, dropped.agentId) as { revision: number } | undefined;
  if (!kept || dropped.status !== "trashed")
    fail("PORT_INVALID_OPERATION", "Memory duplicate has no kept memory");
  const edges = database
    .prepare(
      `WITH RECURSIVE basis(id) AS (
         SELECT ?
         UNION
         SELECT edge.upstream_memory_id FROM memory_derivations edge
         JOIN basis ON edge.downstream_memory_id = basis.id WHERE edge.valid_to IS NULL
       )
       SELECT id, downstream_memory_id AS downstreamId, downstream_revision AS downstreamRevision,
         batch_id AS batchId
       FROM memory_derivations
       WHERE upstream_memory_id = ? AND valid_to IS NULL
         AND downstream_memory_id NOT IN (SELECT id FROM basis)`,
    )
    .all(keptId, dropped.id) as {
    id: number;
    downstreamId: string;
    downstreamRevision: number;
    batchId: string;
  }[];
  const close = database.prepare(
    "UPDATE memory_derivations SET valid_to = max(valid_from, ?) WHERE id = ?",
  );
  const move = database.prepare(
    `INSERT INTO memory_derivations (
       owner_id, agent_id, downstream_memory_id, downstream_revision, upstream_memory_id,
       upstream_revision, batch_id, valid_from, valid_to
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)
     ON CONFLICT (downstream_memory_id, upstream_memory_id, downstream_revision)
       DO UPDATE SET valid_to = NULL`,
  );
  for (const { id, downstreamId, downstreamRevision, batchId } of edges) {
    close.run(at, id);
    move.run(
      dropped.ownerId,
      dropped.agentId,
      downstreamId,
      downstreamRevision,
      keptId,
      kept.revision,
      batchId,
      at,
    );
  }
  database
    .prepare(
      `UPDATE memory_cascade_requests SET outcome = 'skipped', done_at = ?
       WHERE memory_id = ? AND after_revision = ? AND done_at IS NULL`,
    )
    .run(at, dropped.id, dropped.revision);
}

export function walkDerivations(
  database: Database.Database,
  query: MemoryDerivationQuery,
  direction: "downstream" | "upstream",
): MemoryDerivationTree {
  const [from, to] =
    direction === "downstream"
      ? ["upstream_memory_id", "downstream_memory_id"]
      : ["downstream_memory_id", "upstream_memory_id"];
  const rows = database
    .prepare(
      `WITH RECURSIVE walk(id, via, depth) AS (
         SELECT edge.${to}, edge.${from}, 1 FROM memory_derivations edge
         WHERE edge.${from} = @root AND edge.valid_to IS NULL
           AND edge.owner_id = @ownerId AND edge.agent_id = @agentId
         UNION
         SELECT edge.${to}, walk.id, walk.depth + 1 FROM memory_derivations edge
         JOIN walk ON edge.${from} = walk.id
         WHERE edge.valid_to IS NULL AND walk.depth <= @maxDepth
           AND edge.owner_id = @ownerId AND edge.agent_id = @agentId
       )
       SELECT id, via, MAX(depth) AS depth FROM walk
       WHERE id <> @root AND depth <= @maxDepth
       GROUP BY id ORDER BY depth, id LIMIT @limit`,
    )
    .all({
      root: query.memoryId,
      ownerId: query.ownerId,
      agentId: query.agentId,
      maxDepth: query.maxDepth,
      limit: query.maxNodes + 1,
    }) as { id: MemoryId; via: MemoryId; depth: number }[];
  const deeper = database
    .prepare(
      `WITH RECURSIVE walk(id, depth) AS (
         SELECT edge.${to}, 1 FROM memory_derivations edge
         WHERE edge.${from} = @root AND edge.valid_to IS NULL
           AND edge.owner_id = @ownerId AND edge.agent_id = @agentId
         UNION
         SELECT edge.${to}, walk.depth + 1 FROM memory_derivations edge
         JOIN walk ON edge.${from} = walk.id
         WHERE edge.valid_to IS NULL AND walk.depth <= @maxDepth
           AND edge.owner_id = @ownerId AND edge.agent_id = @agentId
       )
       SELECT 1 FROM walk WHERE depth > @maxDepth AND id <> @root LIMIT 1`,
    )
    .get({
      root: query.memoryId,
      ownerId: query.ownerId,
      agentId: query.agentId,
      maxDepth: query.maxDepth,
    });
  const kept = rows.slice(0, query.maxNodes);
  return Object.freeze({
    nodes: Object.freeze(
      kept.map(({ id, via, depth }) => Object.freeze({ memoryId: id, via, depth })),
    ),
    truncated: rows.length > query.maxNodes || deeper !== undefined,
  });
}
