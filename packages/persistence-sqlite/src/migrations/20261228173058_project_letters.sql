CREATE TABLE project_letters (
  id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 128),
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  from_thread_id TEXT NOT NULL CHECK (length(from_thread_id) BETWEEN 1 AND 256),
  to_thread_id TEXT CHECK (length(to_thread_id) BETWEEN 1 AND 256),
  answers_id TEXT REFERENCES project_letters(id) ON DELETE CASCADE,
  content_ref TEXT NOT NULL CHECK (length(content_ref) BETWEEN 1 AND 256),
  sent_at TEXT NOT NULL CHECK (sent_at GLOB '????-??-??T??:??:??.???Z'),
  settled_at TEXT CHECK (settled_at GLOB '????-??-??T??:??:??.???Z')
) STRICT;

CREATE INDEX project_letters_project_index ON project_letters (project_id, sent_at);
