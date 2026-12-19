CREATE TABLE model_usage_purposes (
  purpose TEXT PRIMARY KEY CHECK (length(purpose) BETWEEN 1 AND 64)
) STRICT;

INSERT INTO model_usage_purposes (purpose) VALUES
  ('chat'),
  ('compaction'),
  ('thread-title'),
  ('memory-capture'),
  ('memory-episode'),
  ('memory-consolidation'),
  ('mail-judgment'),
  ('action-review'),
  ('review-prereview'),
  ('rule-review'),
  ('home-urgency'),
  ('cache-keepalive'),
  ('other');

CREATE TABLE model_usage_observations_rebuilt (
  owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  run_id TEXT NOT NULL CHECK (length(trim(run_id)) > 0),
  invocation_id TEXT NOT NULL CHECK (length(trim(invocation_id)) > 0),
  purpose TEXT NOT NULL REFERENCES model_usage_purposes(purpose),
  source TEXT NOT NULL CHECK (source IN ('model-port', 'agent-stream')),
  provider TEXT NOT NULL CHECK (length(trim(provider)) > 0),
  model TEXT NOT NULL CHECK (length(trim(model)) > 0),
  input_tokens INTEGER NOT NULL CHECK (input_tokens >= 0 AND input_tokens <= 9007199254740991),
  output_tokens INTEGER NOT NULL CHECK (output_tokens >= 0 AND output_tokens <= 9007199254740991),
  cache_read_tokens INTEGER NOT NULL CHECK (
    cache_read_tokens >= 0 AND cache_read_tokens <= input_tokens
  ),
  cache_write_tokens INTEGER NOT NULL CHECK (
    cache_write_tokens >= 0 AND cache_write_tokens <= input_tokens - cache_read_tokens
  ),
  cache_reported INTEGER NOT NULL CHECK (cache_reported IN (0, 1)),
  occurred_at TEXT NOT NULL,
  cache_write_5m_tokens INTEGER CHECK (
    cache_write_5m_tokens IS NULL OR cache_write_5m_tokens >= 0
  ),
  cache_write_1h_tokens INTEGER CHECK (
    cache_write_1h_tokens IS NULL OR cache_write_1h_tokens >= 0
  ),
  PRIMARY KEY (owner_id, agent_id, run_id, invocation_id),
  CHECK (cache_reported = 1 OR (cache_read_tokens = 0 AND cache_write_tokens = 0)),
  CHECK ((cache_write_5m_tokens IS NULL) = (cache_write_1h_tokens IS NULL)),
  CHECK (
    cache_write_5m_tokens IS NULL
    OR cache_write_5m_tokens + cache_write_1h_tokens <= input_tokens - cache_read_tokens
  )
) STRICT;

INSERT INTO model_usage_observations_rebuilt (
  owner_id, agent_id, run_id, invocation_id, purpose, source, provider, model, input_tokens,
  output_tokens, cache_read_tokens, cache_write_tokens, cache_reported, occurred_at,
  cache_write_5m_tokens, cache_write_1h_tokens
)
SELECT
  owner_id, agent_id, run_id, invocation_id,
  CASE WHEN purpose = 'other' AND source = 'agent-stream' THEN 'compaction' ELSE purpose END,
  source, provider, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
  cache_reported, occurred_at, cache_write_5m_tokens, cache_write_1h_tokens
FROM model_usage_observations;

DROP TABLE model_usage_observations;

ALTER TABLE model_usage_observations_rebuilt RENAME TO model_usage_observations;

CREATE INDEX model_usage_observations_time_index
  ON model_usage_observations(owner_id, agent_id, occurred_at);
