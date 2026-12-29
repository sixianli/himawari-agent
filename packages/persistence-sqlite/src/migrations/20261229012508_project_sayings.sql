CREATE TABLE project_sayings (
  message_id TEXT PRIMARY KEY REFERENCES thread_messages(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL CHECK (created_at GLOB '????-??-??T??:??:??.???Z')
) STRICT;

CREATE INDEX project_sayings_project_index ON project_sayings (project_id);
