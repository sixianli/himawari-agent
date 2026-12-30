import type { RoundFacts, RoundFactsQuery } from "@himawari-agent/application";
import type { AgentId, MessageId, OwnerId, RunId, ThreadId } from "@himawari-agent/domain";
import type Database from "better-sqlite3";
import { answerUnderWay } from "./sqlite-answer-places.ts";
import { questionsOf } from "./sqlite-round-questions.ts";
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

export function readRoundFacts(
  database: Database.Database,
  { ownerId, agentId, runIds }: RoundFactsQuery,
): readonly RoundFacts[] {
  const scope = { ownerId, agentId, runIds: JSON.stringify([...new Set(runIds)]) };
  const askedIn = questionsOf(database, { ownerId, agentId }, runIds);
  const receiptOf = (messageId: MessageId) =>
    receiptFacts(database, { ownerId, agentId, messageId });
  const headQuestion = (runId: RunId) =>
    questionsOf(database, { ownerId, agentId }, [runId]).get(runId)?.messageId ?? null;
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
              ORDER BY event.created_at, event.id LIMIT 1) AS sourceKind,
            (SELECT head.run_id FROM run_message_folds head WHERE head.folded_run_id = r.id)
              AS foldedIntoRunId
          FROM runs r
          LEFT JOIN run_starts start ON start.run_id = r.id
          LEFT JOIN run_execution_leases lease ON lease.owner_id = r.owner_id
            AND lease.agent_id = r.agent_id AND lease.run_id = r.id
          WHERE r.owner_id = @ownerId AND r.agent_id = @agentId
            AND r.id IN (SELECT value FROM json_each(@runIds))
          ORDER BY r.created_at, r.id`,
        )
        .all(scope) as (Omit<
        RoundFacts,
        "messageId" | "forMessageId" | "setAside" | "receipt" | "answer" | "foldedInto"
      > & {
        setAside: number;
        replaced: number;
        foldedIntoRunId: RunId | null;
      })[]
    ).map(({ replaced, foldedIntoRunId, ...row }) => {
      const asked = replaced === 1 ? undefined : askedIn.get(row.runId);
      return Object.freeze({
        ...row,
        receipt: asked?.distance === 0 ? receiptOf(asked.messageId) : null,
        setAside: row.setAside === 1,
        messageId: asked?.distance === 0 ? asked.messageId : null,
        forMessageId: asked?.messageId ?? null,
        foldedInto: foldedIntoRunId === null ? null : headQuestion(foldedIntoRunId),
        answer: answerUnderWay(database, row.runId),
      });
    }),
  );
}
