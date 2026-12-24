import type {
  MakeWayInput,
  MakeWayResult,
  RunSetAsideReason,
  SetRunAsideInput,
} from "@himawari-agent/application";
import type { AgentId, OwnerId, RunId, ThreadId } from "@himawari-agent/domain";
import type Database from "better-sqlite3";
import { PROJECT_LINE_RUN_SQL } from "./sqlite-project-operations.ts";

const UNFINISHED_SQL = "NOT IN ('completed', 'failed', 'cancelled')";

export const BLOCKS_LATER_RUNS_SQL = `status ${UNFINISHED_SQL}
  AND NOT EXISTS (SELECT 1 FROM run_set_asides aside WHERE aside.run_id = earlier_run.id)`;

export const HAS_OWN_ROOM_SQL = `(
  ${PROJECT_LINE_RUN_SQL}
  OR EXISTS (SELECT 1 FROM run_set_asides aside WHERE aside.run_id = r.id)
  OR EXISTS (
    SELECT 1 FROM triggers room_trigger
    WHERE room_trigger.id = r.trigger_id AND room_trigger.source_type = 'user_message'
  )
)`;

export const HELD_IN_INBOX_SQL = `EXISTS (
  SELECT 1 FROM thread_messages held_message
  JOIN inbox_events held ON held.owner_id = held_message.owner_id
    AND held.agent_id = held_message.agent_id
    AND held.source_kind = @ownerMessageKind
    AND held.source_ref = held_message.id
  WHERE held_message.run_id = r.id AND held_message.owner_id = r.owner_id
    AND held_message.agent_id = r.agent_id AND held_message.role = 'owner'
    AND held.status IN ('queued', 'running')
)`;

const STOPPED_BY_ITSELF: ReadonlySet<RunSetAsideReason> = new Set([
  "waited_for_owner",
  "background_command",
]);

interface Scope {
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
}

export interface SetAsideLookup extends Scope {
  readonly runIds: readonly RunId[];
}

export function listSetAside(
  database: Database.Database,
  { ownerId, agentId, runIds }: SetAsideLookup,
): readonly RunId[] {
  return database
    .prepare(
      `SELECT run_id FROM run_set_asides WHERE owner_id = ? AND agent_id = ?
        AND run_id IN (SELECT value FROM json_each(?)) ORDER BY run_id`,
    )
    .pluck()
    .all(ownerId, agentId, JSON.stringify(runIds)) as RunId[];
}

