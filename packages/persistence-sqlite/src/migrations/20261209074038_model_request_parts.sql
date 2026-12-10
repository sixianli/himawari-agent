CREATE TABLE model_request_parts (
  owner_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  invocation_id TEXT NOT NULL,
  first_chunk_at TEXT,
  parts TEXT CHECK (parts IS NULL OR json_valid(parts)),
  PRIMARY KEY (owner_id, agent_id, run_id, invocation_id),
  FOREIGN KEY (owner_id, agent_id, run_id, invocation_id)
    REFERENCES model_usage_observations(owner_id, agent_id, run_id, invocation_id) ON DELETE CASCADE
) STRICT;
