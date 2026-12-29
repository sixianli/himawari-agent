CREATE TABLE run_starts (
  run_id TEXT PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE,
  owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  waited_for_run_id TEXT REFERENCES runs(id) ON DELETE SET NULL,
  started_at TEXT CHECK (started_at IS NULL OR started_at GLOB '????-??-??T??:??:??.???Z')
) STRICT;

CREATE INDEX run_starts_owner_index ON run_starts(owner_id);
CREATE INDEX run_starts_agent_index ON run_starts(agent_id);
CREATE INDEX run_starts_waited_for_index ON run_starts(waited_for_run_id);
CREATE INDEX inbox_events_run_index ON inbox_events(run_id) WHERE run_id IS NOT NULL;
CREATE INDEX run_background_holds_notice_index ON run_background_holds(notice_run_id)
  WHERE notice_run_id IS NOT NULL;
