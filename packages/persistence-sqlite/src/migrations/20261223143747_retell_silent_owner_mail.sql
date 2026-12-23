UPDATE own_mails SET told_at = NULL
WHERE sender = 'owner' AND EXISTS (
  SELECT 1 FROM inbox_events e
  WHERE e.owner_id = own_mails.owner_id AND e.agent_id = own_mails.agent_id
    AND e.source_kind = 'own_mail_owner' AND e.source_ref = own_mails.id
    AND e.outcome = 'silent'
);
