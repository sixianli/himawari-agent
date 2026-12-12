CREATE TABLE perception_uses (
  owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  tool_call_id TEXT NOT NULL CHECK (length(tool_call_id) BETWEEN 1 AND 300),
  sense TEXT NOT NULL CHECK (length(sense) BETWEEN 1 AND 40),
  used_at_ms INTEGER NOT NULL CHECK (used_at_ms >= 0),
  PRIMARY KEY (owner_id, agent_id, run_id, tool_call_id, sense)
) STRICT;

CREATE INDEX perception_uses_sense_time
  ON perception_uses(owner_id, agent_id, sense, used_at_ms);
CREATE INDEX perception_uses_run ON perception_uses(run_id);
