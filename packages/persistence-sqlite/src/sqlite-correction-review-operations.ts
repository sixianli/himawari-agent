import { randomUUID } from "node:crypto";
import type {
  CorrectionAgreementCounts,
  DecisionLedgerWrite,
  MemoryReviewItem,
  MemoryReviewStorePort,
} from "@himawari-agent/application";
import type { AgentId, OwnerId } from "@himawari-agent/domain";
import type Database from "better-sqlite3";
import { insertLedgerRow } from "./sqlite-decision-ledger-operations.ts";
import type { SqliteApplicationFailure } from "./sqlite-durable-operations.js";
import { derivedMemories, MEMORY_BASIS_CHAIN_MAX_DEPTH } from "./sqlite-memory-basis-operations.ts";

type MemoryInput<TName extends keyof MemoryReviewStorePort> = Parameters<
  MemoryReviewStorePort[TName]
>[0];

const MEMORY_ID = /^[\x21-\x7e]{1,128}$/u;
const MAX_LIMIT = 200;
const RESOLUTIONS = new Set(["owner_edited", "owner_dismissed"]);
export const COUNTED_MEMORY_REASON = "system_flagged";

function validTime(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
}

function ledgerId(prefix: string): string {
  return `${prefix}:${randomUUID()}`;
}

export class SqliteCorrectionReviewOperations {
  private readonly database: Database.Database;
  private readonly fail: SqliteApplicationFailure;
  private readonly assertDiskHeadroom: () => void;

  constructor(
    database: Database.Database,
    fail: SqliteApplicationFailure,
    assertDiskHeadroom: () => void,
  ) {
    this.database = database;
    this.fail = fail;
    this.assertDiskHeadroom = assertDiskHeadroom;
  }

  execute(operation: string, payload: unknown): unknown {
    switch (operation) {
      case "memoryReview.expand":
        return this.expand(payload as MemoryInput<"expand">);
      case "memoryReview.listOpen":
        return this.listOpenMemories(payload as MemoryInput<"listOpen">);
      case "memoryReview.resolve":
        return this.resolveMemory(payload as MemoryInput<"resolve">);
      case "memoryReview.reportMissed":
        return this.reportMissed(payload as MemoryInput<"reportMissed">);
      case "memoryReview.agreement":
        return this.agreement(payload as MemoryInput<"agreement">);
      default:
        return this.fail(
          "PORT_INVALID_OPERATION",
          `Unknown correction review operation ${operation}`,
        );
    }
  }

  private invalid(message: string): never {
    return this.fail("PORT_INVALID_OPERATION", message);
  }

  private limit(value: unknown): number {
    if (!Number.isSafeInteger(value) || (value as number) < 1 || (value as number) > MAX_LIMIT)
      this.invalid("Correction review limit is invalid");
    return value as number;
  }

  private memoryId(value: unknown): string {
    if (typeof value !== "string" || !MEMORY_ID.test(value)) this.invalid("Memory id is invalid");
    return value;
  }

  private time(value: unknown): string {
    if (!validTime(value)) this.invalid("Correction review time is invalid");
    return value;
  }

  private ledger(
    input: { ownerId: OwnerId; agentId: AgentId },
    write: Omit<
      DecisionLedgerWrite,
      "ownerId" | "agentId" | "reasonRef" | "contentRef" | "costMicros" | "durationMs"
    >,
  ): void {
    insertLedgerRow(this.database, {
      ...write,
      ownerId: input.ownerId,
      agentId: input.agentId,
      reasonRef: null,
      contentRef: null,
      costMicros: 0,
      durationMs: 0,
    });
  }

