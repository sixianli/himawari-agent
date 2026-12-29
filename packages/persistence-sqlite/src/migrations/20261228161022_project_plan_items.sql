CREATE TABLE project_planned_waits (
  planned_id TEXT NOT NULL REFERENCES project_planned_lines(id) ON DELETE CASCADE,
  after_thread_id TEXT NOT NULL CHECK (length(after_thread_id) BETWEEN 1 AND 256),
  PRIMARY KEY (planned_id, after_thread_id)
) STRICT;

INSERT INTO project_planned_waits (planned_id, after_thread_id)
  SELECT id, after_thread_id FROM project_planned_lines;

CREATE TABLE project_drops (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  subject TEXT NOT NULL CHECK (length(subject) BETWEEN 1 AND 256),
  dropped_at TEXT NOT NULL CHECK (dropped_at GLOB '????-??-??T??:??:??.???Z'),
  PRIMARY KEY (project_id, subject)
) STRICT;

CREATE TABLE project_notes (
  id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 128),
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  content_ref TEXT NOT NULL CHECK (length(content_ref) BETWEEN 1 AND 256),
  noted_at TEXT NOT NULL CHECK (noted_at GLOB '????-??-??T??:??:??.???Z')
) STRICT;

CREATE INDEX project_notes_project_index ON project_notes (project_id, noted_at);
