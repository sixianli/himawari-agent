ALTER TABLE memory_reminders ADD COLUMN created_by TEXT NOT NULL DEFAULT 'owner' CHECK (
  created_by IN ('owner', 'self')
);

UPDATE memory_reminders SET created_by = 'self'
WHERE EXISTS (
  SELECT 1 FROM runs r
  JOIN triggers t ON t.id = r.trigger_id AND t.owner_id = r.owner_id AND t.agent_id = r.agent_id
  WHERE r.owner_id = memory_reminders.owner_id AND r.agent_id = memory_reminders.agent_id
    AND t.source_type != 'user_message'
    AND substr(memory_reminders.id, 1, length('reminder:memory:reminder:' || r.id || ':'))
      = 'reminder:memory:reminder:' || r.id || ':'
);
