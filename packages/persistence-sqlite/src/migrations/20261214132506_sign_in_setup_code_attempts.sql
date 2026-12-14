CREATE TABLE sign_in_setup_code_attempts (
  owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  wrong_attempts INTEGER NOT NULL CHECK (wrong_attempts >= 0),
  locked_until TEXT CHECK (locked_until IS NULL OR locked_until GLOB '????-??-??T??:??:??.???Z'),
  PRIMARY KEY (owner_id, agent_id)
) STRICT;
