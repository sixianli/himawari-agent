INSERT INTO memory_change_batch_kinds (kind) VALUES ('cascade');

CREATE TABLE memory_cascade_requests (
  id INTEGER PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  memory_id TEXT NOT NULL REFERENCES memory_records(id) ON DELETE CASCADE,
  before_revision INTEGER NOT NULL CHECK (before_revision >= 1),
  before_content_ref TEXT NOT NULL CHECK (length(before_content_ref) BETWEEN 1 AND 400),
  after_revision INTEGER NOT NULL CHECK (after_revision > before_revision),
  trashed INTEGER NOT NULL CHECK (trashed IN (0, 1)),
  requested_at TEXT NOT NULL,
  batch_id TEXT CHECK (batch_id IS NULL OR length(batch_id) BETWEEN 1 AND 128),
  outcome TEXT CHECK (outcome IS NULL OR outcome IN ('cascaded', 'skipped')),
  done_at TEXT,
  UNIQUE (memory_id, after_revision),
  CHECK ((done_at IS NULL) = (outcome IS NULL))
) STRICT;

CREATE INDEX memory_cascade_requests_pending_index
  ON memory_cascade_requests(owner_id, agent_id, id) WHERE done_at IS NULL;

CREATE TRIGGER memory_change_requests_cascade AFTER UPDATE ON memory_records
WHEN OLD.status = 'active'
  AND OLD.category IS NOT 'rule'
  AND NEW.status IN ('active', 'trashed')
  AND NEW.revision > OLD.revision
  AND (
    NEW.content_ref IS NOT OLD.content_ref
    OR (NEW.status IS NOT OLD.status AND NEW.status = 'trashed')
  )
  AND EXISTS (SELECT 1 FROM agents WHERE id = OLD.agent_id)
  AND EXISTS (SELECT 1 FROM owners WHERE id = OLD.owner_id)
BEGIN
  INSERT INTO memory_cascade_requests (
    owner_id, agent_id, memory_id, before_revision, before_content_ref, after_revision, trashed,
    requested_at
  )
  VALUES (
    OLD.owner_id, OLD.agent_id, OLD.id, OLD.revision, OLD.content_ref, NEW.revision,
    CASE WHEN NEW.status = 'trashed' THEN 1 ELSE 0 END, NEW.updated_at
  )
  ON CONFLICT (memory_id, after_revision) DO NOTHING;
END;

CREATE TABLE memory_change_flag_kinds (
  flag TEXT PRIMARY KEY CHECK (length(flag) BETWEEN 1 AND 40)
) STRICT;

INSERT INTO memory_change_flag_kinds (flag) VALUES ('stale'), ('unsure');

CREATE TABLE memory_change_batch_flags (
  batch_id TEXT NOT NULL REFERENCES memory_change_batches(id) ON DELETE CASCADE,
  memory_id TEXT NOT NULL REFERENCES memory_records(id) ON DELETE CASCADE,
  flag TEXT NOT NULL REFERENCES memory_change_flag_kinds(flag),
  flagged_at TEXT NOT NULL,
  PRIMARY KEY (batch_id, memory_id)
) STRICT;

CREATE INDEX memory_change_batch_flags_memory_index ON memory_change_batch_flags(memory_id);
