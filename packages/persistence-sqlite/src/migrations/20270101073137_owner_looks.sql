CREATE TABLE owner_looks (
  owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  look_id TEXT NOT NULL CHECK (length(look_id) BETWEEN 1 AND 64),
  chosen_at TEXT NOT NULL CHECK (chosen_at GLOB '????-??-??T??:??:??.???Z'),
  PRIMARY KEY (owner_id, agent_id)
) STRICT;

CREATE INDEX owner_looks_fk_agent_id ON owner_looks (agent_id);
