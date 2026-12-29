CREATE TABLE model_unavailability (
  owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  model_ref TEXT NOT NULL CHECK (length(model_ref) BETWEEN 1 AND 200),
  provider TEXT NOT NULL CHECK (length(provider) BETWEEN 1 AND 128),
  reason TEXT NOT NULL CHECK (reason IN ('key_rejected', 'quota_exceeded', 'refused', 'gone')),
  http_status INTEGER NOT NULL CHECK (http_status BETWEEN 400 AND 499),
  detail TEXT NOT NULL CHECK (length(detail) <= 400),
  found_at TEXT NOT NULL CHECK (length(trim(found_at)) > 0),
  checked_at TEXT NOT NULL CHECK (length(trim(checked_at)) > 0),
  PRIMARY KEY (owner_id, agent_id, model_ref)
) STRICT;