  private expand(input: MemoryInput<"expand">): number {
    this.assertDiskHeadroom();
    const now = this.time(input.now);
    const limit = this.limit(input.limit);
    return this.database.transaction((): number => {
      const roots = this.database
        .prepare(
          `SELECT memory_id AS memoryId, upstream_memory_id AS upstreamMemoryId, reason, depth,
             flagged_at AS flaggedAt
           FROM memory_review_items
           WHERE owner_id = ? AND agent_id = ? AND expanded = 0
           ORDER BY flagged_at, memory_id, upstream_memory_id LIMIT ?`,
        )
        .all(input.ownerId, input.agentId, limit) as {
        memoryId: string;
        upstreamMemoryId: string;
        reason: string;
        depth: number;
        flaggedAt: string;
      }[];
      const upsert = this.database.prepare(
        `INSERT INTO memory_review_items (
           owner_id, agent_id, memory_id, upstream_memory_id, via_memory_id, reason, depth,
           expanded, status, flagged_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, 'open', ?)
         ON CONFLICT (owner_id, agent_id, memory_id, upstream_memory_id) DO UPDATE SET
           via_memory_id = excluded.via_memory_id, reason = excluded.reason,
           depth = excluded.depth, expanded = 1, truncated = 0, status = 'open',
           resolution = NULL, resolved_at = NULL, flagged_at = excluded.flagged_at
         WHERE memory_review_items.flagged_at < excluded.flagged_at
           OR (memory_review_items.status = 'open' AND excluded.depth < memory_review_items.depth)`,
      );
      const finish = this.database.prepare(
        `UPDATE memory_review_items SET expanded = 1, truncated = ?
         WHERE owner_id = ? AND agent_id = ? AND memory_id = ? AND upstream_memory_id = ?`,
      );
      for (const root of roots) {
        const remaining = Math.max(0, MEMORY_BASIS_CHAIN_MAX_DEPTH - root.depth);
        const tree = derivedMemories(
          this.database,
          { ownerId: input.ownerId, agentId: input.agentId, memoryId: root.memoryId },
          remaining,
        );
        const flagged: string[] = [root.memoryId];
        for (const node of tree.nodes) {
          if (node.memoryId === root.upstreamMemoryId) continue;
          upsert.run(
            input.ownerId,
            input.agentId,
            node.memoryId,
            root.upstreamMemoryId,
            node.via,
            root.reason,
            root.depth + node.depth,
            root.flaggedAt,
          );
          flagged.push(node.memoryId);
        }
        finish.run(
          tree.truncated ? 1 : 0,
          input.ownerId,
          input.agentId,
          root.memoryId,
          root.upstreamMemoryId,
        );
        this.ledger(input, {
          id: ledgerId("memory-review"),
          kind: "memory_review",
          decidedAt: now,
          outcome: "flagged",
          reasonCode: tree.truncated ? `${root.reason}_truncated`.slice(0, 64) : root.reason,
          subjectRef: root.upstreamMemoryId,
          inputs: {
            memoryIds: [root.upstreamMemoryId],
            ruleIds: [],
            batchId: null,
            resultMemoryIds: flagged,
          },
        });
      }
      return roots.length;
    })();
  }

  private listOpenMemories(input: MemoryInput<"listOpen">): readonly MemoryReviewItem[] {
    const rows = this.database
      .prepare(
        `SELECT memory_id AS memoryId, upstream_memory_id AS upstreamMemoryId,
           via_memory_id AS viaMemoryId, reason, depth, truncated, flagged_at AS flaggedAt
         FROM memory_review_items
         WHERE owner_id = ? AND agent_id = ? AND status = 'open'
         ORDER BY flagged_at DESC, memory_id, upstream_memory_id LIMIT ?`,
      )
      .all(input.ownerId, input.agentId, this.limit(input.limit)) as (Omit<
      MemoryReviewItem,
      "truncated"
    > & { truncated: number })[];
    return Object.freeze(
      rows.map((row) => Object.freeze({ ...row, truncated: row.truncated === 1 })),
    );
  }

