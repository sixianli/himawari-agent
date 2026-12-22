import type { ChatDeletionSelection, RoundScope } from "@himawari-agent/application";
import type Database from "better-sqlite3";

const FINISHED = new Set(["completed", "failed", "cancelled"]);

export function readRoundScope(
  database: Database.Database,
  input: ChatDeletionSelection,
): RoundScope | undefined {
  const listed = (sql: string, values: readonly string[]) =>
    database.prepare(sql).all({
      ownerId: input.ownerId,
      agentId: input.agentId,
      values: JSON.stringify(values),
    });
  const chosen = listed(
    `SELECT id, thread_id AS threadId, run_id AS runId FROM thread_messages
    WHERE owner_id = @ownerId AND agent_id = @agentId AND id IN (SELECT value FROM json_each(@values))`,
    input.messageIds,
  ) as { id: string; threadId: string; runId: string | null }[];
  const [first] = chosen;
  if (first === undefined || chosen.length !== new Set(input.messageIds).size) return undefined;
  if (chosen.some(({ threadId }) => threadId !== first.threadId)) return undefined;
  const runs = new Set(chosen.flatMap(({ runId }) => (runId === null ? [] : [runId])));
  const threads = new Set<string>();
  for (let size = -1; size !== runs.size + threads.size; ) {
    size = runs.size + threads.size;
    const folds = listed(
      `SELECT run_id AS runId, folded_run_id AS foldedRunId FROM run_message_folds
      WHERE owner_id = @ownerId AND agent_id = @agentId
        AND (run_id IN (SELECT value FROM json_each(@values))
          OR folded_run_id IN (SELECT value FROM json_each(@values)))`,
      [...runs],
    ) as { runId: string; foldedRunId: string }[];
    for (const { runId, foldedRunId } of folds) runs.add(runId).add(foldedRunId);
    const dispatched = listed(
      `SELECT thread_id FROM subthreads
      WHERE owner_id = @ownerId AND agent_id = @agentId
        AND (opened_by_run_id IN (SELECT value FROM json_each(@values)))`,
      [...runs],
    ) as { thread_id: string }[];
    for (const { thread_id } of dispatched) threads.add(thread_id);
    const within = listed(
      `SELECT id FROM runs WHERE owner_id = @ownerId AND agent_id = @agentId
        AND thread_id IN (SELECT value FROM json_each(@values))`,
      [...threads],
    ) as { id: string }[];
    for (const { id } of within) runs.add(id);
    const returned = listed(
      `SELECT DISTINCT run_id AS runId FROM inbox_events
      WHERE owner_id = @ownerId AND agent_id = @agentId AND run_id IS NOT NULL
        AND subthread_id IN (SELECT value FROM json_each(@values))`,
      [...threads],
    ) as { runId: string }[];
    for (const { runId } of returned) runs.add(runId);
  }
  const messages = listed(
    `SELECT id FROM thread_messages
    WHERE owner_id = @ownerId AND agent_id = @agentId
      AND (run_id IN (SELECT value FROM json_each(@values)))`,
    [...runs],
  ) as { id: string }[];
  const messageIds = new Set([...input.messageIds, ...messages.map(({ id }) => id)]);
  const sequences = (
    database
      .prepare(
        `SELECT sequence FROM thread_messages
        WHERE thread_id = ? AND id IN (SELECT value FROM json_each(?)) ORDER BY sequence`,
      )
      .pluck()
      .all(first.threadId, JSON.stringify([...messageIds])) as number[]
  ).map(Number);
  const states = listed(
    `SELECT id, status FROM runs WHERE owner_id = @ownerId AND agent_id = @agentId
      AND id IN (SELECT value FROM json_each(@values))`,
    [...runs],
  ) as { id: string; status: string }[];
  const visible = database
    .prepare(
      `SELECT COUNT(DISTINCT COALESCE(run_id, id)) FROM thread_messages
      WHERE thread_id = ? AND internal = 0 AND id IN (SELECT value FROM json_each(?))`,
    )
    .pluck()
    .get(first.threadId, JSON.stringify([...messageIds])) as number;
  return {
    threadId: first.threadId,
    runIds: [...runs].sort(),
    messageIds: [...messageIds].sort(),
    dispatchedThreadIds: [...threads].sort(),
    sequences,
    unfinishedRunIds: states
      .filter(({ status }) => !FINISHED.has(status))
      .map(({ id }) => id)
      .sort(),
    roundCount: Math.max(visible, 1),
  };
}
