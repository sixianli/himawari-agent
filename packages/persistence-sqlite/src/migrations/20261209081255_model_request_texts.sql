CREATE TABLE model_request_texts (
  owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  digest TEXT NOT NULL CHECK (length(digest) = 32),
  payload_ref TEXT NOT NULL UNIQUE REFERENCES payloads(ref) ON DELETE RESTRICT,
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL CHECK (last_seen_at >= first_seen_at),
  PRIMARY KEY (owner_id, agent_id, digest)
) STRICT;

CREATE INDEX model_request_texts_last_seen_index
  ON model_request_texts(owner_id, agent_id, last_seen_at);
