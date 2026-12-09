CREATE TABLE tool_call_observations (
  owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  run_id TEXT NOT NULL CHECK (length(trim(run_id)) > 0),
  tool_call_id TEXT NOT NULL CHECK (length(trim(tool_call_id)) > 0),
  tool TEXT NOT NULL CHECK (length(trim(tool)) BETWEEN 1 AND 160),
  outcome TEXT NOT NULL CHECK (outcome IN ('succeeded', 'failed', 'not_dispatched', 'unresolved')),
  duration_ms INTEGER CHECK (duration_ms IS NULL OR (duration_ms >= 0 AND duration_ms <= 9007199254740991)),
  occurred_at TEXT NOT NULL,
  PRIMARY KEY (owner_id, agent_id, run_id, tool_call_id)
) STRICT;

CREATE INDEX tool_call_observations_time_index
  ON tool_call_observations(owner_id, agent_id, occurred_at);

CREATE TABLE run_first_text_observations (
  owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  run_id TEXT NOT NULL CHECK (length(trim(run_id)) > 0),
  first_text_at TEXT NOT NULL,
  PRIMARY KEY (owner_id, agent_id, run_id)
) STRICT;
