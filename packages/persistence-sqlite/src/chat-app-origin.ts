import { chatAppOfProof } from "@himawari-agent/domain";
import type Database from "better-sqlite3";

const MAXIMUM_STEPS = 32;
const PARENT_RUN_PROOF = "run:";
const REMINDER_ID_OF_RUN = "reminder:memory:reminder:";

export function chatAppOfRun(database: Database.Database, runId: string): string | null {
  const read = database.prepare(
    `SELECT t.source_proof_ref AS proof, s.opened_by_run_id AS openedBy,
       (SELECT parent.id FROM runs parent
         WHERE parent.id = substr(t.source_proof_ref, ${PARENT_RUN_PROOF.length + 1})) AS parentRun
     FROM runs r
     JOIN triggers t ON t.id = r.trigger_id
     LEFT JOIN subthreads s ON s.thread_id = r.thread_id
     WHERE r.id = ?`,
  );
  const seen = new Set<string>();
  let current: string | null = runId;
  while (current !== null && !seen.has(current) && seen.size < MAXIMUM_STEPS) {
    seen.add(current);
    const row = read.get(current) as
      | { proof: string; openedBy: string | null; parentRun: string | null }
      | undefined;
    if (!row) return null;
    const app = chatAppOfProof(row.proof);
    if (app !== undefined) return app;
    current = row.openedBy ?? (row.proof.startsWith(PARENT_RUN_PROOF) ? row.parentRun : null);
  }
  return null;
}

export function chatAppOfSubthread(database: Database.Database, threadId: string): string | null {
  const row = database
    .prepare("SELECT opened_by_run_id AS openedBy FROM subthreads WHERE thread_id = ?")
    .get(threadId) as { openedBy: string } | undefined;
  return row ? chatAppOfRun(database, row.openedBy) : null;
}

export function chatAppOfReminder(
  database: Database.Database,
  scope: { readonly ownerId: string; readonly agentId: string },
  reminderId: string,
): string | null {
  if (!reminderId.startsWith(REMINDER_ID_OF_RUN)) return null;
  const row = database
    .prepare(
      `SELECT app FROM chat_app_turns
       WHERE owner_id = ? AND agent_id = ?
         AND substr(?, 1, length(run_id) + ${REMINDER_ID_OF_RUN.length + 1})
           = '${REMINDER_ID_OF_RUN}' || run_id || ':'
       LIMIT 1`,
    )
    .get(scope.ownerId, scope.agentId, reminderId) as { app: string } | undefined;
  return row?.app ?? null;
}

export function openChatAppTurn(
  database: Database.Database,
  input: {
    readonly ownerId: string;
    readonly agentId: string;
    readonly runId: string;
    readonly app: string;
    readonly now: string;
  },
): void {
  database
    .prepare(
      `INSERT INTO chat_app_turns (run_id, owner_id, agent_id, app, closed_at, created_at)
       VALUES (?, ?, ?, ?, NULL, ?)`,
    )
    .run(input.runId, input.ownerId, input.agentId, input.app, input.now);
}
