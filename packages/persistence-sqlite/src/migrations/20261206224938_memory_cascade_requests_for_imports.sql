DROP TRIGGER memory_change_requests_cascade;

CREATE TABLE memory_cascade_requests_rebuilt (
  id INTEGER PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  memory_id TEXT NOT NULL REFERENCES memory_records(id) ON DELETE CASCADE,
  before_revision INTEGER CHECK (before_revision IS NULL OR before_revision >= 0),
  before_content_ref TEXT CHECK (before_content_ref IS NULL OR length(before_content_ref) >= 1),
  after_revision INTEGER NOT NULL CHECK (after_revision > coalesce(before_revision, 0)),
  trashed INTEGER NOT NULL CHECK (trashed IN (0, 1)),
  requested_at TEXT NOT NULL,
  batch_id TEXT CHECK (batch_id IS NULL OR length(batch_id) BETWEEN 1 AND 128),
  outcome TEXT CHECK (outcome IS NULL OR outcome IN ('cascaded', 'skipped')),
  done_at TEXT,
  UNIQUE (memory_id, after_revision),
  CHECK ((done_at IS NULL) = (outcome IS NULL)),
  CHECK ((before_revision IS NULL) = (before_content_ref IS NULL)),
  CHECK (before_revision IS NOT NULL OR trashed = 0)
) STRICT;

INSERT INTO memory_cascade_requests_rebuilt (
  id, owner_id, agent_id, memory_id, before_revision, before_content_ref, after_revision, trashed,
  requested_at, batch_id, outcome, done_at
)
SELECT id, owner_id, agent_id, memory_id, before_revision, before_content_ref, after_revision,
  trashed, requested_at, batch_id, outcome, done_at
FROM memory_cascade_requests;

DROP TABLE memory_cascade_requests;

ALTER TABLE memory_cascade_requests_rebuilt RENAME TO memory_cascade_requests;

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
