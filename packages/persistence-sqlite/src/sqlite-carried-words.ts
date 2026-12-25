import type {
  CarriedOwnerWord,
  CarriedOwnerWords,
  CarryOwnerWordsInput,
  RunOwnerMessage,
} from "@himawari-agent/application";
import type { AgentId, OwnerId, RunId } from "@himawari-agent/domain";
import type Database from "better-sqlite3";
import { spokenThrough } from "./sqlite-message-voice.ts";
import { TRIED_ROUNDS_SQL } from "./sqlite-round-retry.ts";

const FINISHED = new Set(["completed", "failed", "cancelled"]);

interface RunScope {
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly runId: RunId;
}

export function readRunOwnerMessages(
  database: Database.Database,
  input: RunScope,
): readonly RunOwnerMessage[] {
  return Object.freeze(
    database
      .prepare(
        `WITH RECURSIVE ${TRIED_ROUNDS_SQL}, heard(message_id, came, steps_back, position) AS (
          SELECT COALESCE(
            (SELECT message_id FROM run_retries WHERE run_id = r.id), t.source_id), 'asked', 0, 0
          FROM runs r JOIN triggers t ON t.id = r.trigger_id AND t.source_type = 'user_message'
          WHERE r.id = @runId
          UNION ALL
          SELECT fold.message_id, 'joined', tried.steps_back, fold.position
          FROM tried JOIN run_message_folds fold ON fold.run_id = tried.run_id
          UNION ALL
          SELECT word.message_id, 'passed_on', tried.steps_back, word.position
          FROM tried JOIN run_carried_words word ON word.run_id = tried.run_id
        )
        SELECT m.id AS messageId, heard.came AS came FROM heard
        JOIN thread_messages m ON m.id = heard.message_id
        WHERE m.owner_id = @ownerId AND m.agent_id = @agentId AND m.role = 'owner'
          AND m.internal = 0 AND m.message_status = 'committed'
        ORDER BY heard.came, heard.steps_back DESC, heard.position`,
      )
      .all(input) as RunOwnerMessage[],
  );
}

export function readCarriedOwnerWords(
  database: Database.Database,
  input: RunScope,
): readonly CarriedOwnerWord[] {
  const rows = database
    .prepare(
      `WITH RECURSIVE ${TRIED_ROUNDS_SQL}
      SELECT c.from_run_id AS runId, c.message_id AS messageId, c.position AS position,
        m.thread_id AS threadId, m.content_ref AS contentRef, m.classification AS dataClassification,
        (SELECT t.source_proof_ref FROM triggers t
          WHERE t.source_id = c.message_id AND t.source_type = 'user_message'
            AND t.owner_id = c.owner_id AND t.agent_id = c.agent_id) AS sourceProofRef
      FROM tried JOIN run_carried_words c ON c.run_id = tried.run_id
      JOIN thread_messages m ON m.id = c.message_id
      WHERE c.owner_id = @ownerId AND c.agent_id = @agentId
      ORDER BY tried.steps_back DESC, c.position`,
    )
    .all(input) as (Omit<CarriedOwnerWord, "viaPhoneVoice" | "viaTalk" | "chatApp"> & {
    readonly sourceProofRef: string | null;
  })[];
  return Object.freeze(
    rows.map(({ sourceProofRef, ...message }) =>
      Object.freeze({ ...message, ...spokenThrough(sourceProofRef) }),
    ),
  );
}

export function carryOwnerWords(
  database: Database.Database,
  input: CarryOwnerWordsInput,
): CarriedOwnerWords {
  const { ownerId, agentId, fromRunId, runId, now } = input;
  const scope = { ownerId, agentId };
  const job = database
    .prepare(
      `SELECT job.status AS status FROM runs job
      JOIN run_set_asides aside ON aside.run_id = job.id
      JOIN runs speaker ON speaker.id = @fromRunId AND speaker.thread_id = job.thread_id
      WHERE job.id = @runId AND job.id <> speaker.id
        AND job.owner_id = @ownerId AND job.agent_id = @agentId
        AND speaker.owner_id = @ownerId AND speaker.agent_id = @agentId`,
    )
    .get({ ...scope, runId, fromRunId }) as { status: string } | undefined;
  if (!job) return Object.freeze({ state: "not_in_background" });
  if (FINISHED.has(job.status)) return Object.freeze({ state: "finished" });
  const said = readRunOwnerMessages(database, { ownerId, agentId, runId: fromRunId })
    .filter(({ came }) => came !== "passed_on")
    .map(({ messageId }) => messageId);
  if (said.length === 0) return Object.freeze({ state: "nothing_said" });
  const carry = database.prepare(
    `INSERT INTO run_carried_words (
      run_id, message_id, owner_id, agent_id, from_run_id, position, carried_at
    ) SELECT @runId, @messageId, @ownerId, @agentId, @fromRunId,
      1 + COALESCE((SELECT MAX(position) FROM run_carried_words WHERE run_id = @runId), 0), @now
    WHERE NOT EXISTS (
      SELECT 1 FROM run_carried_words WHERE run_id = @runId AND message_id = @messageId
    )`,
  );
  for (const messageId of said) carry.run({ ...scope, runId, messageId, fromRunId, now });
  const chosen = new Set<string>(said);
  return Object.freeze({
    state: "carried",
    waitingForOwner: job.status === "awaiting_approval",
    words: Object.freeze(
      readCarriedOwnerWords(database, { ownerId, agentId, runId }).filter(({ messageId }) =>
        chosen.has(messageId),
      ),
    ),
  });
}
