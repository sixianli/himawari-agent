CREATE TABLE tool_recovery_waits (
  id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 128),
  owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  message_id TEXT NOT NULL REFERENCES thread_messages(id) ON DELETE CASCADE,
  tool TEXT NOT NULL CHECK (length(tool) BETWEEN 1 AND 256),
  content_ref TEXT NOT NULL REFERENCES payloads(ref) ON DELETE RESTRICT,
  status TEXT NOT NULL CHECK (status IN ('waiting', 'recovered', 'expired', 'cancelled')),
  expires_at TEXT NOT NULL CHECK (expires_at GLOB '????-??-??T??:??:??.???Z'),
  tries INTEGER NOT NULL DEFAULT 0 CHECK (tries >= 0),
  trying INTEGER NOT NULL DEFAULT 0 CHECK (trying IN (0, 1)),
  next_try_at TEXT NOT NULL CHECK (next_try_at GLOB '????-??-??T??:??:??.???Z'),
  told_at TEXT CHECK (told_at IS NULL OR told_at GLOB '????-??-??T??:??:??.???Z'),
  created_at TEXT NOT NULL CHECK (created_at GLOB '????-??-??T??:??:??.???Z'),
  updated_at TEXT NOT NULL CHECK (updated_at GLOB '????-??-??T??:??:??.???Z'),
  CHECK (trying = 0 OR status = 'waiting'),
  CHECK (told_at IS NULL OR status = 'recovered')
) STRICT;

CREATE INDEX tool_recovery_waits_status ON tool_recovery_waits (owner_id, agent_id, status, next_try_at);
CREATE INDEX tool_recovery_waits_fk_agent_id ON tool_recovery_waits (agent_id);
CREATE INDEX tool_recovery_waits_fk_message_id ON tool_recovery_waits (message_id);
CREATE INDEX tool_recovery_waits_fk_content_ref ON tool_recovery_waits (content_ref);
