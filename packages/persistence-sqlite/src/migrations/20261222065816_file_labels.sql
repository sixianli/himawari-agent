CREATE TABLE file_labels (
  artifact_id TEXT PRIMARY KEY REFERENCES thread_artifacts(id) ON DELETE CASCADE,
  owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  title_ref TEXT CHECK (title_ref IS NULL OR length(title_ref) BETWEEN 1 AND 256),
  role TEXT NOT NULL CHECK (role IN ('result', 'working')),
  created_at TEXT NOT NULL CHECK (created_at GLOB '????-??-??T??:??:??.???Z')
) STRICT;

CREATE INDEX file_labels_owner ON file_labels (owner_id);
CREATE INDEX file_labels_agent ON file_labels (agent_id);
CREATE INDEX file_labels_run ON file_labels (run_id);
