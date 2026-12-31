import type {
  CarriedOwnerWord,
  DecideOwnerWordsInput,
  MarkOwnerWordsInput,
  MoveOwnerWordsInput,
  OwnerWordsReceipt,
  OwnerWordsReceiptFacts,
  UnheardOwnerWords,
} from "@himawari-agent/application";
import type { AgentId, MessageId, OwnerId, RunId } from "@himawari-agent/domain";
import type Database from "better-sqlite3";
import { spokenThrough } from "./sqlite-message-voice.ts";

interface Scope {
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
}

const ANSWERED_IN_SQL = `(
  SELECT said.run_id FROM thread_messages said WHERE said.id = receipt.message_id
  UNION SELECT again.run_id FROM run_retries again WHERE again.message_id = receipt.message_id
)`;

export const ASKED_OF_JOB_SQL = `(
  SELECT asked.content_ref FROM thread_messages asked WHERE asked.id = COALESCE(
    (SELECT tried.message_id FROM run_retries tried WHERE tried.run_id = again.about_run_id),
    (SELECT job_trigger.source_id FROM runs about JOIN triggers job_trigger
      ON job_trigger.id = about.trigger_id WHERE about.id = again.about_run_id)
  )
)`;

const JOB_MESSAGE_SQL = `COALESCE(
  (SELECT again.message_id FROM run_retries again WHERE again.run_id = job.id),
  (SELECT began_with.id FROM thread_messages began_with WHERE began_with.id = began.source_id)
)`;

function tellRoundsTheyWereIn(
  database: Database.Database,
  { ownerId, agentId, messageIds, now }: MarkOwnerWordsInput,
): void {
  database
    .prepare(
      `UPDATE runs SET revision = revision + 1, updated_at = @now
      WHERE owner_id = @ownerId AND agent_id = @agentId AND status = 'completed'
        AND id IN (
          SELECT run_id FROM thread_messages WHERE id IN (SELECT value FROM json_each(@messageIds))
          UNION SELECT run_id FROM run_retries
            WHERE message_id IN (SELECT value FROM json_each(@messageIds))
        )`,
    )
    .run({ ownerId, agentId, now, messageIds: JSON.stringify(messageIds) });
}

export function decideOwnerWords(database: Database.Database, input: DecideOwnerWordsInput): void {
  const { ownerId, agentId, messageId, jobRunId, meant, saidAt, now } = input;
  const { changes } = database
    .prepare(
      `INSERT INTO owner_word_receipts (
        message_id, owner_id, agent_id, job_run_id, meant, said_at, decided_at
      ) SELECT said.id, said.owner_id, said.agent_id, job.id, @meant, @saidAt, @now
      FROM thread_messages said JOIN runs job ON job.id = @jobRunId
        AND job.owner_id = said.owner_id AND job.agent_id = said.agent_id
      WHERE said.id = @messageId AND said.owner_id = @ownerId AND said.agent_id = @agentId
        AND said.role = 'owner'
      ON CONFLICT(message_id) DO UPDATE SET job_run_id = excluded.job_run_id,
        meant = excluded.meant, decided_at = excluded.decided_at, held_at = NULL, heard_at = NULL
        WHERE owner_word_receipts.job_run_id <> excluded.job_run_id
          OR owner_word_receipts.meant <> excluded.meant`,
    )
    .run({ ownerId, agentId, messageId, jobRunId, meant, saidAt, now });
  if (changes > 0)
    tellRoundsTheyWereIn(database, { ownerId, agentId, messageIds: [messageId], now });
}

export function moveOwnerWords(
  database: Database.Database,
  input: MoveOwnerWordsInput,
): { readonly takenFrom: RunId | null } {
  const { ownerId, agentId, messageId } = input;
  const removedFrom = ["run_message_folds", "run_carried_words"].flatMap(
    (table) =>
      database
        .prepare(
          `DELETE FROM ${table} WHERE message_id = ? AND owner_id = ? AND agent_id = ?
          RETURNING run_id`,
        )
        .pluck()
        .all(messageId, ownerId, agentId) as RunId[],
  );
  decideOwnerWords(database, input);
  const takenFrom = removedFrom.find((runId) => runId !== input.jobRunId) ?? null;
  const stillThere = input.meant === "something_else" ? removedFrom[0] : undefined;
  const from = takenFrom ?? stillThere ?? null;
  if (from !== null)
    database
      .prepare("UPDATE owner_word_receipts SET taken_from_run_id = ? WHERE message_id = ?")
      .run(from, messageId);
  return Object.freeze({ takenFrom: from });
}

