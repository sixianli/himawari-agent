CREATE TABLE memory_change_batch_kinds (
  kind TEXT PRIMARY KEY CHECK (length(kind) BETWEEN 1 AND 40)
) STRICT;

INSERT INTO memory_change_batch_kinds (kind) VALUES ('dream');

CREATE TABLE memory_change_batches (
  id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 128),
  owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  kind TEXT NOT NULL REFERENCES memory_change_batch_kinds(kind),
  status TEXT NOT NULL CHECK (status IN ('running', 'completed', 'failed', 'gave_up')),
  attempts INTEGER NOT NULL CHECK (attempts >= 1 AND attempts <= 100),
  source_through_at TEXT CHECK (
    source_through_at IS NULL OR source_through_at GLOB '????-??-??T??:??:??.???Z'
  ),
  source_through_message_id TEXT CHECK (
    source_through_message_id IS NULL OR length(source_through_message_id) BETWEEN 1 AND 256
  ),
  output_ref TEXT CHECK (output_ref IS NULL OR length(output_ref) BETWEEN 1 AND 400),
  error_code TEXT CHECK (error_code IS NULL OR length(error_code) BETWEEN 1 AND 128),
  started_at TEXT NOT NULL CHECK (started_at GLOB '????-??-??T??:??:??.???Z'),
  finished_at TEXT CHECK (finished_at IS NULL OR finished_at GLOB '????-??-??T??:??:??.???Z'),
  undone_at TEXT CHECK (undone_at IS NULL OR undone_at GLOB '????-??-??T??:??:??.???Z'),
  CHECK ((source_through_at IS NULL) = (source_through_message_id IS NULL))
) STRICT;

CREATE INDEX memory_change_batches_position_index
  ON memory_change_batches(owner_id, agent_id, kind, status, source_through_at);

CREATE TABLE memory_change_batch_items (
  batch_id TEXT NOT NULL REFERENCES memory_change_batches(id) ON DELETE CASCADE,
  ordinal INTEGER NOT NULL CHECK (ordinal >= 0 AND ordinal < 10000),
  memory_id TEXT NOT NULL REFERENCES memory_records(id) ON DELETE CASCADE,
  action TEXT NOT NULL CHECK (action IN ('created', 'updated', 'trashed')),
  before_revision INTEGER CHECK (before_revision IS NULL OR before_revision >= 1),
  before_content_ref TEXT CHECK (
    before_content_ref IS NULL OR length(before_content_ref) BETWEEN 1 AND 400
  ),
  before_stance TEXT,
  after_revision INTEGER NOT NULL CHECK (after_revision >= 1),
  undone_revision INTEGER CHECK (undone_revision IS NULL OR undone_revision > after_revision),
  PRIMARY KEY (batch_id, ordinal),
  CHECK ((action = 'created') = (before_revision IS NULL)),
  CHECK (action <> 'updated' OR before_content_ref IS NOT NULL)
) STRICT;

CREATE INDEX memory_change_batch_items_memory_index ON memory_change_batch_items(memory_id);
