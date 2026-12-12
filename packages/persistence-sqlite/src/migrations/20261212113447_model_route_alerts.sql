CREATE TABLE model_route_alerts (
  owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  state TEXT NOT NULL CHECK (state IN ('down', 'up')),
  since TEXT NOT NULL CHECK (length(trim(since)) > 0),
  http_status INTEGER
    CHECK (http_status IS NULL OR (http_status >= 100 AND http_status <= 599)),
  notified_at TEXT NOT NULL CHECK (length(trim(notified_at)) > 0),
  PRIMARY KEY (owner_id, agent_id)
) STRICT;

CREATE INDEX model_invocation_identities_settled
  ON model_invocation_identities(owner_id, agent_id, status, settled_at);
