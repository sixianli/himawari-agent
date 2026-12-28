import type Database from "better-sqlite3";

export const HANDOVER_PAUSE_SQL = `r.status='running' AND c.phase='runtime_running'
  AND c.terminal_status IS NULL AND c.context_ref IS NOT NULL
  AND c.handover_pause_json IS NOT NULL
  AND json_extract(c.handover_pause_json,'$.traceEventId')=c.last_trace_event_id
  AND EXISTS (SELECT 1 FROM run_payload_artifacts a
    JOIN payloads p ON p.ref=a.payload_ref AND p.owner_id=a.owner_id AND p.agent_id=a.agent_id
      AND p.lifecycle_state='active' AND p.content_type='application/json'
    WHERE a.owner_id=r.owner_id AND a.agent_id=r.agent_id AND a.run_id=r.id AND a.purpose='trace'
      AND a.operation_key='runtime-continuation:' || json_extract(c.handover_pause_json,'$.continuationRef')
      AND a.payload_ref=json_extract(c.handover_pause_json,'$.continuationRef'))`;

export function hasHandoverPause(
  db: Database.Database,
  ownerId: string,
  agentId: string,
  runId: string,
): boolean {
  return Boolean(
    db
      .prepare(`SELECT 1 FROM runs r JOIN run_coordination_checkpoints c
    ON c.run_id=r.id AND c.owner_id=r.owner_id AND c.agent_id=r.agent_id
    WHERE r.id=? AND r.owner_id=? AND r.agent_id=? AND (${HANDOVER_PAUSE_SQL})`)
      .get(runId, ownerId, agentId),
  );
}