  private resolveMemory(input: MemoryInput<"resolve">): number {
    this.assertDiskHeadroom();
    const memoryId = this.memoryId(input.memoryId);
    const now = this.time(input.now);
    if (!RESOLUTIONS.has(input.resolution)) this.invalid("Memory review resolution is invalid");
    return this.database.transaction((): number => {
      const rows = this.database
        .prepare(
          `UPDATE memory_review_items SET status = 'resolved', resolution = ?, resolved_at = ?
           WHERE owner_id = ? AND agent_id = ? AND memory_id = ? AND status = 'open'
           RETURNING upstream_memory_id AS upstreamMemoryId, reason`,
        )
        .all(input.resolution, now, input.ownerId, input.agentId, memoryId) as {
        upstreamMemoryId: string;
        reason: string;
      }[];
      if (rows.length === 0) return 0;
      const counted = rows.some(({ reason }) => reason !== "owner_reported");
      this.ledger(input, {
        id: ledgerId("memory-review"),
        kind: "memory_review",
        decidedAt: now,
        outcome: input.resolution,
        reasonCode: counted ? COUNTED_MEMORY_REASON : "owner_reported",
        subjectRef: memoryId,
        inputs: {
          memoryIds: [...new Set(rows.map(({ upstreamMemoryId }) => upstreamMemoryId))].sort(),
          ruleIds: [],
          batchId: null,
          resultMemoryIds: [memoryId],
        },
      });
      return rows.length;
    })();
  }

  private reportMissed(input: MemoryInput<"reportMissed">): boolean {
    this.assertDiskHeadroom();
    const memoryId = this.memoryId(input.memoryId);
    const upstreamMemoryId = this.memoryId(input.upstreamMemoryId);
    const now = this.time(input.now);
    if (memoryId === upstreamMemoryId) this.invalid("A memory cannot be its own upstream");
    return this.database.transaction((): boolean => {
      const known = this.database
        .prepare(
          `SELECT COUNT(*) AS count FROM memory_records
           WHERE owner_id = ? AND agent_id = ? AND id IN (?, ?)`,
        )
        .get(input.ownerId, input.agentId, memoryId, upstreamMemoryId) as { count: number };
      if (known.count !== 2) return this.fail("PORT_NOT_FOUND", "Memory not found");
      const existing = this.database
        .prepare(
          `SELECT reason FROM memory_review_items
           WHERE owner_id = ? AND agent_id = ? AND memory_id = ? AND upstream_memory_id = ?`,
        )
        .get(input.ownerId, input.agentId, memoryId, upstreamMemoryId) as
        | { reason: string }
        | undefined;
      if (existing) return false;
      this.database
        .prepare(
          `INSERT INTO memory_review_items (
             owner_id, agent_id, memory_id, upstream_memory_id, via_memory_id, reason, depth,
             expanded, status, flagged_at
           ) VALUES (?, ?, ?, ?, NULL, 'owner_reported', 1, 1, 'open', ?)`,
        )
        .run(input.ownerId, input.agentId, memoryId, upstreamMemoryId, now);
      this.ledger(input, {
        id: ledgerId("memory-review"),
        kind: "memory_review",
        decidedAt: now,
        outcome: "owner_reported_missed",
        reasonCode: "owner_reported",
        subjectRef: memoryId,
        inputs: {
          memoryIds: [upstreamMemoryId],
          ruleIds: [],
          batchId: null,
          resultMemoryIds: [memoryId],
        },
      });
      return true;
    })();
  }

  private agreement(input: MemoryInput<"agreement">): CorrectionAgreementCounts {
    const counts = this.database
      .prepare(
        `SELECT
           COUNT(*) FILTER (WHERE reason_code = ?
             AND outcome IN ('owner_edited', 'owner_dismissed')) AS handled,
           COUNT(*) FILTER (WHERE reason_code = ? AND outcome = 'owner_edited') AS agreed,
           COUNT(*) FILTER (WHERE outcome = 'owner_reported_missed') AS missed
         FROM decision_ledger
         WHERE owner_id = ? AND agent_id = ? AND kind = 'memory_review'`,
      )
      .get(COUNTED_MEMORY_REASON, COUNTED_MEMORY_REASON, input.ownerId, input.agentId) as {
      handled: number;
      agreed: number;
      missed: number;
    };
    const open = this.database
      .prepare(
        `SELECT COUNT(DISTINCT memory_id) AS openMemories FROM memory_review_items
         WHERE owner_id = ? AND agent_id = ? AND status = 'open'`,
      )
      .get(input.ownerId, input.agentId) as { openMemories: number };
    return Object.freeze({ ...counts, ...open });
  }
}
