CREATE TABLE chat_app_connections (
  owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  app TEXT NOT NULL CHECK (length(app) BETWEEN 1 AND 32),
  status TEXT NOT NULL CHECK (length(status) BETWEEN 1 AND 32),
  state_ref TEXT NOT NULL CHECK (length(state_ref) BETWEEN 1 AND 256),
  connected_at TEXT CHECK (connected_at IS NULL OR connected_at GLOB '????-??-??T??:??:??.???Z'),
  created_at TEXT NOT NULL CHECK (created_at GLOB '????-??-??T??:??:??.???Z'),
  updated_at TEXT NOT NULL CHECK (updated_at GLOB '????-??-??T??:??:??.???Z'),
  PRIMARY KEY (owner_id, agent_id, app)
) STRICT;

CREATE TABLE chat_app_messages (
  owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  app TEXT NOT NULL CHECK (length(app) BETWEEN 1 AND 32),
  external_id TEXT NOT NULL CHECK (length(external_id) BETWEEN 1 AND 256),
  status TEXT NOT NULL CHECK (length(status) BETWEEN 1 AND 32),
  content_ref TEXT CHECK (content_ref IS NULL OR length(content_ref) BETWEEN 1 AND 256),
  message_id TEXT REFERENCES thread_messages(id) ON DELETE CASCADE,
  run_id TEXT REFERENCES runs(id) ON DELETE CASCADE,
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  received_at TEXT NOT NULL CHECK (received_at GLOB '????-??-??T??:??:??.???Z'),
  updated_at TEXT NOT NULL CHECK (updated_at GLOB '????-??-??T??:??:??.???Z'),
  PRIMARY KEY (owner_id, agent_id, app, external_id)
) STRICT;

CREATE INDEX chat_app_messages_waiting
  ON chat_app_messages (owner_id, agent_id, status, received_at);
CREATE INDEX chat_app_messages_run ON chat_app_messages (run_id);
CREATE INDEX chat_app_messages_message ON chat_app_messages (message_id);

CREATE TABLE chat_app_turns (
  run_id TEXT PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE,
  owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  app TEXT NOT NULL CHECK (length(app) BETWEEN 1 AND 32),
  closed_at TEXT CHECK (closed_at IS NULL OR closed_at GLOB '????-??-??T??:??:??.???Z'),
  created_at TEXT NOT NULL CHECK (created_at GLOB '????-??-??T??:??:??.???Z')
) STRICT;

CREATE INDEX chat_app_turns_open ON chat_app_turns (owner_id, agent_id, created_at)
  WHERE closed_at IS NULL;

CREATE TABLE chat_app_deliveries (
  run_id TEXT NOT NULL REFERENCES chat_app_turns(run_id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (length(kind) BETWEEN 1 AND 32),
  subject TEXT NOT NULL CHECK (length(subject) BETWEEN 1 AND 256),
  state TEXT NOT NULL CHECK (length(state) BETWEEN 1 AND 32),
  attempts INTEGER NOT NULL DEFAULT 1 CHECK (attempts >= 1),
  reason_code TEXT CHECK (reason_code IS NULL OR length(reason_code) BETWEEN 1 AND 64),
  created_at TEXT NOT NULL CHECK (created_at GLOB '????-??-??T??:??:??.???Z'),
  updated_at TEXT NOT NULL CHECK (updated_at GLOB '????-??-??T??:??:??.???Z'),
  PRIMARY KEY (run_id, kind, subject)
) STRICT;

CREATE INDEX chat_app_deliveries_subject ON chat_app_deliveries (subject);

ALTER TABLE inbox_events ADD COLUMN chat_app TEXT
  CHECK (chat_app IS NULL OR length(chat_app) BETWEEN 1 AND 32);
