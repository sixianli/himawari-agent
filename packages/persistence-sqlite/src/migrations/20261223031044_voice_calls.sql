CREATE TABLE voice_calls (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  thread_id TEXT REFERENCES threads(id) ON DELETE SET NULL,
  asked_at TEXT NOT NULL,
  metered_micros INTEGER CHECK (metered_micros >= 0),
  ready_at TEXT,
  hourly_micros INTEGER CHECK (hourly_micros > 0),
  idle_seconds INTEGER CHECK (idle_seconds >= 0),
  ended_at TEXT,
  end_reason TEXT
) STRICT;

CREATE INDEX voice_calls_asked_index ON voice_calls(owner_id, agent_id, asked_at);
CREATE INDEX voice_calls_thread_index ON voice_calls(thread_id) WHERE thread_id IS NOT NULL;
