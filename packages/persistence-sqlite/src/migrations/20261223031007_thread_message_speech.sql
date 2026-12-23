CREATE TABLE thread_message_speech (
  message_id TEXT PRIMARY KEY REFERENCES thread_messages(id) ON DELETE CASCADE,
  owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  call_id TEXT NOT NULL,
  notes_ref TEXT REFERENCES payloads(ref) ON DELETE RESTRICT,
  cut INTEGER NOT NULL DEFAULT 0 CHECK (cut IN (0, 1)),
  recorded_at TEXT NOT NULL
) STRICT;

CREATE INDEX thread_message_speech_thread_index
  ON thread_message_speech(thread_id, owner_id, agent_id);
CREATE INDEX thread_message_speech_notes_index
  ON thread_message_speech(notes_ref) WHERE notes_ref IS NOT NULL;
