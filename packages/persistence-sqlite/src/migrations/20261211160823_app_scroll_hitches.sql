CREATE TABLE app_scroll_hitches (
  owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  entry_id TEXT NOT NULL CHECK (length(entry_id) BETWEEN 1 AND 200),
  source TEXT NOT NULL CHECK (source IN ('metrickit', 'app')),
  screen TEXT CHECK (screen IS NULL OR length(screen) BETWEEN 1 AND 200),
  period_start TEXT NOT NULL,
  period_end TEXT NOT NULL CHECK (period_end >= period_start),
  scroll_ms INTEGER CHECK (scroll_ms IS NULL OR scroll_ms >= 0),
  hitch_ms INTEGER CHECK (hitch_ms IS NULL OR hitch_ms >= 0),
  hitch_ratio_ms_per_s REAL NOT NULL CHECK (hitch_ratio_ms_per_s BETWEEN 0 AND 1000),
  platform TEXT NOT NULL CHECK (platform IN ('ios', 'macos')),
  app_version TEXT NOT NULL CHECK (length(app_version) BETWEEN 1 AND 40),
  app_build TEXT NOT NULL CHECK (length(app_build) BETWEEN 1 AND 40),
  os_version TEXT NOT NULL CHECK (length(os_version) BETWEEN 1 AND 40),
  received_at TEXT NOT NULL,
  PRIMARY KEY (owner_id, agent_id, entry_id)
) STRICT;

CREATE INDEX app_scroll_hitches_period_index ON app_scroll_hitches(owner_id, agent_id, period_end);
