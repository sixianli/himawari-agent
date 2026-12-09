CREATE TABLE model_request_shapes (
  owner_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  invocation_id TEXT NOT NULL,
  thread_id TEXT CHECK (thread_id IS NULL OR length(trim(thread_id)) > 0),
  purpose TEXT NOT NULL CHECK (length(trim(purpose)) > 0),
  shape TEXT NOT NULL CHECK (json_valid(shape)),
  compared_invocation_id TEXT CHECK (compared_invocation_id IS NULL OR length(trim(compared_invocation_id)) > 0),
  miss_cause TEXT CHECK (miss_cause IS NULL OR length(trim(miss_cause)) BETWEEN 1 AND 40),
  missed_tokens INTEGER CHECK (missed_tokens IS NULL OR (missed_tokens >= 0 AND missed_tokens <= 9007199254740991)),
  occurred_at TEXT NOT NULL,
  PRIMARY KEY (owner_id, agent_id, run_id, invocation_id),
  FOREIGN KEY (owner_id, agent_id, run_id, invocation_id)
    REFERENCES model_usage_observations(owner_id, agent_id, run_id, invocation_id) ON DELETE CASCADE
) STRICT;

CREATE INDEX model_request_shapes_thread_index
  ON model_request_shapes(owner_id, agent_id, thread_id, purpose, occurred_at);

CREATE INDEX model_request_shapes_time_index
  ON model_request_shapes(owner_id, agent_id, occurred_at);

CREATE TABLE service_release_starts (
  owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  release TEXT NOT NULL CHECK (length(trim(release)) BETWEEN 1 AND 120),
  started_at TEXT NOT NULL,
  PRIMARY KEY (owner_id, agent_id, started_at)
) STRICT;
