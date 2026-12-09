CREATE TABLE owner_run_stops (
  owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  stopped_at TEXT NOT NULL CHECK (stopped_at GLOB '????-??-??T??:??:??.???Z'),
  PRIMARY KEY (owner_id, agent_id, run_id)
) STRICT;

CREATE INDEX owner_run_stops_time_index ON owner_run_stops(owner_id, agent_id, stopped_at);
CREATE INDEX owner_run_stops_fk_run_id ON owner_run_stops(run_id);

CREATE TABLE developer_recording_starts (
  metric TEXT PRIMARY KEY CHECK (length(metric) BETWEEN 1 AND 40),
  started_at TEXT NOT NULL CHECK (started_at GLOB '????-??-??T??:??:??.???Z')
) STRICT;
