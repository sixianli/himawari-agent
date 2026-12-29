CREATE TABLE step_results (
  run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  item_id TEXT NOT NULL CHECK (length(item_id) BETWEEN 1 AND 256),
  locale TEXT NOT NULL CHECK (length(locale) BETWEEN 1 AND 35),
  owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  result_ref TEXT NOT NULL CHECK (length(result_ref) BETWEEN 1 AND 256),
  created_at TEXT NOT NULL CHECK (created_at GLOB '????-??-??T??:??:??.???Z'),
  PRIMARY KEY (run_id, item_id, locale)
) STRICT;

CREATE INDEX step_results_owner ON step_results (owner_id);
CREATE INDEX step_results_agent ON step_results (agent_id);

INSERT INTO model_usage_purposes (purpose) VALUES ('step-result');
