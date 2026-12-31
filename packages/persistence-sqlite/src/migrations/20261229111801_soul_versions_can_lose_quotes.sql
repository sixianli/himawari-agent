DROP TRIGGER soul_versions_never_change;
CREATE TRIGGER soul_versions_never_change BEFORE UPDATE ON soul_versions
WHEN NOT (
  NEW.owner_id IS OLD.owner_id
  AND NEW.agent_id IS OLD.agent_id
  AND NEW.version IS OLD.version
  AND NEW.content_ref IS OLD.content_ref
  AND NEW.digest IS OLD.digest
  AND NEW.source IS OLD.source
  AND NEW.request_key IS OLD.request_key
  AND NEW.run_id IS OLD.run_id
  AND NEW.restored_from IS OLD.restored_from
  AND NEW.created_at IS OLD.created_at
)
BEGIN
  SELECT RAISE(ABORT, 'SOUL_VERSION_IMMUTABLE');
END;
