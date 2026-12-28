import type { OwnerWordsMoved, RetryableQuestion } from "@himawari-agent/application";
import type { AgentId, OwnerId, RunId, ThreadId } from "@himawari-agent/domain";
import type Database from "better-sqlite3";
import type { SqliteApplicationFailure } from "./sqlite-durable-operations.js";

export const TRIED_ROUNDS_SQL = `tried(run_id, steps_back) AS (
  SELECT id, 0 FROM runs WHERE id = @runId
  UNION ALL
  SELECT again.retry_of_run_id, tried.steps_back + 1
  FROM tried JOIN run_retries again ON again.run_id = tried.run_id
)`;

const FAILED = ["failed", "reconciling_external_result"] as const;
const ANSWERABLE_AGAIN = [...FAILED, "completed", "cancelled"] as const;

interface FailedRun {
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly threadId: ThreadId;
  readonly runId: RunId;
}

export function retryableQuestion(
  database: Database.Database,
  { ownerId, agentId, threadId, runId, moved }: FailedRun & { readonly moved?: true },
): RetryableQuestion | undefined {
  return database
    .prepare(
      `SELECT asked.id AS messageId, asked.content_ref AS contentRef,
        asked.classification AS dataClassification,
        COALESCE((SELECT said.source_proof_ref FROM triggers said
          WHERE said.source_id = asked.id AND said.source_type = 'user_message'
            AND said.owner_id = asked.owner_id AND said.agent_id = asked.agent_id), '')
          AS sourceProofRef,
        (SELECT run_id FROM run_retries WHERE retry_of_run_id = r.id) AS retriedByRunId
      FROM runs r JOIN triggers t ON t.id = r.trigger_id AND t.source_type = 'user_message'
      JOIN thread_messages asked ON asked.id = COALESCE(
        (SELECT message_id FROM run_retries WHERE run_id = r.id), t.source_id)
        AND asked.role = 'owner' AND asked.internal = 0 AND asked.message_status = 'committed'
      WHERE r.id = ? AND r.owner_id = ? AND r.agent_id = ? AND r.thread_id = ?
        AND r.status IN (SELECT value FROM json_each(?))`,
    )
    .get(runId, ownerId, agentId, threadId, JSON.stringify(moved ? ANSWERABLE_AGAIN : FAILED)) as
    | RetryableQuestion
    | undefined;
}

export function noteRunRetried(
  database: Database.Database,
  input: FailedRun & { readonly retryOf: RunId; readonly moved?: OwnerWordsMoved },
  fail: SqliteApplicationFailure,
): void {
  const question = retryableQuestion(database, {
    ownerId: input.ownerId,
    agentId: input.agentId,
    threadId: input.threadId,
    runId: input.retryOf,
    ...(input.moved ? { moved: true as const } : {}),
  });
  if (!question || question.retriedByRunId) fail("PORT_CONFLICT", "The Run cannot be tried again");
  database
    .prepare(
      `INSERT INTO run_retries (
        run_id, owner_id, agent_id, retry_of_run_id, message_id, moved_to, about_run_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      input.runId,
      input.ownerId,
      input.agentId,
      input.retryOf,
      question.messageId,
      input.moved?.to ?? null,
      input.moved?.aboutRunId ?? null,
    );
}
