CREATE TABLE run_ending_observations (
  owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  run_id TEXT NOT NULL CHECK (length(trim(run_id)) > 0),
  ending TEXT NOT NULL CHECK (length(trim(ending)) BETWEEN 1 AND 40),
  confidence INTEGER CHECK (confidence IS NULL OR confidence BETWEEN 0 AND 1000),
  steps_succeeded INTEGER NOT NULL CHECK (steps_succeeded >= 0),
  steps_failed INTEGER NOT NULL CHECK (steps_failed >= 0),
  waiting INTEGER NOT NULL CHECK (waiting >= 0),
  went_on INTEGER NOT NULL CHECK (went_on >= 0),
  would_go_on INTEGER NOT NULL CHECK (would_go_on IN (0, 1)),
  first_gap TEXT CHECK (first_gap IS NULL OR length(trim(first_gap)) BETWEEN 1 AND 40),
  unchecked_reason TEXT CHECK (unchecked_reason IS NULL OR length(trim(unchecked_reason)) BETWEEN 1 AND 64),
  recorded_at TEXT NOT NULL,
  PRIMARY KEY (owner_id, agent_id, run_id)
) STRICT;

CREATE INDEX run_ending_observations_time_index
  ON run_ending_observations(owner_id, agent_id, recorded_at);
