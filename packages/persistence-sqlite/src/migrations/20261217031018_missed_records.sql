CREATE TABLE missed_records (
  id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 128),
  owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  run_id TEXT NOT NULL CHECK (length(run_id) BETWEEN 1 AND 256),
  record_ref TEXT NOT NULL REFERENCES payloads(ref) ON DELETE RESTRICT,
  quoted_messages INTEGER NOT NULL CHECK (quoted_messages >= 0),
  quoted_memories INTEGER NOT NULL CHECK (quoted_memories >= 0),
  created_at TEXT NOT NULL CHECK (created_at GLOB '????-??-??T??:??:??.???Z'),
  CHECK (quoted_messages + quoted_memories > 0)
) STRICT;

CREATE INDEX missed_records_recent ON missed_records (owner_id, agent_id, created_at);
CREATE INDEX missed_records_fk_record_ref ON missed_records (record_ref);
