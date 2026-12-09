ALTER TABLE action_ledger ADD COLUMN undo_of TEXT
  CHECK (undo_of IS NULL OR length(undo_of) BETWEEN 1 AND 200);

DROP TRIGGER action_ledger_only_moves_forward;

CREATE TRIGGER action_ledger_only_moves_forward BEFORE UPDATE ON action_ledger
WHEN NOT (
  NEW.id IS OLD.id
  AND NEW.owner_id IS OLD.owner_id
  AND NEW.agent_id IS OLD.agent_id
  AND NEW.run_id IS OLD.run_id
  AND NEW.tool_call_id IS OLD.tool_call_id
  AND NEW.step IS OLD.step
  AND NEW.thread_id IS OLD.thread_id
  AND NEW.tool IS OLD.tool
  AND NEW.capability_ref IS OLD.capability_ref
  AND NEW.detail IS OLD.detail
  AND NEW.title IS OLD.title
  AND NEW.preview IS OLD.preview
  AND NEW.undo IS OLD.undo
  AND NEW.undo_of IS OLD.undo_of
  AND NEW.created_at IS OLD.created_at
  AND (
    (OLD.state = 'asked' AND NEW.state = 'started' AND OLD.hold_until IS NULL)
    OR (
      OLD.state = 'started'
      AND NEW.state IN ('done', 'not_done', 'unknown')
      AND NEW.basis IS OLD.basis
      AND NEW.basis_ref IS OLD.basis_ref
      AND NEW.started_at IS OLD.started_at
      AND NEW.hold_until IS OLD.hold_until
    )
  )
)
BEGIN SELECT RAISE(ABORT, 'ACTION_LEDGER_APPEND_ONLY'); END;

CREATE UNIQUE INDEX action_ledger_undo_of_index
  ON action_ledger(owner_id, agent_id, undo_of)
  WHERE undo_of IS NOT NULL;
