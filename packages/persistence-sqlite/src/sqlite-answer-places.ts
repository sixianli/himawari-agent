import type { AgentId, MessageId, OwnerId, RunId, ThreadId } from "@himawari-agent/domain";
import type Database from "better-sqlite3";
import { earlierRounds, questionsOf } from "./sqlite-round-questions.ts";

interface Scope {
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
}

interface UnderWay {
  readonly below: number;
  readonly startedAt: string;
}

const ANSWERS_READ_AT_ONCE = 100;

function lastWordsOf(
  database: Database.Database,
  scope: Scope,
  threadId: ThreadId,
  question: MessageId,
  runId: RunId,
): number | undefined {
  return (
    (database
      .prepare(
        `WITH job(run_id) AS (SELECT value FROM json_each(@job))
        SELECT max(said.sequence) FROM thread_messages said
        WHERE said.thread_id = @threadId AND said.owner_id = @ownerId AND said.agent_id = @agentId
          AND said.role = 'owner'
          AND (said.id = @question
            OR said.id IN (SELECT fold.message_id FROM run_message_folds fold
              WHERE fold.run_id IN (SELECT run_id FROM job))
            OR said.id IN (SELECT receipt.message_id FROM owner_word_receipts receipt
              JOIN runs own ON own.id = said.run_id
              WHERE receipt.job_run_id IN (SELECT run_id FROM job)
                AND receipt.meant = 'this_job' AND receipt.heard_at IS NOT NULL
                AND own.status = 'cancelled'))`,
      )
      .pluck()
      .get({
        ...scope,
        threadId,
        question,
        job: JSON.stringify(earlierRounds(database, runId)),
      }) as number | null) ?? undefined
  );
}

function laterQuestionAnswered(
  database: Database.Database,
  scope: Scope,
  threadId: ThreadId,
  lastWords: number,
): boolean {
  const spokenLater = database
    .prepare(
      `SELECT 1 FROM thread_messages answer
      WHERE answer.thread_id = @threadId AND answer.owner_id = @ownerId
        AND answer.agent_id = @agentId AND answer.role = 'agent' AND answer.internal = 0
        AND answer.run_id IS NULL AND answer.sequence > @lastWords
        AND EXISTS (SELECT 1 FROM thread_messages asked
          WHERE asked.thread_id = answer.thread_id AND asked.role = 'owner'
            AND asked.run_id IS NULL
            AND asked.sequence > @lastWords AND asked.sequence < answer.sequence)
      LIMIT 1`,
    )
    .get({ ...scope, threadId, lastWords });
  if (spokenLater) return true;
  const answers = database.prepare(
    `SELECT sequence, run_id AS runId FROM thread_messages
    WHERE thread_id = @threadId AND owner_id = @ownerId AND agent_id = @agentId
      AND role = 'agent' AND internal = 0 AND run_id IS NOT NULL AND sequence > @after
    ORDER BY sequence LIMIT ${ANSWERS_READ_AT_ONCE}`,
  );
  const askedLater = database.prepare(
    `SELECT 1 FROM thread_messages WHERE thread_id = @threadId AND sequence > @lastWords
      AND id IN (SELECT value FROM json_each(@questions)) LIMIT 1`,
  );
  let after = lastWords;
  for (;;) {
    const page = answers.all({ ...scope, threadId, after }) as {
      sequence: number;
      runId: RunId;
    }[];
    const last = page.at(-1);
    if (!last) return false;
    const questions = [
      ...questionsOf(
        database,
        scope,
        page.map(({ runId }) => runId),
      ).values(),
    ].map(({ messageId }) => messageId);
    if (askedLater.get({ threadId, lastWords, questions: JSON.stringify(questions) })) return true;
    if (page.length < ANSWERS_READ_AT_ONCE) return false;
    after = last.sequence;
  }
}

function goesBelow(
  database: Database.Database,
  { runId, ...scope }: Scope & { readonly runId: RunId },
): boolean | undefined {
  const threadId = database
    .prepare("SELECT thread_id FROM runs WHERE id = ? AND owner_id = ? AND agent_id = ?")
    .pluck()
    .get(runId, scope.ownerId, scope.agentId) as ThreadId | undefined;
  const question = questionsOf(database, scope, [runId]).get(runId)?.messageId;
  if (!threadId || !question) return undefined;
  const lastWords = lastWordsOf(database, scope, threadId, question, runId);
  return lastWords === undefined
    ? undefined
    : laterQuestionAnswered(database, scope, threadId, lastWords);
}

export function noteAnswerStarted(
  database: Database.Database,
  input: Scope & { readonly runId: RunId; readonly startedAt: string },
): void {
  const below = goesBelow(database, input);
  if (below === undefined) return;
  database
    .prepare(
      `INSERT INTO answers_under_way (run_id, owner_id, agent_id, below, started_at)
      VALUES (@runId, @ownerId, @agentId, @below, @startedAt)
      ON CONFLICT(run_id) DO UPDATE SET below = excluded.below, started_at = excluded.started_at`,
    )
    .run({
      runId: input.runId,
      ownerId: input.ownerId,
      agentId: input.agentId,
      startedAt: input.startedAt,
      below: below ? 1 : 0,
    });
}

export function placeAnswer(
  database: Database.Database,
  input: Scope & {
    readonly runId: RunId;
    readonly messageId: string;
    readonly committedAt: string;
    readonly written: boolean;
  },
): void {
  const begun = input.written
    ? (database
        .prepare(
          `DELETE FROM answers_under_way WHERE run_id = ? AND owner_id = ? AND agent_id = ?
          RETURNING below, started_at AS startedAt`,
        )
        .get(input.runId, input.ownerId, input.agentId) as UnderWay | undefined)
    : undefined;
  const below = begun ? begun.below === 1 : goesBelow(database, input);
  if (below === undefined) return;
  database
    .prepare(
      `INSERT INTO answer_places (message_id, owner_id, agent_id, below, started_at)
      VALUES (?, ?, ?, ?, ?)`,
    )
    .run(
      input.messageId,
      input.ownerId,
      input.agentId,
      below ? 1 : 0,
      begun?.startedAt ?? input.committedAt,
    );
}

export function answerUnderWay(
  database: Database.Database,
  runId: string,
): { readonly below: boolean; readonly startedAt: string } | null {
  const row = database
    .prepare("SELECT below, started_at AS startedAt FROM answers_under_way WHERE run_id = ?")
    .get(runId) as UnderWay | undefined;
  return row ? Object.freeze({ below: row.below === 1, startedAt: row.startedAt }) : null;
}
