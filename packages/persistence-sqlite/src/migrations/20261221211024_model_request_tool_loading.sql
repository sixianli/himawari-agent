CREATE TABLE model_request_tool_loading (
  owner_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  invocation_id TEXT NOT NULL,
  opening TEXT NOT NULL CHECK (json_valid(opening)),
  deferred TEXT NOT NULL CHECK (json_valid(deferred)),
  appended INTEGER NOT NULL CHECK (appended IN (0, 1)),
  reloads INTEGER NOT NULL CHECK (reloads >= 0 AND reloads <= 9007199254740991),
  PRIMARY KEY (owner_id, agent_id, run_id, invocation_id),
  FOREIGN KEY (owner_id, agent_id, run_id, invocation_id)
    REFERENCES model_usage_observations(owner_id, agent_id, run_id, invocation_id) ON DELETE CASCADE
) STRICT;
