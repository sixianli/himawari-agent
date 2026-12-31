CREATE TABLE answers_under_way (
  run_id TEXT PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE,
  owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  below INTEGER NOT NULL CHECK (below IN (0, 1)),
  started_at TEXT NOT NULL
) STRICT;

CREATE INDEX answers_under_way_owner_index ON answers_under_way(owner_id);
CREATE INDEX answers_under_way_agent_index ON answers_under_way(agent_id);

CREATE TABLE answer_places (
  message_id TEXT PRIMARY KEY REFERENCES thread_messages(id) ON DELETE CASCADE,
  owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  below INTEGER NOT NULL CHECK (below IN (0, 1)),
  started_at TEXT NOT NULL
) STRICT;

CREATE INDEX answer_places_owner_index ON answer_places(owner_id);
CREATE INDEX answer_places_agent_index ON answer_places(agent_id);
