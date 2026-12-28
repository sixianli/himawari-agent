CREATE TABLE memory_import_batches_rebuilt (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  source TEXT NOT NULL CHECK (source IN ('codex', 'assistant', 'himawari')),
  item_count INTEGER NOT NULL CHECK (item_count >= 1),
  created_at TEXT NOT NULL,
  undone_at TEXT,
  file_name TEXT CHECK (file_name IS NULL OR length(file_name) >= 1),
  source_thread_id TEXT,
  source_run_id TEXT
) STRICT;

INSERT INTO memory_import_batches_rebuilt (
  id, owner_id, agent_id, source, item_count, created_at, undone_at
)
SELECT id, owner_id, agent_id, source, item_count, created_at, undone_at
FROM memory_import_batches;

DROP TABLE memory_import_batches;

ALTER TABLE memory_import_batches_rebuilt RENAME TO memory_import_batches;

CREATE INDEX memory_import_batches_scope_index
  ON memory_import_batches(owner_id, agent_id, created_at);

CREATE INDEX memory_import_batches_source_run_index
  ON memory_import_batches(owner_id, agent_id, source_run_id)
  WHERE source_run_id IS NOT NULL;
