CREATE TABLE proactive_connections_rebuilt (
  owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  source TEXT NOT NULL CHECK (
    length(source) BETWEEN 1 AND 64 AND source GLOB '[a-z]*' AND source NOT GLOB '*[^a-z0-9_]*'
  ),
  account_key TEXT NOT NULL CHECK (
    length(account_key) BETWEEN 1 AND 64 AND account_key NOT GLOB '*[^a-z0-9_]*'
  ),
  account_ref TEXT NOT NULL REFERENCES payloads(ref) ON DELETE RESTRICT,
  token_ref TEXT NOT NULL REFERENCES payloads(ref) ON DELETE RESTRICT,
  cursor TEXT CHECK (cursor IS NULL OR length(cursor) BETWEEN 1 AND 128),
  status TEXT NOT NULL CHECK (status IN ('connected', 'needs_reconnect')),
  is_default INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0, 1)),
  connected_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (owner_id, agent_id, source, account_key)
) STRICT;

INSERT INTO proactive_connections_rebuilt (
  owner_id, agent_id, source, account_key, account_ref, token_ref, cursor, status, is_default,
  connected_at, updated_at
)
SELECT owner_id, agent_id, source, 'primary', account_ref, token_ref, cursor, status, 1,
  connected_at, updated_at
FROM proactive_connections;

DROP TABLE proactive_connections;

ALTER TABLE proactive_connections_rebuilt RENAME TO proactive_connections;

CREATE UNIQUE INDEX proactive_connections_one_default
  ON proactive_connections (owner_id, agent_id, source) WHERE is_default = 1;
