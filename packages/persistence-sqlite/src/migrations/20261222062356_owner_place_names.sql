CREATE TABLE owner_place_names (
  owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  latitude REAL NOT NULL CHECK (latitude BETWEEN -90 AND 90),
  longitude REAL NOT NULL CHECK (longitude BETWEEN -180 AND 180),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 128),
  named_at TEXT NOT NULL,
  PRIMARY KEY (owner_id, agent_id, latitude, longitude)
) STRICT;
