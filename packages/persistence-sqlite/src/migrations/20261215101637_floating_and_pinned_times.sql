ALTER TABLE memory_reminders ADD COLUMN floating INTEGER NOT NULL DEFAULT 0
  CHECK (floating IN (0, 1));

ALTER TABLE memory_reminders ADD COLUMN time_zone TEXT
  CHECK (
    (time_zone IS NULL AND floating = 0)
    OR (time_zone IS NOT NULL AND length(time_zone) BETWEEN 1 AND 64)
  );

CREATE INDEX memory_reminders_floating_index
  ON memory_reminders(owner_id, agent_id, status, floating);

UPDATE subthread_timers
SET schedule = json_remove(schedule, '$.timeZone')
WHERE json_extract(schedule, '$.kind') = 'daily';
