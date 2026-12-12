ALTER TABLE memory_change_batches ADD COLUMN charged_attempts INTEGER NOT NULL DEFAULT 0 CHECK (
  charged_attempts >= 0 AND charged_attempts <= 100
);

CREATE TEMP TABLE memory_change_batches_spent AS
SELECT b.id
FROM memory_change_batches b
WHERE EXISTS (
    SELECT 1 FROM model_usage_observations u
    WHERE u.owner_id = b.owner_id AND u.agent_id = b.agent_id
      AND substr(u.invocation_id, 1, length(b.id) + 1) = b.id || ':'
  )
  OR EXISTS (
    SELECT 1 FROM model_invocation_identities i
    WHERE i.owner_id = b.owner_id AND i.agent_id = b.agent_id
      AND substr(i.logical_slot, 1, length(b.id) + 1) = b.id || ':'
      AND i.status = 'settled' AND i.actual_cost_micros > 0
  );

UPDATE memory_change_batches SET charged_attempts = attempts
WHERE status = 'failed' AND id IN (SELECT id FROM memory_change_batches_spent);

UPDATE memory_cascade_requests SET batch_id = NULL, outcome = NULL, done_at = NULL
WHERE outcome = 'skipped'
  AND batch_id IN (
    SELECT id FROM memory_change_batches
    WHERE kind = 'cascade' AND status = 'gave_up'
      AND id NOT IN (SELECT id FROM memory_change_batches_spent)
  );

UPDATE memory_change_batches SET status = 'failed'
WHERE status = 'gave_up' AND undone_at IS NULL
  AND id NOT IN (SELECT id FROM memory_change_batches_spent);

DROP TABLE memory_change_batches_spent;
