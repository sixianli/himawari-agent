CREATE TABLE made_looks (
  id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 64),
  owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  drawn_ref TEXT NOT NULL REFERENCES payloads(ref) ON DELETE RESTRICT,
  place_json TEXT NOT NULL CHECK (json_valid(place_json)),
  made_at TEXT NOT NULL CHECK (made_at GLOB '????-??-??T??:??:??.???Z'),
  kept_at TEXT CHECK (kept_at IS NULL OR kept_at GLOB '????-??-??T??:??:??.???Z')
) STRICT;

CREATE INDEX made_looks_by_time ON made_looks (owner_id, agent_id, made_at);
CREATE INDEX made_looks_fk_agent_id ON made_looks (agent_id);
CREATE INDEX made_looks_fk_drawn_ref ON made_looks (drawn_ref);

CREATE TABLE made_look_pictures (
  look_id TEXT NOT NULL REFERENCES made_looks(id) ON DELETE CASCADE,
  picture TEXT NOT NULL CHECK (length(picture) BETWEEN 1 AND 32),
  digest TEXT NOT NULL CHECK (length(digest) = 64),
  content_ref TEXT NOT NULL REFERENCES payloads(ref) ON DELETE RESTRICT,
  PRIMARY KEY (look_id, picture)
) STRICT;

CREATE INDEX made_look_pictures_fk_content_ref ON made_look_pictures (content_ref);

CREATE TABLE picture_drawings (
  id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 128),
  owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  drawn_at TEXT NOT NULL CHECK (drawn_at GLOB '????-??-??T??:??:??.???Z'),
  model TEXT NOT NULL CHECK (length(model) BETWEEN 1 AND 256),
  cost_micros INTEGER NOT NULL CHECK (cost_micros >= 0),
  confirmed INTEGER NOT NULL CHECK (confirmed IN (0, 1))
) STRICT;

CREATE INDEX picture_drawings_by_time ON picture_drawings (owner_id, agent_id, drawn_at);
CREATE INDEX picture_drawings_fk_agent_id ON picture_drawings (agent_id);
