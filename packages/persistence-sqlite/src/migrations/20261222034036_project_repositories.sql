CREATE TABLE project_repositories (
  project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  repository TEXT NOT NULL COLLATE NOCASE CHECK (repository GLOB '?*/?*' AND length(repository) <= 200),
  default_branch TEXT NOT NULL CHECK (length(default_branch) BETWEEN 1 AND 200),
  made_here INTEGER NOT NULL CHECK (made_here IN (0, 1)),
  connected_at TEXT NOT NULL CHECK (connected_at GLOB '????-??-??T??:??:??.???Z')
) STRICT;

CREATE INDEX project_repositories_repository_index ON project_repositories (repository);

CREATE TABLE project_pulls (
  thread_id TEXT NOT NULL REFERENCES project_lines(thread_id) ON DELETE CASCADE,
  number INTEGER NOT NULL CHECK (number >= 1),
  state TEXT NOT NULL CHECK (state IN ('open', 'merged', 'closed')),
  head_commit TEXT NOT NULL CHECK (length(head_commit) BETWEEN 7 AND 64),
  checks TEXT NOT NULL CHECK (checks IN ('none', 'running', 'passed', 'failed', 'not_started')),
  note_ref TEXT CHECK (note_ref IS NULL OR length(note_ref) BETWEEN 1 AND 256),
  heard_until TEXT NOT NULL CHECK (heard_until GLOB '????-??-??T??:??:??.???Z'),
  waiting_run_id TEXT REFERENCES runs(id) ON DELETE SET NULL,
  waiting_since TEXT CHECK (waiting_since IS NULL OR waiting_since GLOB '????-??-??T??:??:??.???Z'),
  notified_at TEXT CHECK (notified_at IS NULL OR notified_at GLOB '????-??-??T??:??:??.???Z'),
  looked_at TEXT NOT NULL CHECK (looked_at GLOB '????-??-??T??:??:??.???Z'),
  PRIMARY KEY (thread_id, number)
) STRICT;

CREATE INDEX project_pulls_waiting_run_index ON project_pulls (waiting_run_id);
CREATE INDEX project_pulls_open_index ON project_pulls (looked_at) WHERE state = 'open';
