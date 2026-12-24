CREATE TABLE abilities (
  owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  ability_key TEXT NOT NULL CHECK (length(ability_key) BETWEEN 1 AND 300),
  fingerprint TEXT NOT NULL CHECK (length(fingerprint) BETWEEN 1 AND 128),
  seq INTEGER NOT NULL CHECK (seq >= 1),
  changed_seq INTEGER NOT NULL CHECK (changed_seq >= seq),
  first_seen_at TEXT NOT NULL CHECK (first_seen_at GLOB '????-??-??T??:??:??.???Z'),
  PRIMARY KEY (owner_id, agent_id, ability_key)
) STRICT;

CREATE TABLE owed_things (
  id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 128),
  owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('owed', 'asked', 'doing', 'done', 'dropped', 'outdated')),
  seen_seq INTEGER NOT NULL CHECK (seen_seq >= 0),
  revision INTEGER NOT NULL CHECK (revision >= 1),
  created_at TEXT NOT NULL CHECK (created_at GLOB '????-??-??T??:??:??.???Z'),
  updated_at TEXT NOT NULL CHECK (updated_at GLOB '????-??-??T??:??:??.???Z')
) STRICT;

CREATE INDEX owed_things_status ON owed_things (owner_id, agent_id, status, updated_at);

CREATE TABLE owed_changes (
  owed_id TEXT NOT NULL REFERENCES owed_things(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL CHECK (revision >= 1),
  change_key TEXT NOT NULL CHECK (length(change_key) BETWEEN 1 AND 256),
  run_id TEXT CHECK (run_id IS NULL OR length(run_id) BETWEEN 1 AND 256),
  status TEXT NOT NULL CHECK (status IN ('owed', 'asked', 'doing', 'done', 'dropped', 'outdated')),
  content_ref TEXT NOT NULL REFERENCES payloads(ref) ON DELETE RESTRICT,
  owner_message_id TEXT REFERENCES thread_messages(id) ON DELETE SET NULL,
  changed_at TEXT NOT NULL CHECK (changed_at GLOB '????-??-??T??:??:??.???Z'),
  PRIMARY KEY (owed_id, revision),
  UNIQUE (owed_id, change_key)
) STRICT;

CREATE INDEX owed_changes_key ON owed_changes (change_key);
CREATE INDEX owed_changes_fk_content_ref ON owed_changes (content_ref);
CREATE INDEX owed_changes_fk_owner_message_id ON owed_changes (owner_message_id);

CREATE TABLE owed_requests (
  owed_id TEXT NOT NULL REFERENCES owed_things(id) ON DELETE CASCADE,
  message_id TEXT NOT NULL REFERENCES thread_messages(id) ON DELETE CASCADE,
  change_key TEXT NOT NULL CHECK (length(change_key) BETWEEN 1 AND 256),
  run_id TEXT CHECK (run_id IS NULL OR length(run_id) BETWEEN 1 AND 256),
  recorded_at TEXT NOT NULL CHECK (recorded_at GLOB '????-??-??T??:??:??.???Z'),
  PRIMARY KEY (owed_id, message_id)
) STRICT;

CREATE INDEX owed_requests_fk_message_id ON owed_requests (message_id);
CREATE INDEX owed_requests_run ON owed_requests (run_id);

CREATE TABLE owed_asks (
  owed_id TEXT NOT NULL REFERENCES owed_things(id) ON DELETE CASCADE,
  ability_key TEXT NOT NULL CHECK (length(ability_key) BETWEEN 1 AND 300),
  run_id TEXT NOT NULL CHECK (length(run_id) BETWEEN 1 AND 256),
  set_id TEXT NOT NULL CHECK (length(set_id) BETWEEN 1 AND 128),
  option_id TEXT NOT NULL CHECK (length(option_id) BETWEEN 1 AND 64),
  asked_at TEXT NOT NULL CHECK (asked_at GLOB '????-??-??T??:??:??.???Z'),
  PRIMARY KEY (owed_id, ability_key)
) STRICT;

CREATE INDEX owed_asks_set ON owed_asks (set_id);
CREATE INDEX owed_asks_run ON owed_asks (run_id);

CREATE TABLE owed_reviews (
  owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  reviewed_seq INTEGER NOT NULL CHECK (reviewed_seq >= 0),
  first_reviewed_at TEXT NOT NULL CHECK (first_reviewed_at GLOB '????-??-??T??:??:??.???Z'),
  last_reviewed_at TEXT NOT NULL CHECK (last_reviewed_at GLOB '????-??-??T??:??:??.???Z'),
  PRIMARY KEY (owner_id, agent_id)
) STRICT;
