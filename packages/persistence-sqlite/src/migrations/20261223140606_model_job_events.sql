CREATE TABLE model_job_events (
  sequence INTEGER PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  job TEXT NOT NULL CHECK (length(job) BETWEEN 1 AND 64),
  event TEXT NOT NULL CHECK (event IN ('assigned', 'rejected')),
  model_ref TEXT NOT NULL CHECK (length(model_ref) BETWEEN 1 AND 200),
  thinking_level TEXT CHECK (thinking_level IS NULL OR length(thinking_level) BETWEEN 1 AND 16),
  occurred_at TEXT NOT NULL CHECK (length(trim(occurred_at)) > 0)
) STRICT;

CREATE INDEX model_job_events_by_job ON model_job_events (owner_id, agent_id, job, sequence);
