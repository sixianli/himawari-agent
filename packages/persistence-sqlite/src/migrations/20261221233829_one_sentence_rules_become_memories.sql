UPDATE rule_book_rules SET source_memory_id = NULL
WHERE source_memory_id IS NOT NULL;

DROP TRIGGER rule_book_history_no_delete;

DELETE FROM rule_book_history
WHERE rule_id IN ('quiet_hours', 'floor_important_sender')
  OR EXISTS (
    SELECT 1 FROM rule_book_rules AS rule
    WHERE rule.owner_id = rule_book_history.owner_id
      AND rule.agent_id = rule_book_history.agent_id
      AND rule.rule_id = rule_book_history.rule_id
      AND rule.rule_id LIKE 'owner:%'
      AND rule.status = 'retired'
      AND json_extract(rule.parameters, '$.type') = 'push_quiet_hours'
      AND rule.updated_at < '2026-12-01T00:00:00.000Z'
  );

DELETE FROM rule_book_rules
WHERE rule_id IN ('quiet_hours', 'floor_important_sender')
  OR (
    rule_id LIKE 'owner:%'
    AND status = 'retired'
    AND json_extract(parameters, '$.type') = 'push_quiet_hours'
    AND updated_at < '2026-12-01T00:00:00.000Z'
  );

CREATE TRIGGER rule_book_history_no_delete BEFORE DELETE ON rule_book_history
WHEN EXISTS (SELECT 1 FROM agents WHERE id = OLD.agent_id)
  AND EXISTS (SELECT 1 FROM owners WHERE id = OLD.owner_id)
BEGIN SELECT RAISE(ABORT, 'RULE_BOOK_HISTORY_IMMUTABLE'); END;

DROP TRIGGER memory_change_flags_downstream;
DROP TRIGGER memory_delete_flags_downstream;

CREATE TRIGGER memory_change_flags_downstream AFTER UPDATE ON memory_records
WHEN (
    NEW.content_ref IS NOT OLD.content_ref
    OR NEW.superseded_by IS NOT OLD.superseded_by
    OR NEW.status IS NOT OLD.status
    OR NEW.category IS NOT OLD.category
  )
  AND EXISTS (SELECT 1 FROM agents WHERE id = OLD.agent_id)
  AND EXISTS (SELECT 1 FROM owners WHERE id = OLD.owner_id)
BEGIN
  INSERT INTO memory_review_items (
    owner_id, agent_id, memory_id, upstream_memory_id, via_memory_id, reason, depth, expanded,
    status, flagged_at
  )
  SELECT DISTINCT change.owner_id, change.agent_id, change.memory_id, OLD.id, NULL,
    CASE
      WHEN NEW.category IS NOT OLD.category THEN 'memory_reclassified'
      WHEN NEW.superseded_by IS NOT OLD.superseded_by AND NEW.superseded_by IS NOT NULL
        THEN 'memory_superseded'
      WHEN NEW.superseded_by IS NOT OLD.superseded_by THEN 'memory_restored'
      WHEN NEW.status IS NOT OLD.status AND NEW.status = 'active' THEN 'memory_restored'
      WHEN NEW.status IS NOT OLD.status THEN 'memory_removed'
      ELSE 'memory_edited'
    END,
    1, 0, 'open', NEW.updated_at
  FROM memory_consolidation_change_basis AS basis
  JOIN memory_consolidation_changes AS change ON change.id = basis.change_id
  WHERE basis.memory_id = OLD.id AND change.action = 'reflect' AND change.undone_at IS NULL
    AND change.memory_id <> OLD.id
    AND change.owner_id = OLD.owner_id AND change.agent_id = OLD.agent_id
  ON CONFLICT (owner_id, agent_id, memory_id, upstream_memory_id) DO UPDATE SET
    reason = excluded.reason, via_memory_id = NULL, depth = 1, expanded = 0, truncated = 0,
    status = 'open', resolution = NULL, flagged_at = excluded.flagged_at, resolved_at = NULL;
END;

CREATE TRIGGER memory_delete_flags_downstream BEFORE DELETE ON memory_records
WHEN EXISTS (SELECT 1 FROM agents WHERE id = OLD.agent_id)
  AND EXISTS (SELECT 1 FROM owners WHERE id = OLD.owner_id)
BEGIN
  INSERT INTO memory_review_items (
    owner_id, agent_id, memory_id, upstream_memory_id, via_memory_id, reason, depth, expanded,
    status, flagged_at
  )
  SELECT DISTINCT change.owner_id, change.agent_id, change.memory_id, OLD.id, NULL,
    'memory_removed', 1, 0, 'open', strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  FROM memory_consolidation_change_basis AS basis
  JOIN memory_consolidation_changes AS change ON change.id = basis.change_id
  WHERE basis.memory_id = OLD.id AND change.action = 'reflect' AND change.undone_at IS NULL
    AND change.memory_id <> OLD.id
    AND change.owner_id = OLD.owner_id AND change.agent_id = OLD.agent_id
  ON CONFLICT (owner_id, agent_id, memory_id, upstream_memory_id) DO UPDATE SET
    reason = excluded.reason, via_memory_id = NULL, depth = 1, expanded = 0, truncated = 0,
    status = 'open', resolution = NULL, flagged_at = excluded.flagged_at, resolved_at = NULL;
END;
