DROP TRIGGER owner_skill_versions_never_change;
CREATE TRIGGER owner_skill_versions_never_change BEFORE UPDATE ON owner_skill_versions
WHEN NOT (
  NEW.skill_id IS OLD.skill_id
  AND NEW.version IS OLD.version
  AND NEW.content_ref IS OLD.content_ref
  AND NEW.digest IS OLD.digest
  AND NEW.source IS OLD.source
  AND NEW.run_id IS OLD.run_id
  AND NEW.tool_call_id IS OLD.tool_call_id
  AND NEW.created_at IS OLD.created_at
)
BEGIN
  SELECT RAISE(ABORT, 'OWNER_SKILL_VERSION_IMMUTABLE');
END;
