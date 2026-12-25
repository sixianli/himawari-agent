import type Database from "better-sqlite3";

export type RebuildTarget = "summary" | "index";

export interface SequenceRange {
  readonly first: number;
  readonly last: number;
}

interface RebuildPlace {
  readonly ownerId: string;
  readonly agentId: string;
  readonly threadId: string;
}

export const nextRebuildRange = (target: RebuildTarget) => `
  SELECT r.thread_id, r.first_sequence, r.last_sequence FROM chat_deletion_rebuilds r
  WHERE r.owner_id = @ownerId AND r.agent_id = @agentId AND r.target = '${target}'
    AND r.first_sequence = (SELECT min(earliest.first_sequence) FROM chat_deletion_rebuilds earliest
      WHERE earliest.thread_id = r.thread_id AND earliest.target = r.target)`;

export function joinedRanges(ranges: readonly SequenceRange[]): readonly SequenceRange[] {
  const joined: SequenceRange[] = [];
  for (const range of ranges.toSorted((left, right) => left.first - right.first)) {
    const current = joined.at(-1);
    if (current && range.first <= current.last + 1)
      joined[joined.length - 1] = {
        first: current.first,
        last: Math.max(current.last, range.last),
      };
    else joined.push({ first: range.first, last: range.last });
  }
  return joined;
}

export function requestRebuild(
  database: Database.Database,
  place: RebuildPlace,
  target: RebuildTarget,
  ranges: readonly SequenceRange[],
): void {
  const add = database.prepare(
    `INSERT INTO chat_deletion_rebuilds
      (thread_id, target, first_sequence, last_sequence, owner_id, agent_id)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (thread_id, target, first_sequence)
    DO UPDATE SET last_sequence = max(last_sequence, excluded.last_sequence)`,
  );
  for (const { first, last } of ranges)
    if (hasMessages(database, place.threadId, first, last))
      add.run(place.threadId, target, first, last, place.ownerId, place.agentId);
}

export function dropEmptyRebuilds(database: Database.Database, threadId: string): void {
  const ranges = database
    .prepare(
      `SELECT DISTINCT first_sequence AS "first", last_sequence AS "last"
      FROM chat_deletion_rebuilds WHERE thread_id = ?`,
    )
    .all(threadId) as SequenceRange[];
  const drop = database.prepare(
    `DELETE FROM chat_deletion_rebuilds
    WHERE thread_id = ? AND first_sequence = ? AND last_sequence = ?`,
  );
  for (const { first, last } of ranges)
    if (!hasMessages(database, threadId, first, last)) drop.run(threadId, first, last);
}

export function settleRebuild(
  database: Database.Database,
  place: RebuildPlace,
  target: RebuildTarget,
  done: SequenceRange,
): void {
  const touched = database
    .prepare(
      `SELECT first_sequence AS "first", last_sequence AS "last" FROM chat_deletion_rebuilds
      WHERE thread_id = ? AND target = ? AND first_sequence <= ? AND last_sequence >= ?
      ORDER BY first_sequence`,
    )
    .all(place.threadId, target, done.last, done.first) as SequenceRange[];
  const drop = database.prepare(
    "DELETE FROM chat_deletion_rebuilds WHERE thread_id = ? AND target = ? AND first_sequence = ?",
  );
  for (const { first, last } of touched) {
    if (first < done.first && hasMessages(database, place.threadId, first, done.first - 1))
      continue;
    drop.run(place.threadId, target, first);
    if (last > done.last) requestRebuild(database, place, target, [{ first: done.last + 1, last }]);
  }
}

export function reopenSummaryBatches(
  database: Database.Database,
  place: RebuildPlace,
  ranges: readonly SequenceRange[],
): void {
  const prefix = `episode:${place.threadId}:`;
  const batches = database
    .prepare(
      `SELECT id FROM memory_change_batches
      WHERE owner_id = ? AND agent_id = ? AND kind = 'episode' AND substr(id, 1, ?) = ?`,
    )
    .pluck()
    .all(place.ownerId, place.agentId, prefix.length, prefix) as string[];
  const reopen = database.prepare(
    `UPDATE memory_change_batches SET status = 'failed', attempts = min(attempts + 1, 100),
      charged_attempts = 0, error_code = 'CHAT_ROUNDS_CHANGED'
    WHERE id = ?`,
  );
  const dropText = database.prepare(
    `DELETE FROM payloads WHERE ref = ?
      AND NOT EXISTS (SELECT 1 FROM memory_episodes WHERE content_ref = payloads.ref)`,
  );
  for (const id of batches) {
    const [first = Number.NaN, last = Number.NaN] = id.slice(prefix.length).split(":").map(Number);
    if (!ranges.some((range) => first <= range.last && last >= range.first)) continue;
    reopen.run(id);
    dropText.run(`memory-episode:${place.threadId}:day_summary:${first}`);
  }
}

function hasMessages(
  database: Database.Database,
  threadId: string,
  first: number,
  last: number,
): boolean {
  return (
    database
      .prepare(
        `SELECT 1 FROM thread_messages
        WHERE thread_id = ? AND internal = 0 AND message_status = 'committed'
          AND sequence BETWEEN ? AND ? LIMIT 1`,
      )
      .get(threadId, first, last) !== undefined
  );
}

export function countedMessages(
  database: Database.Database,
  threadId: string,
  { first, last }: SequenceRange,
): number {
  return database
    .prepare(
      `SELECT COUNT(*) FROM thread_messages
      WHERE thread_id = ? AND internal = 0 AND message_status = 'committed'
        AND sequence BETWEEN ? AND ?`,
    )
    .pluck()
    .get(threadId, first, last) as number;
}
