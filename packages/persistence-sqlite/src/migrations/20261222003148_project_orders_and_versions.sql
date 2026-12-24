CREATE TABLE project_orders (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  number INTEGER NOT NULL CHECK (number >= 1),
  order_key TEXT NOT NULL UNIQUE CHECK (length(order_key) BETWEEN 1 AND 256),
  content_ref TEXT NOT NULL CHECK (length(content_ref) BETWEEN 1 AND 256),
  budget_micros INTEGER NOT NULL CHECK (budget_micros > 0),
  spent_before_micros INTEGER NOT NULL CHECK (spent_before_micros >= 0),
  agreed_at TEXT NOT NULL CHECK (agreed_at GLOB '????-??-??T??:??:??.???Z'),
  PRIMARY KEY (project_id, number)
) STRICT;

CREATE TABLE project_versions (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  number INTEGER NOT NULL CHECK (number >= 1),
  commit_id TEXT NOT NULL CHECK (length(commit_id) BETWEEN 7 AND 64),
  check_id TEXT NOT NULL REFERENCES acceptance_checks(id) ON DELETE CASCADE,
  line_thread_id TEXT NOT NULL REFERENCES project_lines(thread_id) ON DELETE CASCADE,
  title_ref TEXT NOT NULL CHECK (length(title_ref) BETWEEN 1 AND 256),
  back_to INTEGER CHECK (back_to IS NULL OR back_to >= 1),
  created_at TEXT NOT NULL CHECK (created_at GLOB '????-??-??T??:??:??.???Z'),
  PRIMARY KEY (project_id, number)
) STRICT;

CREATE INDEX project_versions_check_index ON project_versions (check_id);
CREATE INDEX project_versions_line_index ON project_versions (line_thread_id);

ALTER TABLE project_lines ADD COLUMN requirements_ref TEXT
  CHECK (requirements_ref IS NULL OR length(requirements_ref) BETWEEN 1 AND 256);
ALTER TABLE project_lines ADD COLUMN checks_thread_id TEXT
  REFERENCES project_lines(thread_id) ON DELETE CASCADE;
ALTER TABLE project_lines ADD COLUMN reminders INTEGER NOT NULL DEFAULT 0 CHECK (reminders >= 0);

CREATE INDEX project_lines_checks_index ON project_lines (checks_thread_id);
