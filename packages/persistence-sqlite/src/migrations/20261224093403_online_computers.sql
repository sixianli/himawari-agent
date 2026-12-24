ALTER TABLE projects ADD COLUMN kind TEXT NOT NULL DEFAULT 'project'
  CHECK (kind IN ('project', 'online'));
ALTER TABLE projects ADD COLUMN closed_at TEXT
  CHECK (closed_at IS NULL OR closed_at GLOB '????-??-??T??:??:??.???Z');
ALTER TABLE project_lines ADD COLUMN computer TEXT
  CHECK (computer IS NULL OR length(computer) BETWEEN 1 AND 256);

CREATE INDEX projects_open_online_index ON projects (owner_id, agent_id, created_at)
  WHERE kind = 'online' AND closed_at IS NULL;
