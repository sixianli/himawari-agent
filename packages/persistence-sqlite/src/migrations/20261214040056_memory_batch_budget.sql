INSERT INTO memory_change_batch_kinds (kind) VALUES ('episode');

ALTER TABLE memory_change_batches ADD COLUMN claimed_by TEXT CHECK (
  claimed_by IS NULL OR length(claimed_by) BETWEEN 1 AND 256
);

CREATE TABLE model_budget_accounts_rebuilt (
  owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  account_id TEXT NOT NULL CHECK (length(trim(account_id)) > 0),
  parent_kind TEXT NOT NULL CHECK (parent_kind IN ('run', 'occurrence', 'memory-projection', 'thread-title', 'memory-batch')),
  run_id TEXT,
  occurrence_id TEXT,
  projection_job_id TEXT REFERENCES memory_projection_jobs(id) ON DELETE CASCADE,
  title_run_id TEXT,
  memory_batch_id TEXT REFERENCES memory_change_batches(id) ON DELETE CASCADE,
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
  UNIQUE (owner_id, agent_id, memory_batch_id),
  CHECK (
    (parent_kind = 'run' AND run_id IS NOT NULL AND occurrence_id IS NULL AND projection_job_id IS NULL AND title_run_id IS NULL AND memory_batch_id IS NULL) OR
    (parent_kind = 'occurrence' AND run_id IS NULL AND occurrence_id IS NOT NULL AND projection_job_id IS NULL AND title_run_id IS NULL AND memory_batch_id IS NULL) OR
    (parent_kind = 'memory-projection' AND run_id IS NULL AND occurrence_id IS NULL AND projection_job_id IS NOT NULL AND title_run_id IS NULL AND memory_batch_id IS NULL) OR
    (parent_kind = 'thread-title' AND run_id IS NULL AND occurrence_id IS NULL AND projection_job_id IS NULL AND title_run_id IS NOT NULL AND memory_batch_id IS NULL) OR
    (parent_kind = 'memory-batch' AND run_id IS NULL AND occurrence_id IS NULL AND projection_job_id IS NULL AND title_run_id IS NULL AND memory_batch_id IS NOT NULL)
  ),
  CHECK (
    (parent_kind = 'run' AND account_id = 'run:' || run_id) OR
    (parent_kind = 'occurrence' AND account_id = 'occurrence:' || occurrence_id) OR
    (parent_kind = 'memory-projection' AND account_id = 'memory-projection:' || projection_job_id) OR
    (parent_kind = 'thread-title' AND account_id = 'thread-title:' || title_run_id) OR
    (parent_kind = 'memory-batch' AND account_id = 'memory-batch:' || memory_batch_id)
  ),
  FOREIGN KEY (owner_id, agent_id, run_id)
    REFERENCES runs(owner_id, agent_id, id) ON DELETE CASCADE,
  FOREIGN KEY (owner_id, agent_id, occurrence_id)
    REFERENCES job_occurrences(owner_id, agent_id, id) ON DELETE CASCADE,
  FOREIGN KEY (owner_id, agent_id, title_run_id)
    REFERENCES runs(owner_id, agent_id, id) ON DELETE CASCADE
) STRICT;

INSERT INTO model_budget_accounts_rebuilt (
  owner_id, agent_id, account_id, parent_kind, run_id, occurrence_id, projection_job_id,
  title_run_id, memory_batch_id, data_classification, reserved_cost_micros, spent_cost_micros,
  status, revision
)
SELECT
  owner_id, agent_id, account_id, parent_kind, run_id, occurrence_id, projection_job_id,
  title_run_id, NULL, data_classification, reserved_cost_micros, spent_cost_micros,
  status, revision
FROM model_budget_accounts;

DROP TABLE model_budget_accounts;

ALTER TABLE model_budget_accounts_rebuilt RENAME TO model_budget_accounts;

CREATE INDEX model_budget_accounts_scope
  ON model_budget_accounts(owner_id, agent_id, status);

CREATE INDEX model_budget_accounts_fk_projection_job_id
  ON model_budget_accounts(projection_job_id);

CREATE INDEX model_budget_accounts_fk_memory_batch_id
  ON model_budget_accounts(memory_batch_id);