export function setRunAside(database: Database.Database, input: SetRunAsideInput): boolean {
  const run = database
    .prepare(
      `SELECT thread.id AS threadId, thread.message_watermark AS watermark,
        EXISTS (SELECT 1 FROM run_set_asides aside WHERE aside.run_id = r.id) AS aside,
        head.segment_id AS segmentId, head.length AS length, head.classification AS classification
      FROM runs r JOIN threads thread ON thread.id = r.thread_id
      LEFT JOIN conversation_heads head ON head.owner_id = r.owner_id
        AND head.agent_id = r.agent_id AND head.run_id = r.id
      WHERE r.id = ? AND r.owner_id = ? AND r.agent_id = ? AND r.status ${UNFINISHED_SQL}
        AND (? = 1 OR NOT ${PROJECT_LINE_RUN_SQL})`,
    )
    .get(input.runId, input.ownerId, input.agentId, STOPPED_BY_ITSELF.has(input.reason) ? 1 : 0) as
    | {
        threadId: string;
        watermark: number;
        aside: number;
        segmentId: string | null;
        length: number | null;
        classification: string | null;
      }
    | undefined;
  if (!run) return false;
  if (run.aside === 1) return true;
  database
    .prepare(
      `INSERT INTO run_set_asides (
        run_id, owner_id, agent_id, thread_id, set_aside_at, reason, after_sequence,
        history_segment_id, history_length, history_classification
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      input.runId,
      input.ownerId,
      input.agentId,
      run.threadId,
      input.now,
      input.reason,
      run.watermark,
      run.segmentId,
      run.length,
      run.classification,
    );
  return true;
}

export function setRunsWaitingForOwnerAside(
  database: Database.Database,
  input: Scope & { readonly threadId: ThreadId; readonly now: string },
): void {
  const waiting = database
    .prepare(
      `SELECT id FROM runs WHERE owner_id = ? AND agent_id = ? AND thread_id = ?
        AND status = 'awaiting_approval'`,
    )
    .pluck()
    .all(input.ownerId, input.agentId, input.threadId) as RunId[];
  for (const runId of waiting)
    setRunAside(database, { ...input, runId, reason: "waited_for_owner" });
}

interface Waiting {
  readonly threadId: ThreadId;
  readonly beforeTurn: number;
  readonly since: string;
  readonly limitMs: number;
  readonly reason: RunSetAsideReason;
}

export function makeWay(
  database: Database.Database,
  input: MakeWayInput,
  ownerMessageKind: string,
): MakeWayResult {
  const now = Date.parse(input.now);
  const scope = { ownerId: input.ownerId, agentId: input.agentId };
  const events = input.eventsHeldBack
    ? []
    : (database
        .prepare(
          `SELECT MAX(created_at, COALESCE(not_before, created_at)) AS since,
            source_kind IN (SELECT value FROM json_each(@reminderKinds)) AS reminder
          FROM inbox_events
          WHERE owner_id = @ownerId AND agent_id = @agentId AND status = 'queued'
            AND from_owner = 0 AND (thread_id IS NULL OR thread_id = @mainThreadId)
            AND (not_before IS NULL OR not_before <= @now)`,
        )
        .all({
          ...scope,
          mainThreadId: input.mainThreadId,
          now: input.now,
          reminderKinds: JSON.stringify(input.reminderKinds),
        }) as { since: string; reminder: number }[]);
  const runs = database
    .prepare(
      `SELECT r.thread_id AS threadId, turn.turn_index AS turnIndex, r.created_at AS since,
        (SELECT source_type FROM triggers WHERE id = r.trigger_id) = 'user_message' AS fromOwner,
        EXISTS (
          SELECT 1 FROM inbox_events event WHERE event.run_id = r.id
            AND event.source_kind IN (SELECT value FROM json_each(@reminderKinds))
        ) AS reminder
      FROM runs r JOIN turns turn ON turn.run_id = r.id
      WHERE r.owner_id = @ownerId AND r.agent_id = @agentId AND r.status = 'accepted'
        AND NOT EXISTS (SELECT 1 FROM run_coordination_checkpoints c
          WHERE c.run_id = r.id AND c.phase <> 'accepted')
        AND NOT ${PROJECT_LINE_RUN_SQL}
        AND NOT ${HELD_IN_INBOX_SQL}`,
    )
    .all({
      ...scope,
      ownerMessageKind,
      reminderKinds: JSON.stringify(input.reminderKinds),
    }) as {
    threadId: ThreadId;
    turnIndex: number;
    since: string;
    fromOwner: number;
    reminder: number;
  }[];
  const waiting: Waiting[] = [
    ...events.map(({ since, reminder }) => ({
      threadId: input.mainThreadId,
      beforeTurn: Number.MAX_SAFE_INTEGER,
      since,
      limitMs: reminder ? input.reminderWaitMs : input.eventWaitMs,
      reason: reminder ? ("reminder" as const) : ("event" as const),
    })),
    ...runs.flatMap((run) =>
      run.fromOwner === 1 || run.threadId === input.mainThreadId
        ? [
            {
              threadId: run.threadId,
              beforeTurn: run.turnIndex,
              since: run.since,
              limitMs: run.fromOwner
                ? input.ownerWaitMs
                : run.reminder
                  ? input.reminderWaitMs
                  : input.eventWaitMs,
              reason: run.fromOwner
                ? ("owner_message" as const)
                : run.reminder
                  ? ("reminder" as const)
                  : ("event" as const),
            },
          ]
        : [],
    ),
  ];
  const inTheWay = database.prepare(
    `SELECT earlier_run.id AS runId, earlier_run.created_at AS createdAt
    FROM turns earlier_turn JOIN runs earlier_run ON earlier_run.id = earlier_turn.run_id
    WHERE earlier_turn.owner_id = ? AND earlier_turn.agent_id = ? AND earlier_turn.thread_id = ?
      AND earlier_turn.turn_index < ? AND earlier_run.${BLOCKS_LATER_RUNS_SQL}
    ORDER BY earlier_turn.turn_index`,
  );
  const setAside: RunId[] = [];
  let nextInMs: number | null = null;
  for (const one of waiting) {
    const blockers = inTheWay.all(input.ownerId, input.agentId, one.threadId, one.beforeTurn) as {
      runId: RunId;
      createdAt: string;
    }[];
    if (blockers.length === 0) continue;
    const since = Math.max(
      Date.parse(one.since),
      ...blockers.map(({ createdAt }) => Date.parse(createdAt)),
    );
    const left = one.limitMs - (now - since);
    if (left > 0) {
      nextInMs = nextInMs === null ? left : Math.min(nextInMs, left);
      continue;
    }
    for (const { runId } of blockers)
      if (setRunAside(database, { ...scope, runId, reason: one.reason, now: input.now }))
        setAside.push(runId);
  }
  return Object.freeze({ setAside: Object.freeze(setAside), nextInMs });
}
