CREATE TABLE app_reports (
  owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  entry_id TEXT NOT NULL CHECK (length(entry_id) BETWEEN 1 AND 200),
  kind TEXT NOT NULL CHECK (kind IN ('crash', 'hang', 'server_unreachable', 'launch_to_usable')),
  occurred_at TEXT NOT NULL,
  duration_ms INTEGER CHECK (duration_ms IS NULL OR duration_ms >= 0),
  platform TEXT NOT NULL CHECK (platform IN ('ios', 'macos')),
  app_version TEXT NOT NULL CHECK (length(app_version) BETWEEN 1 AND 40),
  app_build TEXT NOT NULL CHECK (length(app_build) BETWEEN 1 AND 40),
  os_version TEXT NOT NULL CHECK (length(os_version) BETWEEN 1 AND 40),
  received_at TEXT NOT NULL,
  PRIMARY KEY (owner_id, agent_id, entry_id)
) STRICT;

CREATE INDEX app_reports_occurred_index ON app_reports(owner_id, agent_id, occurred_at);
