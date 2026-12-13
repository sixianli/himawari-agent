CREATE TABLE conversation_segments (
  id TEXT PRIMARY KEY CHECK (length(trim(id)) > 0),
  owner_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  parent_segment_id TEXT REFERENCES conversation_segments(id) ON DELETE CASCADE,
  parent_length INTEGER NOT NULL CHECK (parent_length >= 0),
  created_at TEXT NOT NULL CHECK (length(trim(created_at)) > 0),
  CHECK ((parent_segment_id IS NULL AND parent_length = 0) OR (parent_segment_id IS NOT NULL AND parent_length >= 1)),
  FOREIGN KEY (owner_id, agent_id, run_id) REFERENCES runs(owner_id, agent_id, id) ON DELETE CASCADE
) STRICT;

CREATE INDEX conversation_segments_run ON conversation_segments(owner_id, agent_id, run_id);
CREATE INDEX conversation_segments_parent ON conversation_segments(parent_segment_id);

CREATE TABLE conversation_items (
  segment_id TEXT NOT NULL REFERENCES conversation_segments(id) ON DELETE CASCADE,
  position INTEGER NOT NULL CHECK (position >= 1),
  owner_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  message_run_id TEXT NOT NULL,
  purpose TEXT NOT NULL DEFAULT 'runtime_history' CHECK (purpose = 'runtime_history'),
  operation_key TEXT NOT NULL CHECK (operation_key LIKE 'message:%'),
  PRIMARY KEY (segment_id, position),
  FOREIGN KEY (owner_id, agent_id, message_run_id, purpose, operation_key)
    REFERENCES run_payload_artifacts(owner_id, agent_id, run_id, purpose, operation_key) ON DELETE CASCADE
) STRICT;

CREATE INDEX conversation_items_message ON conversation_items(owner_id, agent_id, message_run_id, purpose, operation_key);

CREATE TABLE conversation_heads (
  owner_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  segment_id TEXT NOT NULL REFERENCES conversation_segments(id) ON DELETE CASCADE,
  length INTEGER NOT NULL CHECK (length >= 0),
  classification TEXT NOT NULL CHECK (classification IN ('public', 'private', 'sensitive', 'restricted')),
  base_run_id TEXT,
  updated_at TEXT NOT NULL CHECK (length(trim(updated_at)) > 0),
  PRIMARY KEY (owner_id, agent_id, run_id),
  FOREIGN KEY (owner_id, agent_id, run_id) REFERENCES runs(owner_id, agent_id, id) ON DELETE CASCADE
) STRICT;

CREATE INDEX conversation_heads_segment ON conversation_heads(segment_id);

CREATE TABLE conversation_covered_runs (
  owner_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  covered_run_id TEXT NOT NULL CHECK (length(trim(covered_run_id)) > 0),
  PRIMARY KEY (owner_id, agent_id, run_id, covered_run_id),
  FOREIGN KEY (owner_id, agent_id, run_id) REFERENCES conversation_heads(owner_id, agent_id, run_id) ON DELETE CASCADE
) STRICT;

CREATE INDEX run_payload_artifacts_history_message
  ON run_payload_artifacts(owner_id, agent_id, purpose, operation_key);
