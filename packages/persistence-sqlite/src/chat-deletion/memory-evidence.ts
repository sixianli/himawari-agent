import { createHash } from "node:crypto";
import type {
  ChatDeletionEvidence,
  MemoryVersionEvidence,
  RoundScope,
} from "@himawari-agent/application";
import type Database from "better-sqlite3";

export const NOT_IN_CHAT_TRASH = `NOT EXISTS (
  SELECT 1 FROM chat_deletion_memories forgotten
  JOIN chat_deletions deletion ON deletion.id = forgotten.deletion_id AND deletion.state = 'trashed'
  WHERE forgotten.memory_id = memory_records.id AND forgotten.before_status <> 'trashed')`;

interface MemoryRow {
  readonly memoryId: string;
  readonly status: string;
  readonly category: string;
  readonly contentRef: string;
  readonly hasReminder: 0 | 1;
}

export const memoryContentRefOfToolCall = (runId: string, toolCallId: string): string =>
  `memory-content:chat:${createHash("sha256").update(`${runId}:${toolCallId}`).digest("hex").slice(0, 24)}`;

export function readMemoryEvidence(
  database: Database.Database,
  scope: { readonly ownerId: string; readonly agentId: string },
  round: RoundScope,
): Omit<ChatDeletionEvidence, "files" | "standing" | "skills" | "saidAt"> {
  const runs = JSON.stringify(round.runIds);
  const deletedMessageRefs = database
    .prepare(
      `SELECT DISTINCT content_ref FROM thread_messages
      WHERE id IN (SELECT value FROM json_each(?)) ORDER BY content_ref`,
    )
    .pluck()
    .all(JSON.stringify(round.messageIds)) as string[];
  const written = (
    database
      .prepare(
        `SELECT run_id AS runId, tool_call_id AS toolCallId FROM action_ledger
        WHERE owner_id = ? AND agent_id = ? AND run_id IN (SELECT value FROM json_each(?))`,
      )
      .all(scope.ownerId, scope.agentId, runs) as { runId: string; toolCallId: string }[]
  ).map(({ runId, toolCallId }) => memoryContentRefOfToolCall(runId, toolCallId));
  const memories = database
    .prepare(
      `WITH deleted AS (SELECT value AS ref FROM json_each(@messages)),
        written AS (SELECT value AS ref FROM json_each(@written)),
        candidates AS (
          SELECT memory_id AS id FROM memory_provenance WHERE source_id IN (SELECT ref FROM deleted)
          UNION SELECT memory_id FROM memory_history_events
            WHERE content_ref IN (SELECT ref FROM written)
          UNION SELECT downstream_memory_id FROM memory_derivations
            WHERE batch_id IN (SELECT 'write:' || value FROM json_each(@runs))
          UNION SELECT i.memory_id FROM memory_change_batch_items i
            JOIN memory_change_batches b ON b.id = i.batch_id
            WHERE b.source_run_id IN (SELECT value FROM json_each(@runs))
          UNION SELECT h.memory_id FROM memory_history_events h
            WHERE h.quote_ref IS NOT NULL AND h.source_thread_id = @threadId
              AND NOT EXISTS (SELECT 1 FROM memory_provenance p
                JOIN thread_messages t ON t.content_ref = p.source_id
                WHERE p.memory_id = h.memory_id)
        )
      SELECT m.id AS memoryId, m.status, m.category, m.content_ref AS contentRef,
        EXISTS (SELECT 1 FROM memory_reminders r WHERE r.memory_id = m.id) AS hasReminder
      FROM memory_records m JOIN candidates c ON c.id = m.id
      WHERE m.owner_id = @ownerId AND m.agent_id = @agentId ORDER BY m.id`,
    )
    .all({
      ownerId: scope.ownerId,
      agentId: scope.agentId,
      threadId: round.threadId,
      messages: JSON.stringify(deletedMessageRefs),
      written: JSON.stringify(written),
      runs,
    }) as MemoryRow[];
  const writtenRefs = new Set(written);
  const deleted = new Set(deletedMessageRefs);
  const messageSources = database
    .prepare(
      `SELECT DISTINCT p.source_id FROM memory_provenance p
      JOIN thread_messages m ON m.content_ref = p.source_id
      WHERE p.memory_id = ? ORDER BY p.source_id`,
    )
    .pluck();
  const versions = database.prepare(
    `SELECT h.rowid AS eventId, h.content_ref AS contentRef, h.stance, h.quote_ref AS quoteRef,
      (EXISTS (SELECT 1 FROM memory_derivations d
          WHERE d.downstream_memory_id = h.memory_id AND d.valid_from = h.occurred_at
            AND d.batch_id IN (SELECT 'write:' || value FROM json_each(@runs)))
        OR EXISTS (SELECT 1 FROM memory_change_batch_items i
          JOIN memory_change_batches b ON b.id = i.batch_id
          WHERE i.memory_id = h.memory_id AND b.source_run_id IN (SELECT value FROM json_each(@runs))
            AND h.occurred_at BETWEEN b.started_at AND COALESCE(b.finished_at, h.occurred_at))
      ) AS inRound
    FROM memory_history_events h WHERE h.memory_id = @memoryId ORDER BY h.occurred_at, h.rowid`,
  );
  return {
    scope: round,
    deletedMessageRefs,
    memories: memories.map(({ memoryId, status, category, contentRef, hasReminder }) => {
      const sources = messageSources.all(memoryId) as string[];
      const history = versions.all({ memoryId, runs }) as (Omit<
        MemoryVersionEvidence,
        "writtenInDeletedRound"
      > & { inRound: 0 | 1 })[];
      return {
        memoryId,
        status,
        staysAs: category === "rule" ? "rule" : hasReminder === 1 ? "reminder" : null,
        contentRef,
        deletedMessageRefs: sources.filter((ref) => deleted.has(ref)),
        keptMessageRefs: sources.filter((ref) => !deleted.has(ref)),
        versions: history.map(({ inRound, ...version }) => ({
          ...version,
          writtenInDeletedRound: inRound === 1 || writtenRefs.has(version.contentRef),
        })),
      };
    }),
  };
}
