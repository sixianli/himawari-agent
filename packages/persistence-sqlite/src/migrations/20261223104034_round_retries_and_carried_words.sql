CREATE TABLE run_retries (
  run_id TEXT PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE,
  owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  retry_of_run_id TEXT NOT NULL UNIQUE REFERENCES runs(id) ON DELETE CASCADE,
  message_id TEXT NOT NULL REFERENCES thread_messages(id) ON DELETE CASCADE,
  CHECK (run_id <> retry_of_run_id)
) STRICT;

CREATE INDEX run_retries_owner_index ON run_retries(owner_id);
CREATE INDEX run_retries_agent_index ON run_retries(agent_id);
CREATE INDEX run_retries_message_index ON run_retries(message_id);

CREATE TABLE run_carried_words (
  run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  message_id TEXT NOT NULL REFERENCES thread_messages(id) ON DELETE CASCADE,
  owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  from_run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  position INTEGER NOT NULL CHECK (position >= 1),
  carried_at TEXT NOT NULL,
  PRIMARY KEY (run_id, message_id),
  UNIQUE (run_id, position)
) STRICT;

CREATE INDEX run_carried_words_owner_index ON run_carried_words(owner_id);
CREATE INDEX run_carried_words_agent_index ON run_carried_words(agent_id);
CREATE INDEX run_carried_words_message_index ON run_carried_words(message_id);
CREATE INDEX run_carried_words_from_index ON run_carried_words(from_run_id);
