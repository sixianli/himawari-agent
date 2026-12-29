CREATE TABLE own_mail_reads (
  mail_id TEXT NOT NULL REFERENCES own_mails(id) ON DELETE CASCADE,
  run_id TEXT NOT NULL CHECK (length(run_id) BETWEEN 1 AND 256),
  read_at TEXT NOT NULL CHECK (read_at GLOB '????-??-??T??:??:??.???Z'),
  PRIMARY KEY (mail_id, run_id)
) STRICT;

UPDATE own_mails SET told_at = NULL
WHERE sender = 'owner' AND EXISTS (
  SELECT 1 FROM inbox_events e
  WHERE e.owner_id = own_mails.owner_id AND e.agent_id = own_mails.agent_id
    AND e.source_kind = 'own_mail_owner' AND e.source_ref = own_mails.id
    AND e.outcome = 'answered'
) AND NOT EXISTS (
  SELECT 1 FROM inbox_events e
  JOIN tool_call_observations t ON t.owner_id = e.owner_id AND t.agent_id = e.agent_id
    AND t.run_id = e.run_id
  WHERE e.owner_id = own_mails.owner_id AND e.agent_id = own_mails.agent_id
    AND e.source_kind = 'own_mail_owner' AND e.source_ref = own_mails.id
    AND e.outcome = 'answered' AND t.tool = 'mail_read' AND t.outcome = 'succeeded'
);
