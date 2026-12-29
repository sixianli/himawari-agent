CREATE TABLE phone_calls (
  id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 128),
  owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  thread_id TEXT REFERENCES threads(id) ON DELETE SET NULL,
  direction TEXT NOT NULL CHECK (length(direction) BETWEEN 1 AND 32),
  content_ref TEXT NOT NULL REFERENCES payloads(ref) ON DELETE RESTRICT,
  tries INTEGER NOT NULL CHECK (tries >= 0),
  tries_allowed INTEGER NOT NULL CHECK (tries_allowed BETWEEN 1 AND 100),
  yen_hundredths INTEGER NOT NULL CHECK (yen_hundredths >= 0),
  held_yen_hundredths INTEGER NOT NULL CHECK (held_yen_hundredths >= 0),
  call_at TEXT CHECK (call_at IS NULL OR call_at GLOB '????-??-??T??:??:??.???Z'),
  calling_since TEXT CHECK (calling_since IS NULL OR calling_since GLOB '????-??-??T??:??:??.???Z'),
  ended_at TEXT CHECK (ended_at IS NULL OR ended_at GLOB '????-??-??T??:??:??.???Z'),
  told_at TEXT CHECK (told_at IS NULL OR told_at GLOB '????-??-??T??:??:??.???Z'),
  created_at TEXT NOT NULL CHECK (created_at GLOB '????-??-??T??:??:??.???Z'),
  CHECK ((call_at IS NOT NULL) + (calling_since IS NOT NULL) + (ended_at IS NOT NULL) = 1)
) STRICT;

CREATE INDEX phone_calls_recent ON phone_calls (owner_id, agent_id, created_at, id);
CREATE INDEX phone_calls_due ON phone_calls (owner_id, agent_id, call_at) WHERE call_at IS NOT NULL;
CREATE INDEX phone_calls_running ON phone_calls (owner_id, agent_id) WHERE calling_since IS NOT NULL;
CREATE INDEX phone_calls_untold ON phone_calls (owner_id, agent_id, ended_at)
  WHERE ended_at IS NOT NULL AND told_at IS NULL;
CREATE INDEX phone_calls_fk_agent_id ON phone_calls (agent_id);
CREATE INDEX phone_calls_fk_thread_id ON phone_calls (thread_id);
CREATE INDEX phone_calls_fk_content_ref ON phone_calls (content_ref);

CREATE TABLE phone_shops_refusing_ai (
  owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  number TEXT NOT NULL CHECK (length(number) BETWEEN 3 AND 32),
  shop TEXT NOT NULL CHECK (length(shop) BETWEEN 1 AND 240),
  refused_at TEXT NOT NULL CHECK (refused_at GLOB '????-??-??T??:??:??.???Z'),
  PRIMARY KEY (owner_id, agent_id, number)
) STRICT;

CREATE INDEX phone_shops_refusing_ai_fk_agent_id ON phone_shops_refusing_ai (agent_id);

CREATE TABLE phone_settings (
  owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  paused_at TEXT CHECK (paused_at IS NULL OR paused_at GLOB '????-??-??T??:??:??.???Z'),
  most_yen_a_month INTEGER CHECK (most_yen_a_month IS NULL OR most_yen_a_month >= 0),
  PRIMARY KEY (owner_id, agent_id)
) STRICT;

CREATE INDEX phone_settings_fk_agent_id ON phone_settings (agent_id);
