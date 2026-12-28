CREATE TABLE owner_word_receipts (
  message_id TEXT PRIMARY KEY REFERENCES thread_messages(id) ON DELETE CASCADE,
  owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  job_run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  meant TEXT NOT NULL,
  said_at TEXT NOT NULL,
  decided_at TEXT NOT NULL,
  held_at TEXT,
  heard_at TEXT
) STRICT;

CREATE INDEX owner_word_receipts_owner_index ON owner_word_receipts(owner_id);
CREATE INDEX owner_word_receipts_agent_index ON owner_word_receipts(agent_id);
CREATE INDEX owner_word_receipts_job_index ON owner_word_receipts(job_run_id);
