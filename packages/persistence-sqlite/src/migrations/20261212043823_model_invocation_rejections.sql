CREATE TABLE model_invocation_rejections (
  owner_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  invocation_id TEXT NOT NULL,
  http_status INTEGER
    CHECK (http_status IS NULL OR (http_status >= 100 AND http_status <= 599 AND (http_status < 200 OR http_status >= 300))),
  rejected_at TEXT NOT NULL CHECK (length(trim(rejected_at)) > 0),
  PRIMARY KEY (owner_id, agent_id, invocation_id),
  FOREIGN KEY (owner_id, agent_id, invocation_id)
    REFERENCES model_invocation_identities(owner_id, agent_id, invocation_id) ON DELETE CASCADE
) STRICT;
