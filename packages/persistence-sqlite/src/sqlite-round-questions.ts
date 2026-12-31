import type { AgentId, MessageId, OwnerId, RunId } from "@himawari-agent/domain";
import type Database from "better-sqlite3";

interface Scope {
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
}

const FARTHEST_ANCESTOR = 24;

const EARLIER_ROUNDS_SQL = `WITH RECURSIVE up(run_id, ancestor_id, distance) AS (
  SELECT value, value, 0 FROM json_each(@runIds)
  UNION
  SELECT up.run_id, hold.run_id, up.distance + 1 FROM up
    JOIN run_background_holds hold ON hold.notice_run_id = up.ancestor_id
    WHERE up.distance < ${FARTHEST_ANCESTOR}
  UNION
  SELECT up.run_id, again.retry_of_run_id, up.distance FROM up
    JOIN run_retries again ON again.run_id = up.ancestor_id
  UNION
  SELECT up.run_id, opened.opened_by_run_id, up.distance + 1 FROM up
    JOIN inbox_events event ON event.run_id = up.ancestor_id
    JOIN subthreads opened ON opened.thread_id = event.subthread_id
    WHERE up.distance < ${FARTHEST_ANCESTOR}
  UNION
  SELECT up.run_id, opened.opened_by_run_id, up.distance + 1 FROM up
    JOIN runs inside ON inside.id = up.ancestor_id
    JOIN subthreads opened ON opened.thread_id = inside.thread_id
    WHERE up.distance < ${FARTHEST_ANCESTOR}
)`;

const LATEST_WORDS_SQL = `(
  SELECT said.id FROM thread_messages said
  WHERE said.run_id = up.ancestor_id AND said.owner_id = @ownerId AND said.agent_id = @agentId
    AND said.role = 'owner' AND said.internal = 0
    AND NOT EXISTS (SELECT 1 FROM subthreads s WHERE s.thread_id = said.thread_id)
  ORDER BY said.sequence DESC LIMIT 1
)`;

export interface RoundQuestion {
  readonly messageId: MessageId;
  readonly distance: number;
}

export function questionsOf(
  database: Database.Database,
  { ownerId, agentId }: Scope,
  runIds: readonly string[],
): ReadonlyMap<string, RoundQuestion> {
  const questions = new Map<string, RoundQuestion>();
  for (const { runId, messageId, distance } of database
    .prepare(
      `${EARLIER_ROUNDS_SQL}
      SELECT up.run_id AS runId, up.distance, ${LATEST_WORDS_SQL} AS messageId FROM up
      ORDER BY up.distance`,
    )
    .all({ ownerId, agentId, runIds: JSON.stringify([...new Set(runIds)]) }) as {
    runId: string;
    messageId: MessageId | null;
    distance: number;
  }[])
    if (messageId && !questions.has(runId)) questions.set(runId, { messageId, distance });
  return questions;
}

export function earlierRounds(database: Database.Database, runId: RunId): readonly RunId[] {
  return database
    .prepare(`${EARLIER_ROUNDS_SQL} SELECT DISTINCT ancestor_id FROM up`)
    .pluck()
    .all({ runIds: JSON.stringify([runId]) }) as RunId[];
}
