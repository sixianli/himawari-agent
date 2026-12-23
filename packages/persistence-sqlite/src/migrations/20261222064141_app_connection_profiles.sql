CREATE TABLE app_connection_profiles (
  owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 64 AND name GLOB '[a-z]*' AND name NOT GLOB '*[^a-z0-9_]*'),
  can_change INTEGER CHECK (can_change IN (0, 1)),
  mark_light TEXT CHECK (length(mark_light) BETWEEN 1 AND 180000),
  mark_dark TEXT CHECK (length(mark_dark) BETWEEN 1 AND 180000),
  read_at TEXT NOT NULL CHECK (read_at GLOB '????-??-??T??:??:??.???Z'),
  PRIMARY KEY (owner_id, agent_id, name)
) STRICT;
