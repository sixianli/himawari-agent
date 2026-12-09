ALTER TABLE memory_change_batches ADD COLUMN source_thread_id TEXT CHECK (
  source_thread_id IS NULL OR length(source_thread_id) BETWEEN 1 AND 256
);

ALTER TABLE memory_change_batches ADD COLUMN source_run_id TEXT CHECK (
  source_run_id IS NULL OR length(source_run_id) BETWEEN 1 AND 256
);

CREATE INDEX memory_change_batches_source_run_index
  ON memory_change_batches(owner_id, agent_id, source_run_id)
  WHERE source_run_id IS NOT NULL;
