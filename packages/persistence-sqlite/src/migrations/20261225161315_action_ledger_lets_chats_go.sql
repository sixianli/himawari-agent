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
  AND NEW.undo IS OLD.undo
  AND NEW.undo_of IS OLD.undo_of
  AND NEW.created_at IS OLD.created_at
  AND (
    (
      NEW.state IS OLD.state
      AND NEW.basis IS OLD.basis
      AND NEW.basis_ref IS OLD.basis_ref
      AND NEW.error_code IS OLD.error_code
      AND NEW.started_at IS OLD.started_at
      AND NEW.settled_at IS OLD.settled_at
      AND NEW.hold_until IS OLD.hold_until
      AND EXISTS (
        SELECT 1 FROM chat_deletion_rounds round
        WHERE round.owner_id = OLD.owner_id AND round.agent_id = OLD.agent_id
          AND round.run_id = OLD.run_id
      )
    )
    OR (OLD.state = 'asked' AND NEW.state = 'started' AND OLD.hold_until IS NULL
      AND NEW.detail IS OLD.detail AND NEW.title IS OLD.title AND NEW.preview IS OLD.preview
      AND NEW.reason IS OLD.reason)
    OR (
      NEW.detail IS OLD.detail
      AND NEW.reason IS OLD.reason
      AND NEW.basis IS OLD.basis
      AND NEW.basis_ref IS OLD.basis_ref
      AND NEW.started_at IS OLD.started_at
      AND NEW.hold_until IS OLD.hold_until
      AND (
        (OLD.state = 'started' AND NEW.state IN ('done', 'not_done', 'unknown')
          AND NEW.title IS OLD.title AND NEW.preview IS OLD.preview)
        OR (OLD.state = 'unknown' AND NEW.state IN ('done', 'not_done'))
      )
    )
  )
)
BEGIN SELECT RAISE(ABORT, 'ACTION_LEDGER_APPEND_ONLY'); END;
