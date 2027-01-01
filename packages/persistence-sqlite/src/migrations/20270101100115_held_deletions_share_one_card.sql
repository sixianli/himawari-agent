CREATE TABLE held_file_changes_rebuilt (
  id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 128),
  owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  thread_id TEXT NOT NULL CHECK (length(thread_id) BETWEEN 1 AND 128),
  run_id TEXT NOT NULL CHECK (length(run_id) BETWEEN 1 AND 200),
  tool_call_id TEXT NOT NULL CHECK (length(tool_call_id) BETWEEN 1 AND 256),
  approval_id TEXT NOT NULL CHECK (length(approval_id) BETWEEN 1 AND 200),
  path TEXT NOT NULL CHECK (length(path) BETWEEN 1 AND 1024),
  kind TEXT NOT NULL CHECK (kind IN ('modified', 'deleted')),
  before_artifact_id TEXT CHECK (
    before_artifact_id IS NULL OR length(before_artifact_id) BETWEEN 1 AND 128
  ),
  sha256_before TEXT CHECK (sha256_before IS NULL OR length(sha256_before) = 64),
  sha256_after TEXT CHECK (sha256_after IS NULL OR length(sha256_after) = 64),
  size_bytes INTEGER CHECK (size_bytes IS NULL OR size_bytes >= 0),
  proposed_copy_ref TEXT CHECK (
    proposed_copy_ref IS NULL OR length(proposed_copy_ref) BETWEEN 1 AND 128
  ),
  state TEXT NOT NULL CHECK (
    state IN ('pending', 'applied', 'dropped', 'changed', 'replaced', 'expired')
  ),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  settled_at TEXT,
  CHECK ((state = 'pending') = (settled_at IS NULL)),
  CHECK (
    kind = 'modified' OR (sha256_after IS NULL AND size_bytes IS NULL AND proposed_copy_ref IS NULL)
  )
) STRICT;

INSERT INTO held_file_changes_rebuilt (
  id, owner_id, agent_id, thread_id, run_id, tool_call_id,
  approval_id, path, kind, before_artifact_id, sha256_before, sha256_after,
  size_bytes, proposed_copy_ref, state, created_at, expires_at, settled_at
)
SELECT
  id, owner_id, agent_id, thread_id, run_id, tool_call_id,
  approval_id, path, kind, before_artifact_id, sha256_before, sha256_after,
  size_bytes, proposed_copy_ref, state, created_at, expires_at, settled_at
FROM held_file_changes;

DROP TABLE held_file_changes;

ALTER TABLE held_file_changes_rebuilt RENAME TO held_file_changes;

CREATE INDEX held_file_changes_pending_index
  ON held_file_changes(owner_id, agent_id, state, path);

CREATE INDEX held_file_changes_approval_index
  ON held_file_changes(approval_id);
