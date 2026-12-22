CREATE TABLE cache_keepalive_states (
  owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  model_ref TEXT NOT NULL CHECK (length(trim(model_ref)) > 0),
  provider TEXT NOT NULL CHECK (length(trim(provider)) > 0),
  model TEXT NOT NULL CHECK (length(trim(model)) > 0),
  payload_ref TEXT REFERENCES payloads(ref) ON DELETE RESTRICT,
  retention_ms INTEGER NOT NULL CHECK (retention_ms > 0),
  prompt_tokens INTEGER NOT NULL CHECK (prompt_tokens > 0),
  sent_at TEXT NOT NULL CHECK (length(trim(sent_at)) > 0),
  next_at TEXT NOT NULL CHECK (length(trim(next_at)) > 0),
  rewrite_cost_micros INTEGER NOT NULL CHECK (rewrite_cost_micros >= 0),
  spent_micros INTEGER NOT NULL DEFAULT 0 CHECK (spent_micros >= 0),
  warm_count INTEGER NOT NULL DEFAULT 0 CHECK (warm_count >= 0),
  stopped_at TEXT,
  stop_reason TEXT,
  CHECK ((stopped_at IS NULL) = (stop_reason IS NULL)),
  CHECK ((stopped_at IS NULL) = (payload_ref IS NOT NULL)),
  PRIMARY KEY (owner_id, agent_id, thread_id)
) STRICT;

CREATE INDEX cache_keepalive_states_next
  ON cache_keepalive_states(owner_id, agent_id, next_at) WHERE stopped_at IS NULL;
CREATE INDEX cache_keepalive_states_fk_thread_id ON cache_keepalive_states(thread_id);
CREATE INDEX cache_keepalive_states_fk_payload_ref ON cache_keepalive_states(payload_ref);
