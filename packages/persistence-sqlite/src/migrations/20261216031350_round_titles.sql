CREATE TABLE round_titles (
  run_id TEXT PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE,
  owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  title_ref TEXT NOT NULL CHECK (length(title_ref) BETWEEN 1 AND 256),
  created_at TEXT NOT NULL CHECK (created_at GLOB '????-??-??T??:??:??.???Z')
) STRICT;

CREATE INDEX round_titles_owner ON round_titles (owner_id);
CREATE INDEX round_titles_agent ON round_titles (agent_id);
CREATE INDEX round_titles_thread ON round_titles (thread_id);
