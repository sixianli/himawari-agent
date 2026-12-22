DROP INDEX action_ledger_undo_of_index;

CREATE INDEX action_ledger_undo_attempts_index
  ON action_ledger(owner_id, agent_id, undo_of)
  WHERE undo_of IS NOT NULL;

CREATE TRIGGER action_ledger_one_standing_undo BEFORE INSERT ON action_ledger
WHEN NEW.undo_of IS NOT NULL AND EXISTS (
  SELECT 1 FROM action_ledger
  WHERE owner_id = NEW.owner_id AND agent_id = NEW.agent_id AND undo_of = NEW.undo_of
    AND state IN ('asked', 'started', 'done')
)
BEGIN SELECT RAISE(ABORT, 'ACTION_LEDGER_UNDO_ALREADY_STANDS'); END;
