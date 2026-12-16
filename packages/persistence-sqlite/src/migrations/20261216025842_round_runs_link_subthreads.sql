ALTER TABLE inbox_events ADD COLUMN subthread_id TEXT REFERENCES threads(id) ON DELETE SET NULL;

CREATE INDEX inbox_events_subthread ON inbox_events (subthread_id, run_id);

ALTER TABLE subthreads ADD COLUMN opened_by_tool_call_id TEXT
  CHECK (opened_by_tool_call_id IS NULL OR length(opened_by_tool_call_id) BETWEEN 1 AND 256);

CREATE INDEX subthreads_opened_by_run ON subthreads (owner_id, agent_id, opened_by_run_id);
