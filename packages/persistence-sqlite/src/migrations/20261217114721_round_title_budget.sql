CREATE TEMP TABLE saved_model_budget_accounts AS SELECT * FROM model_budget_accounts;

DROP TABLE model_budget_accounts;

CREATE TABLE model_budget_accounts (
  owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  account_id TEXT NOT NULL CHECK (length(trim(account_id)) > 0),
  parent_kind TEXT NOT NULL CHECK (parent_kind IN ('run', 'occurrence', 'memory-projection', 'thread-title', 'memory-batch', 'round-titles')),
  run_id TEXT,
  occurrence_id TEXT,
  projection_job_id TEXT REFERENCES memory_projection_jobs(id) ON DELETE CASCADE,
  title_run_id TEXT,
  data_classification TEXT NOT NULL
    CHECK (data_classification IN ('public', 'private', 'sensitive', 'restricted')),
  reserved_cost_micros INTEGER NOT NULL
    CHECK (reserved_cost_micros >= 0 AND reserved_cost_micros <= 9007199254740991),
  spent_cost_micros INTEGER NOT NULL
    CHECK (spent_cost_micros >= 0 AND spent_cost_micros <= 9007199254740991),
  status TEXT NOT NULL CHECK (status IN ('active', 'reconcile_required', 'over_budget')),
  revision INTEGER NOT NULL CHECK (revision >= 0 AND revision <= 9007199254740991),
  CHECK (reserved_cost_micros <= 9007199254740991 - spent_cost_micros),
  PRIMARY KEY (owner_id, agent_id, account_id),
  UNIQUE (owner_id, agent_id, run_id),
  UNIQUE (owner_id, agent_id, occurrence_id),
  UNIQUE (owner_id, agent_id, projection_job_id),
  UNIQUE (owner_id, agent_id, title_run_id),
  CHECK (
    (parent_kind = 'run' AND run_id IS NOT NULL AND occurrence_id IS NULL AND projection_job_id IS NULL AND title_run_id IS NULL) OR
    (parent_kind = 'occurrence' AND run_id IS NULL AND occurrence_id IS NOT NULL AND projection_job_id IS NULL AND title_run_id IS NULL) OR
    (parent_kind = 'memory-projection' AND run_id IS NULL AND occurrence_id IS NULL AND projection_job_id IS NOT NULL AND title_run_id IS NULL) OR
    (parent_kind = 'thread-title' AND run_id IS NULL AND occurrence_id IS NULL AND projection_job_id IS NULL AND title_run_id IS NOT NULL) OR
    (parent_kind = 'memory-batch' AND run_id IS NULL AND occurrence_id IS NULL AND projection_job_id IS NULL AND title_run_id IS NULL) OR
    (parent_kind = 'round-titles' AND run_id IS NULL AND occurrence_id IS NULL AND projection_job_id IS NULL AND title_run_id IS NULL)
  ),
  CHECK (
    (parent_kind = 'run' AND account_id = 'run:' || run_id) OR
    (parent_kind = 'occurrence' AND account_id = 'occurrence:' || occurrence_id) OR
    (parent_kind = 'memory-projection' AND account_id = 'memory-projection:' || projection_job_id) OR
    (parent_kind = 'thread-title' AND account_id = 'thread-title:' || title_run_id) OR
    (parent_kind = 'memory-batch' AND length(account_id) > 13 AND substr(account_id, 1, 13) = 'memory-batch:') OR
    (parent_kind = 'round-titles' AND length(account_id) > 13 AND substr(account_id, 1, 13) = 'round-titles:')
  ),
  FOREIGN KEY (owner_id, agent_id, run_id)
    REFERENCES runs(owner_id, agent_id, id) ON DELETE CASCADE,
  FOREIGN KEY (owner_id, agent_id, occurrence_id)
    REFERENCES job_occurrences(owner_id, agent_id, id) ON DELETE CASCADE,
  FOREIGN KEY (owner_id, agent_id, title_run_id)
    REFERENCES runs(owner_id, agent_id, id) ON DELETE CASCADE
) STRICT;

INSERT INTO model_budget_accounts SELECT * FROM saved_model_budget_accounts;

DROP TABLE saved_model_budget_accounts;

CREATE INDEX model_budget_accounts_scope
  ON model_budget_accounts(owner_id, agent_id, status);

CREATE INDEX model_budget_accounts_fk_projection_job_id
  ON model_budget_accounts(projection_job_id);
