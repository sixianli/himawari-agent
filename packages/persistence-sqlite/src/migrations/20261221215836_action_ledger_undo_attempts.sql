DROP INDEX action_ledger_undo_of_index;

CREATE UNIQUE INDEX action_ledger_undo_of_index
  ON action_ledger(owner_id, agent_id, undo_of)
  WHERE undo_of IS NOT NULL AND state IN ('asked', 'started', 'done');

CREATE INDEX action_ledger_undo_attempts_index
  ON action_ledger(owner_id, agent_id, undo_of)
  WHERE undo_of IS NOT NULL;
