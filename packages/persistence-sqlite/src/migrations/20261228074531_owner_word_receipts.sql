CREATE TABLE owner_word_receipts (
  message_id TEXT PRIMARY KEY REFERENCES thread_messages(id) ON DELETE CASCADE,
  owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  job_run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  meant TEXT NOT NULL,
  said_at TEXT NOT NULL,
  decided_at TEXT NOT NULL,
  held_at TEXT,
  heard_at TEXT,
  taken_from_run_id TEXT REFERENCES runs(id) ON DELETE SET NULL
) STRICT;

CREATE INDEX owner_word_receipts_owner_index ON owner_word_receipts(owner_id);
CREATE INDEX owner_word_receipts_agent_index ON owner_word_receipts(agent_id);
CREATE INDEX owner_word_receipts_job_index ON owner_word_receipts(job_run_id);
CREATE INDEX owner_word_receipts_taken_index ON owner_word_receipts(taken_from_run_id);

ALTER TABLE run_retries ADD COLUMN moved_to TEXT CHECK (moved_to IN ('own', 'job_done'));
ALTER TABLE run_retries ADD COLUMN about_run_id TEXT REFERENCES runs(id) ON DELETE SET NULL;
CREATE INDEX run_retries_about_index ON run_retries(about_run_id);
