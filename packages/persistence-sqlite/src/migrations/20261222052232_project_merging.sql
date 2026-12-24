ALTER TABLE project_repositories ADD COLUMN auto_merge INTEGER NOT NULL DEFAULT 0
  CHECK (auto_merge IN (0, 1));
UPDATE project_repositories SET auto_merge = made_here;

ALTER TABLE project_lines ADD COLUMN repairs_main INTEGER NOT NULL DEFAULT 0
  CHECK (repairs_main IN (0, 1));
ALTER TABLE project_lines ADD COLUMN after_thread_id TEXT
  REFERENCES project_lines(thread_id) ON DELETE SET NULL;
CREATE INDEX project_lines_after_index ON project_lines (after_thread_id);

CREATE TABLE project_merges (
  thread_id TEXT NOT NULL,
  number INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('asked', 'queued', 'merged')),
  accepted_commit TEXT NOT NULL CHECK (length(accepted_commit) BETWEEN 7 AND 64),
  updated_commit TEXT CHECK (updated_commit IS NULL OR length(updated_commit) BETWEEN 7 AND 64),
  merged_commit TEXT CHECK (merged_commit IS NULL OR length(merged_commit) BETWEEN 7 AND 64),
  check_id TEXT NOT NULL REFERENCES acceptance_checks(id) ON DELETE CASCADE,
  version INTEGER CHECK (version IS NULL OR version >= 1),
  approved_by_owner INTEGER NOT NULL CHECK (approved_by_owner IN (0, 1)),
  run_id TEXT NOT NULL CHECK (length(run_id) BETWEEN 1 AND 256),
  result_ref TEXT NOT NULL CHECK (length(result_ref) BETWEEN 1 AND 256),
  accepted_at TEXT NOT NULL CHECK (accepted_at GLOB '????-??-??T??:??:??.???Z'),
  merged_at TEXT CHECK (merged_at IS NULL OR merged_at GLOB '????-??-??T??:??:??.???Z'),
  main_checked_at TEXT
    CHECK (main_checked_at IS NULL OR main_checked_at GLOB '????-??-??T??:??:??.???Z'),
  PRIMARY KEY (thread_id, number),
  FOREIGN KEY (thread_id, number) REFERENCES project_pulls(thread_id, number) ON DELETE CASCADE,
  CHECK ((state = 'merged') = (merged_at IS NOT NULL)),
  CHECK (version IS NULL OR state = 'merged'),
  CHECK (main_checked_at IS NULL OR state = 'merged')
) STRICT;

CREATE INDEX project_merges_check_index ON project_merges (check_id);

CREATE TABLE project_planned_lines (
  id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 256),
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  after_thread_id TEXT NOT NULL CHECK (length(after_thread_id) BETWEEN 1 AND 256),
  run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  content_ref TEXT NOT NULL CHECK (length(content_ref) BETWEEN 1 AND 256),
  planned_at TEXT NOT NULL CHECK (planned_at GLOB '????-??-??T??:??:??.???Z')
) STRICT;

CREATE INDEX project_planned_lines_project_index ON project_planned_lines (project_id, planned_at);
CREATE INDEX project_planned_lines_run_index ON project_planned_lines (run_id);
