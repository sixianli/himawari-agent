import type { RoundFacts, RoundFactsQuery } from "@himawari-agent/application";
import type { AgentId, MessageId, OwnerId, RunId, ThreadId } from "@himawari-agent/domain";
import type Database from "better-sqlite3";
import { BLOCKS_LATER_RUNS_SQL } from "./sqlite-run-set-aside.ts";
import { receiptFacts } from "./sqlite-word-receipts.ts";

interface RunScope {
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly runId: RunId;
}

export function noteRunWaitingFor(
  database: Database.Database,
  input: RunScope & { readonly waitedForRunId: RunId },
): void {
  database
    .prepare(
      `INSERT INTO run_starts (run_id, owner_id, agent_id, waited_for_run_id)
      SELECT id, owner_id, agent_id, @waitedForRunId FROM runs
      WHERE id = @runId AND owner_id = @ownerId AND agent_id = @agentId AND status = 'accepted'
      ON CONFLICT(run_id) DO UPDATE SET waited_for_run_id = excluded.waited_for_run_id
        WHERE run_starts.waited_for_run_id IS NULL AND run_starts.started_at IS NULL`,
    )
    .run(input);
}

export function noteRunInTheWay(
  database: Database.Database,
  input: RunScope & { readonly threadId: ThreadId; readonly turnIndex: number },
): void {
  const inTheWay = database
    .prepare(
      `SELECT earlier_run.id FROM turns earlier_turn
      JOIN runs earlier_run ON earlier_run.id = earlier_turn.run_id
      WHERE earlier_turn.owner_id = @ownerId AND earlier_turn.agent_id = @agentId
        AND earlier_turn.thread_id = @threadId AND earlier_turn.turn_index < @turnIndex
        AND earlier_run.${BLOCKS_LATER_RUNS_SQL}
      ORDER BY earlier_turn.turn_index DESC LIMIT 1`,
    )
    .pluck()
    .get(input) as RunId | undefined;
  if (inTheWay)
    noteRunWaitingFor(database, {
      ownerId: input.ownerId,
      agentId: input.agentId,
      runId: input.runId,
      waitedForRunId: inTheWay,
    });
}

export function noteRunStarted(
  database: Database.Database,
  input: RunScope & { readonly startedAt: string },
): void {
  database
    .prepare(
      `INSERT INTO run_starts (run_id, owner_id, agent_id, started_at)
      SELECT id, owner_id, agent_id, @startedAt FROM runs
      WHERE id = @runId AND owner_id = @ownerId AND agent_id = @agentId AND status = 'accepted'
      ON CONFLICT(run_id) DO UPDATE SET started_at = excluded.started_at
        WHERE run_starts.started_at IS NULL`,
    )
    .run(input);
}

const LATEST_WORDS_SQL = `(
  SELECT said.id FROM thread_messages said
  WHERE said.run_id = up.ancestor_id AND said.owner_id = @ownerId AND said.agent_id = @agentId
    AND said.role = 'owner' AND said.internal = 0
    AND NOT EXISTS (SELECT 1 FROM subthreads s WHERE s.thread_id = said.thread_id)
  ORDER BY said.sequence DESC LIMIT 1
)`;

const FARTHEST_ANCESTOR = 24;

export function readRoundFacts(
  database: Database.Database,
  { ownerId, agentId, runIds }: RoundFactsQuery,
): readonly RoundFacts[] {
  const scope = { ownerId, agentId, runIds: JSON.stringify([...new Set(runIds)]) };
  const askedIn = new Map<string, { messageId: MessageId; distance: number }>();
  for (const { runId, messageId, distance } of database
    .prepare(
      `WITH RECURSIVE up(run_id, ancestor_id, distance) AS (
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
      )
      SELECT up.run_id AS runId, up.distance, ${LATEST_WORDS_SQL} AS messageId FROM up
      ORDER BY up.distance`,
    )
    .all(scope) as { runId: string; messageId: MessageId | null; distance: number }[])
    if (messageId && !askedIn.has(runId)) askedIn.set(runId, { messageId, distance });
  const receiptOf = (messageId: MessageId) =>
    receiptFacts(database, { ownerId, agentId, messageId });
  return Object.freeze(
    (
      database
        .prepare(
          `SELECT r.id AS runId, r.created_at AS receivedAt, start.started_at AS startedAt,
            start.waited_for_run_id AS waitedForRunId, lease.claimed_at AS claimedAt,
            EXISTS (SELECT 1 FROM run_set_asides aside WHERE aside.run_id = r.id) AS setAside,
            EXISTS (SELECT 1 FROM run_retries again WHERE again.retry_of_run_id = r.id)
              AS replaced,
            (SELECT event.source_kind FROM inbox_events event
              WHERE event.run_id = r.id AND event.from_owner = 0
              ORDER BY event.created_at, event.id LIMIT 1) AS sourceKind
          FROM runs r
          LEFT JOIN run_starts start ON start.run_id = r.id
          LEFT JOIN run_execution_leases lease ON lease.owner_id = r.owner_id
            AND lease.agent_id = r.agent_id AND lease.run_id = r.id
          WHERE r.owner_id = @ownerId AND r.agent_id = @agentId
            AND r.id IN (SELECT value FROM json_each(@runIds))
          ORDER BY r.created_at, r.id`,
        )
        .all(scope) as (Omit<RoundFacts, "messageId" | "forMessageId" | "setAside" | "receipt"> & {
        setAside: number;
        replaced: number;
      })[]
    ).map(({ replaced, ...row }) => {
      const asked = replaced === 1 ? undefined : askedIn.get(row.runId);
      return Object.freeze({
        ...row,
        receipt: asked?.distance === 0 ? receiptOf(asked.messageId) : null,
        setAside: row.setAside === 1,
        messageId: asked?.distance === 0 ? asked.messageId : null,
        forMessageId: asked?.messageId ?? null,
      });
    }),
  );
}
