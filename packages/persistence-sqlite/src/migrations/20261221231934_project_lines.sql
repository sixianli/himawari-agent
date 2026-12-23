CREATE TABLE projects (
  id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 200),
  owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 128),
  created_at TEXT NOT NULL CHECK (created_at GLOB '????-??-??T??:??:??.???Z'),
  UNIQUE (owner_id, agent_id, name)
) STRICT;

CREATE TABLE project_lines (
  thread_id TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  reported_run_id TEXT CHECK (reported_run_id IS NULL OR length(reported_run_id) BETWEEN 1 AND 256),
  created_at TEXT NOT NULL CHECK (created_at GLOB '????-??-??T??:??:??.???Z')
) STRICT;

CREATE INDEX project_lines_project_index
  ON project_lines (project_id, created_at, thread_id);
CREATE INDEX projects_agent_index ON projects (agent_id);
CREATE INDEX project_lines_scope_index ON project_lines (owner_id, agent_id, created_at);
CREATE INDEX project_lines_agent_index ON project_lines (agent_id);

INSERT INTO model_usage_purposes (purpose) VALUES ('project');
