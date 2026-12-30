import type { ChatDeletionSelection, RoundScope } from "@himawari-agent/application";
import type Database from "better-sqlite3";

const FINISHED = new Set(["completed", "failed", "cancelled"]);

export function readRoundScope(
  database: Database.Database,
  input: ChatDeletionSelection,
): RoundScope | undefined {
  const listed = (sql: string, values: readonly unknown[]) =>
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
  const first = chosen.find(({ id }) => id === input.messageIds[0]);
  if (first === undefined || chosen.length !== new Set(input.messageIds).size) return undefined;
  const working = new Set(
    database
      .prepare(
        `SELECT thread_id FROM subthread_timers
          WHERE owner_id = @ownerId AND agent_id = @agentId AND status IN ('active', 'paused')
        UNION SELECT thread_id FROM condition_tasks
          WHERE owner_id = @ownerId AND agent_id = @agentId AND status = 'waiting'`,
      )
      .pluck()
      .all({ ownerId: input.ownerId, agentId: input.agentId }) as string[],
  );
  const inProjects = new Set(
    database
      .prepare(
        `SELECT coordinator.thread_id FROM project_coordinators coordinator
          JOIN projects project ON project.id = coordinator.project_id
          WHERE project.owner_id = @ownerId AND project.agent_id = @agentId
        UNION SELECT line.thread_id FROM project_lines line
          JOIN project_coordinators coordinator ON coordinator.project_id = line.project_id
          JOIN projects project ON project.id = line.project_id
          WHERE project.owner_id = @ownerId AND project.agent_id = @agentId`,
      )
      .pluck()
      .all({ ownerId: input.ownerId, agentId: input.agentId }) as string[],
  );
  for (const threadId of inProjects) working.add(threadId);
  const above = new Set(
    listed(
      `WITH RECURSIVE parents (thread_id) AS (
        SELECT parent_thread_id FROM subthreads
          WHERE owner_id = @ownerId AND agent_id = @agentId
            AND thread_id IN (SELECT value FROM json_each(@values))
        UNION SELECT s.parent_thread_id FROM subthreads s JOIN parents p ON p.thread_id = s.thread_id
      ) SELECT thread_id FROM parents`,
      [...working],
    ).map((row) => (row as { thread_id: string }).thread_id),
  );
  const standing = new Set<string>();
  const runs = new Set(chosen.flatMap(({ runId }) => (runId === null ? [] : [runId])));
  const threads = new Set(
    listed(
      `SELECT id FROM threads WHERE owner_id = @ownerId AND agent_id = @agentId
        AND id IN (SELECT value FROM json_each(@values))`,
      input.skillTrials?.threadIds ?? [],
    ).map((row) => (row as { id: string }).id),
  );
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
    const tried = listed(
      `SELECT run_id AS runId, retry_of_run_id AS retriedRunId FROM run_retries
      WHERE owner_id = @ownerId AND agent_id = @agentId
        AND (run_id IN (SELECT value FROM json_each(@values))
          OR retry_of_run_id IN (SELECT value FROM json_each(@values)))`,
      [...runs],
    ) as { runId: string; retriedRunId: string }[];
    for (const { runId, retriedRunId } of tried) runs.add(runId).add(retriedRunId);
    const dispatched = listed(
      `SELECT thread_id FROM subthreads
      WHERE owner_id = @ownerId AND agent_id = @agentId
        AND (opened_by_run_id IN (SELECT value FROM json_each(@values)))`,
      [...runs],
    ) as { thread_id: string }[];
    for (const { thread_id } of dispatched)
      (working.has(thread_id) ? standing : threads).add(thread_id);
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
    const reported = listed(
      `SELECT DISTINCT event.run_id AS runId FROM skill_trials trial JOIN inbox_events event
        ON event.owner_id = trial.owner_id AND event.agent_id = trial.agent_id
          AND event.source_kind = 'skill_trial' AND event.source_ref = trial.id
      WHERE trial.owner_id = @ownerId AND trial.agent_id = @agentId AND event.run_id IS NOT NULL
        AND trial.run_id IN (SELECT value FROM json_each(@values))`,
      [...runs],
    ) as { runId: string }[];
    for (const { runId } of reported) runs.add(runId);
    const probed = listed(
      `SELECT place.id AS threadId, event.run_id AS runId
      FROM thread_messages message JOIN tool_recovery_waits wait ON wait.message_id = message.id
      LEFT JOIN trials trial ON trial.owner_id = wait.owner_id AND trial.agent_id = wait.agent_id
        AND trial.kind = 'tool-recovery' AND trial.subject_ref = wait.id
      LEFT JOIN subthreads bench ON bench.thread_id = trial.thread_id
      LEFT JOIN threads place ON place.id IN (trial.thread_id, bench.parent_thread_id)
      LEFT JOIN inbox_events event ON event.owner_id = wait.owner_id
        AND event.agent_id = wait.agent_id AND event.source_kind = 'tool_recovered'
        AND event.source_ref = wait.id
      WHERE wait.owner_id = @ownerId AND wait.agent_id = @agentId
        AND (message.id IN (SELECT value FROM json_each(@values))
          OR message.run_id IN (SELECT value FROM json_each(@values)))`,
      [...input.messageIds, ...runs],
    ) as { threadId: string | null; runId: string | null }[];
    for (const { threadId, runId } of probed) {
      if (threadId !== null) threads.add(threadId);
      if (runId !== null) runs.add(runId);
    }
    const heard = listed(
      `SELECT DISTINCT event.run_id AS runId FROM thread_messages message
      JOIN project_words words ON words.message_id = message.id
      JOIN inbox_events event ON event.owner_id = message.owner_id
        AND event.agent_id = message.agent_id AND event.source_kind = 'project_words'
        AND event.source_ref = words.id
      WHERE message.owner_id = @ownerId AND message.agent_id = @agentId
        AND event.run_id IS NOT NULL
        AND (message.id IN (SELECT value FROM json_each(@values))
          OR message.run_id IN (SELECT value FROM json_each(@values)))`,
      [...input.messageIds, ...runs],
    ) as { runId: string }[];
    for (const { runId } of heard) runs.add(runId);
    const reporting = listed(
      `SELECT e.subthread_id AS threadId, s.opened_by_run_id AS openedBy, (
          SELECT r.id FROM runs r
          WHERE r.thread_id = e.subthread_id AND r.created_at <= e.created_at
          ORDER BY r.created_at DESC, r.id DESC LIMIT 1
        ) AS reportedBy
      FROM inbox_events e JOIN subthreads s ON s.thread_id = e.subthread_id
      WHERE e.owner_id = @ownerId AND e.agent_id = @agentId
        AND e.run_id IN (SELECT value FROM json_each(@values))
        AND e.thread_id IS NOT e.subthread_id`,
      [...runs],
    ) as { threadId: string; openedBy: string; reportedBy: string | null }[];
    for (const { threadId, openedBy, reportedBy } of reporting) {
      if (threads.has(threadId) || inProjects.has(threadId)) continue;
      if (!working.has(threadId)) runs.add(openedBy);
      else if (reportedBy !== null) runs.add(reportedBy);
    }
  }
  const messages = listed(
    `SELECT id FROM thread_messages
    WHERE owner_id = @ownerId AND agent_id = @agentId
      AND (run_id IN (SELECT value FROM json_each(@values)))`,
    [...runs],
  ) as { id: string }[];
  const messageIds = new Set([...input.messageIds, ...messages.map(({ id }) => id)]);
  const removed = new Set([...threads].filter((thread) => !above.has(thread)));
  const sequences = new Map<string, number[]>([[first.threadId, []]]);
  for (const { threadId, sequence } of listed(
    `SELECT thread_id AS threadId, sequence FROM thread_messages
    WHERE owner_id = @ownerId AND agent_id = @agentId
      AND id IN (SELECT value FROM json_each(@values)) ORDER BY thread_id, sequence`,
    [...messageIds],
  ) as { threadId: string; sequence: number }[])
    if (!removed.has(threadId))
      sequences.set(threadId, [...(sequences.get(threadId) ?? []), Number(sequence)]);
  const quotedIn = listed(
    `SELECT copy.run_id AS runId, message.thread_id AS threadId, min(message.sequence) AS first
    FROM run_payload_artifacts copy LEFT JOIN thread_messages message ON message.run_id = copy.run_id
    WHERE copy.owner_id = @ownerId AND copy.agent_id = @agentId
      AND copy.purpose = 'runtime_history'
      AND copy.payload_ref IN (SELECT value FROM json_each(@values))
    GROUP BY copy.run_id, message.thread_id`,
    input.copyRefs ?? [],
  ) as { runId: string; threadId: string | null; first: number | null }[];
  const historyFrom = new Map<string, number>();
  for (const { threadId, first } of [
    ...[...sequences].map(([threadId, found]) => ({ threadId, first: Math.min(...found) })),
    ...quotedIn.flatMap(({ threadId, first }) =>
      threadId === null || first === null || removed.has(threadId) ? [] : [{ threadId, first }],
    ),
  ])
    historyFrom.set(threadId, Math.min(first, historyFrom.get(threadId) ?? first));
  const laterInThreads = listed(
    `SELECT DISTINCT message.run_id AS id FROM json_each(@values) place JOIN thread_messages message
      ON message.thread_id = place.value ->> 'threadId'
        AND message.sequence >= place.value ->> 'first'
    WHERE message.owner_id = @ownerId AND message.agent_id = @agentId
      AND message.run_id IS NOT NULL`,
    [...historyFrom].map(([threadId, from]) => ({ threadId, first: from })),
  ) as { id: string }[];
  const toldTo = listed(
    `WITH RECURSIVE told (id) AS (
      SELECT run_id FROM run_carried_words
      WHERE owner_id = @ownerId AND agent_id = @agentId
        AND message_id IN (SELECT value FROM json_each(@values))
      UNION SELECT again.run_id FROM run_retries again JOIN told ON told.id = again.retry_of_run_id
    ) SELECT id FROM told`,
    [...messageIds],
  ) as { id: string }[];
  const laterRunIds = [
    ...new Set([
      ...laterInThreads.map(({ id }) => id),
      ...quotedIn.map(({ runId }) => runId),
      ...toldTo.map(({ id }) => id),
    ]),
  ].filter((id) => !runs.has(id));
  const states = listed(
    `SELECT id, status FROM runs WHERE owner_id = @ownerId AND agent_id = @agentId
      AND id IN (SELECT value FROM json_each(@values))`,
    [...runs, ...laterRunIds],
  ) as { id: string; status: string }[];
  const unfinishedTrials = listed(
    `SELECT thread_id AS id FROM trials WHERE owner_id = @ownerId AND agent_id = @agentId
      AND draft_dropped_at IS NULL AND thread_id IN (SELECT value FROM json_each(@values))
    ORDER BY thread_id`,
    [...removed],
  ) as { id: string }[];
  const visible = database
    .prepare(
      `SELECT COUNT(DISTINCT COALESCE(run_id, id)) FROM thread_messages
      WHERE thread_id IN (SELECT value FROM json_each(?)) AND internal = 0
        AND id IN (SELECT value FROM json_each(?))`,
    )
    .pluck()
    .get(
      JSON.stringify([...new Set(chosen.map(({ threadId }) => threadId))]),
      JSON.stringify([...messageIds]),
    ) as number;
  return {
    threadId: first.threadId,
    runIds: [...runs].sort(),
    messageIds: [...messageIds].sort(),
    dispatchedThreadIds: [...removed].sort(),
    standingThreadIds: [...standing].sort(),
    sequences: sequences.get(first.threadId) ?? [],
    elsewhere: [...sequences]
      .filter(([threadId]) => threadId !== first.threadId)
      .map(([threadId, found]) => ({ threadId, sequences: found })),
    laterRunIds: laterRunIds.sort(),
    unfinishedRunIds: states
      .filter(({ status }) => !FINISHED.has(status))
      .map(({ id }) => id)
      .sort(),
    unfinishedTrialThreadIds: unfinishedTrials.map(({ id }) => id),
    roundCount: Math.max(visible, 1),
  };
}