export function readTakenBackOwnerWords(
  database: Database.Database,
  input: Scope & { readonly runId: RunId },
): readonly CarriedOwnerWord[] {
  const rows = database
    .prepare(
      `SELECT said.run_id AS runId, said.id AS messageId, 0 AS position,
        said.thread_id AS threadId, said.content_ref AS contentRef,
        said.classification AS dataClassification, t.source_proof_ref AS sourceProofRef
      FROM owner_word_receipts receipt JOIN thread_messages said ON said.id = receipt.message_id
      LEFT JOIN triggers t ON t.source_id = said.id AND t.source_type = 'user_message'
        AND t.owner_id = said.owner_id AND t.agent_id = said.agent_id
      WHERE receipt.taken_from_run_id = @runId AND receipt.owner_id = @ownerId
        AND receipt.agent_id = @agentId
        AND NOT (receipt.meant = 'this_job' AND receipt.job_run_id = @runId)
      ORDER BY receipt.decided_at, said.sequence`,
    )
    .all(input) as (Omit<CarriedOwnerWord, "viaPhoneVoice" | "viaTalk" | "chatApp"> & {
    readonly sourceProofRef: string | null;
  })[];
  return Object.freeze(
    rows.map(({ sourceProofRef, ...word }) =>
      Object.freeze({ ...word, ...spokenThrough(sourceProofRef) }),
    ),
  );
}

export function markOwnerWords(
  database: Database.Database,
  input: MarkOwnerWordsInput & { readonly as: "held" | "heard" },
): readonly OwnerWordsReceipt[] {
  const column = input.as === "held" ? "held_at" : "heard_at";
  const scope = {
    ownerId: input.ownerId,
    agentId: input.agentId,
    messageIds: JSON.stringify(input.messageIds),
  };
  const marked = database
    .prepare(
      `UPDATE owner_word_receipts SET ${column} = @now
      WHERE owner_id = @ownerId AND agent_id = @agentId AND heard_at IS NULL AND ${column} IS NULL
        AND meant IN ('this_job', 'job_done', 'same_job')
        AND message_id IN (SELECT value FROM json_each(@messageIds))
      RETURNING message_id AS messageId, job_run_id AS jobRunId, meant, said_at AS saidAt,
        held_at AS heldAt, heard_at AS heardAt`,
    )
    .all({ ...scope, now: input.now }) as OwnerWordsReceipt[];
  if (marked.length > 0)
    tellRoundsTheyWereIn(database, {
      ...input,
      messageIds: marked.map(({ messageId }) => messageId),
    });
  return Object.freeze(marked.map((receipt) => Object.freeze(receipt)));
}

export function unheardOwnerWords(
  database: Database.Database,
  input: Scope & { readonly runId: RunId },
): readonly UnheardOwnerWords[] {
  return Object.freeze(
    database
      .prepare(
        `SELECT receipt.message_id AS messageId, receipt.job_run_id AS jobRunId, receipt.meant
        FROM owner_word_receipts receipt
        WHERE receipt.owner_id = @ownerId AND receipt.agent_id = @agentId
          AND receipt.heard_at IS NULL
          AND ((receipt.meant = 'this_job' AND receipt.job_run_id = @runId)
            OR (receipt.meant = 'job_done' AND @runId IN ${ANSWERED_IN_SQL}))
        ORDER BY receipt.decided_at, receipt.message_id`,
      )
      .all(input) as UnheardOwnerWords[],
  );
}

export function receiptFacts(
  database: Database.Database,
  input: Scope & { readonly messageId: MessageId },
): OwnerWordsReceiptFacts | null {
  const receipt = database
    .prepare(
      `SELECT receipt.job_run_id AS jobRunId, receipt.meant, receipt.said_at AS saidAt,
        receipt.held_at AS heldAt, receipt.heard_at AS heardAt, job.status AS jobStatus,
        ${JOB_MESSAGE_SQL} AS jobMessageId
      FROM owner_word_receipts receipt JOIN runs job ON job.id = receipt.job_run_id
      JOIN triggers began ON began.id = job.trigger_id
      WHERE receipt.message_id = @messageId AND receipt.owner_id = @ownerId
        AND receipt.agent_id = @agentId`,
    )
    .get(input) as OwnerWordsReceiptFacts | undefined;
  return receipt ? Object.freeze(receipt) : null;
}
