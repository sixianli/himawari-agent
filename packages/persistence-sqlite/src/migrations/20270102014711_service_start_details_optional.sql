CREATE TABLE rows_left_in_dropped_tables (
  row_count INTEGER NOT NULL CONSTRAINT dropped_tables_are_empty CHECK (row_count = 0)
) STRICT;
INSERT INTO rows_left_in_dropped_tables SELECT COUNT(*) FROM authority_transfers;
DROP TABLE rows_left_in_dropped_tables;
DROP TABLE authority_transfers;

CREATE TABLE authority_leases_rebuilt (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE RESTRICT,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE RESTRICT,
  deployment_id TEXT NOT NULL REFERENCES deployments(id) ON DELETE RESTRICT,
  holder_id TEXT,
  authority_epoch INTEGER NOT NULL CHECK (authority_epoch >= 1),
  fencing_token INTEGER NOT NULL CHECK (fencing_token >= 1),
  acquired_at TEXT NOT NULL,
  expires_at TEXT,
  released_at TEXT,
  UNIQUE (deployment_id, authority_epoch, fencing_token)
) STRICT;

INSERT INTO authority_leases_rebuilt (
  rowid, id, owner_id, agent_id, deployment_id, holder_id, authority_epoch, fencing_token, acquired_at,
  expires_at, released_at
)
SELECT
  rowid, id, owner_id, agent_id, deployment_id, holder_id, authority_epoch, fencing_token, acquired_at,
  expires_at, released_at
FROM authority_leases;

DROP TABLE authority_leases;

ALTER TABLE authority_leases_rebuilt RENAME TO authority_leases;

CREATE TABLE run_execution_leases_rebuilt (
  owner_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision >= 0 AND revision <= 9007199254740991),
  authority_lease_id TEXT NOT NULL,
  deployment_id TEXT,
  authority_epoch INTEGER CHECK (authority_epoch >= 1 AND authority_epoch <= 9007199254740991),
  fencing_token INTEGER CHECK (fencing_token >= 1 AND fencing_token <= 9007199254740991),
  consumer_id TEXT NOT NULL CHECK (length(trim(consumer_id)) > 0),
  execution_lease_id TEXT NOT NULL CHECK (length(trim(execution_lease_id)) > 0),
  claimed_at TEXT NOT NULL,
  initial_expires_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  released_at TEXT,
  PRIMARY KEY (owner_id, agent_id, run_id),
  UNIQUE (execution_lease_id),
  FOREIGN KEY (owner_id, agent_id, run_id)
    REFERENCES runs(owner_id, agent_id, id) ON DELETE CASCADE,
  FOREIGN KEY (authority_lease_id)
    REFERENCES authority_leases(id) ON DELETE RESTRICT,
  CHECK (initial_expires_at > claimed_at),
  CHECK (expires_at > claimed_at),
  CHECK (released_at IS NULL OR released_at >= claimed_at)
) STRICT;

INSERT INTO run_execution_leases_rebuilt (
  rowid, owner_id, agent_id, run_id, revision, authority_lease_id, deployment_id, authority_epoch,
  fencing_token, consumer_id, execution_lease_id, claimed_at, initial_expires_at, expires_at,
  released_at
)
SELECT
  rowid, owner_id, agent_id, run_id, revision, authority_lease_id, deployment_id, authority_epoch,
  fencing_token, consumer_id, execution_lease_id, claimed_at, initial_expires_at, expires_at,
  released_at
FROM run_execution_leases;

DROP TABLE run_execution_leases;

ALTER TABLE run_execution_leases_rebuilt RENAME TO run_execution_leases;

CREATE INDEX run_execution_leases_expiry
  ON run_execution_leases(owner_id, agent_id, expires_at)
  WHERE released_at IS NULL;

CREATE TEMP TABLE saved_model_invocation_identities AS SELECT rowid AS saved_rowid, * FROM model_invocation_identities;

DROP TABLE model_invocation_identities;

CREATE TABLE model_invocation_identities (
  owner_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  logical_slot TEXT NOT NULL CHECK (length(trim(logical_slot)) > 0),
  sequence INTEGER NOT NULL CHECK (sequence >= 1 AND sequence <= 9007199254740991),
  invocation_id TEXT NOT NULL CHECK (length(trim(invocation_id)) > 0),
  model_ref TEXT NOT NULL CHECK (length(trim(model_ref)) > 0),
  provider TEXT NOT NULL CHECK (length(trim(provider)) > 0),
  model TEXT NOT NULL CHECK (length(trim(model)) > 0),
  model_version TEXT,
  data_classification TEXT NOT NULL
    CHECK (data_classification IN ('public', 'private', 'sensitive', 'restricted')),
  source TEXT NOT NULL CHECK (source IN ('model-port', 'agent-stream', 'embedding')),
  ordinal INTEGER NOT NULL CHECK (ordinal >= 1 AND ordinal <= 9007199254740991),
  pricing_input REAL NOT NULL CHECK (pricing_input >= 0),
  pricing_output REAL NOT NULL CHECK (pricing_output >= 0),
  pricing_cache_read REAL NOT NULL CHECK (pricing_cache_read >= 0),
  pricing_cache_write REAL NOT NULL CHECK (pricing_cache_write >= 0),
  pricing_fingerprint TEXT NOT NULL CHECK (length(trim(pricing_fingerprint)) > 0),
  estimated_cost_micros INTEGER NOT NULL
    CHECK (estimated_cost_micros >= 0 AND estimated_cost_micros <= 9007199254740991),
  budget_account_id TEXT NOT NULL CHECK (length(trim(budget_account_id)) > 0),
  budget_operation_key TEXT NOT NULL CHECK (length(trim(budget_operation_key)) > 0),
  authority_lease_id TEXT NOT NULL,
  authority_deployment_id TEXT,
  authority_epoch INTEGER CHECK (authority_epoch >= 1 AND authority_epoch <= 9007199254740991),
  authority_fencing_token INTEGER
    CHECK (authority_fencing_token >= 1 AND authority_fencing_token <= 9007199254740991),
  execution_lease_id TEXT NOT NULL CHECK (length(trim(execution_lease_id)) > 0),
  execution_expected_lease_revision INTEGER NOT NULL
    CHECK (execution_expected_lease_revision >= 0 AND execution_expected_lease_revision <= 9007199254740991),
  execution_authority_lease_id TEXT,
  execution_authority_fencing_token INTEGER
    CHECK (execution_authority_fencing_token >= 1 AND execution_authority_fencing_token <= 9007199254740991),
  execution_deployment_id TEXT,
  execution_authority_epoch INTEGER
    CHECK (execution_authority_epoch >= 1 AND execution_authority_epoch <= 9007199254740991),
  execution_fencing_token INTEGER
    CHECK (execution_fencing_token >= 1 AND execution_fencing_token <= 9007199254740991),
  execution_consumer_id TEXT NOT NULL CHECK (length(trim(execution_consumer_id)) > 0),
  status TEXT NOT NULL CHECK (status IN ('reserved', 'started', 'unknown', 'settled', 'released')),
  reserved_at TEXT NOT NULL,
  started_at TEXT,
  observed_at TEXT,
  settled_at TEXT,
  released_at TEXT,
  actual_cost_micros INTEGER
    CHECK (actual_cost_micros IS NULL OR
      (actual_cost_micros >= 0 AND actual_cost_micros <= 9007199254740991)),
  reason_code TEXT CHECK (reason_code IN (
    'provider_unresolved', 'transport_unresolved', 'cancel_unresolved', 'owner_lost'
  )),
  PRIMARY KEY (owner_id, agent_id, run_id, logical_slot, sequence),
  UNIQUE (owner_id, agent_id, invocation_id),
  UNIQUE (owner_id, agent_id, run_id, budget_operation_key),
  FOREIGN KEY (owner_id, agent_id, run_id)
    REFERENCES runs(owner_id, agent_id, id) ON DELETE CASCADE,
  FOREIGN KEY (owner_id, agent_id, budget_account_id, budget_operation_key)
    REFERENCES model_budget_allocations(owner_id, agent_id, account_id, operation_key)
    ON DELETE CASCADE,
  FOREIGN KEY (authority_lease_id)
    REFERENCES authority_leases(id) ON DELETE RESTRICT,
  CHECK (model_version IS NULL OR length(trim(model_version)) > 0),
  CHECK (
    (status IN ('reserved', 'started', 'settled', 'released') AND reason_code IS NULL) OR
    (status = 'unknown' AND reason_code IS NOT NULL)
  ),
  CHECK (
    (status = 'settled' AND actual_cost_micros IS NOT NULL AND settled_at IS NOT NULL) OR
    (status <> 'settled' AND actual_cost_micros IS NULL AND settled_at IS NULL)
  ),
  CHECK (status <> 'unknown' OR observed_at IS NOT NULL),
  CHECK (
    (status = 'released' AND released_at IS NOT NULL) OR
    (status <> 'released' AND released_at IS NULL)
  ),
  CHECK (
    (status IN ('reserved', 'released') AND started_at IS NULL) OR
    (status IN ('started', 'unknown', 'settled') AND started_at IS NOT NULL)
  )
) STRICT;

INSERT INTO model_invocation_identities (
  rowid, owner_id, agent_id, run_id, logical_slot, sequence, invocation_id, model_ref, provider, model,
  model_version, data_classification, source, ordinal, pricing_input, pricing_output,
  pricing_cache_read, pricing_cache_write, pricing_fingerprint, estimated_cost_micros,
  budget_account_id, budget_operation_key, authority_lease_id, authority_deployment_id,
  authority_epoch, authority_fencing_token, execution_lease_id,
  execution_expected_lease_revision, execution_authority_lease_id,
  execution_authority_fencing_token, execution_deployment_id, execution_authority_epoch,
  execution_fencing_token, execution_consumer_id, status, reserved_at, started_at, observed_at,
  settled_at, released_at, actual_cost_micros, reason_code
)
SELECT
  saved_rowid, owner_id, agent_id, run_id, logical_slot, sequence, invocation_id, model_ref, provider, model,
  model_version, data_classification, source, ordinal, pricing_input, pricing_output,
  pricing_cache_read, pricing_cache_write, pricing_fingerprint, estimated_cost_micros,
  budget_account_id, budget_operation_key, authority_lease_id, authority_deployment_id,
  authority_epoch, authority_fencing_token, execution_lease_id,
  execution_expected_lease_revision, execution_authority_lease_id,
  execution_authority_fencing_token, execution_deployment_id, execution_authority_epoch,
  execution_fencing_token, execution_consumer_id, status, reserved_at, started_at, observed_at,
  settled_at, released_at, actual_cost_micros, reason_code
FROM saved_model_invocation_identities;

DROP TABLE saved_model_invocation_identities;

CREATE INDEX model_invocation_identities_scope ON model_invocation_identities(owner_id, agent_id, run_id, logical_slot, sequence);

CREATE INDEX model_invocation_identities_status ON model_invocation_identities(owner_id, agent_id, status);

CREATE INDEX model_invocation_identities_fk_owner_id_agent_id_budget_account_id_budget_operation_key ON model_invocation_identities(owner_id, agent_id, budget_account_id, budget_operation_key);

CREATE INDEX model_invocation_identities_settled
  ON model_invocation_identities(owner_id, agent_id, status, settled_at);

CREATE TABLE command_results_rebuilt (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  idempotency_key TEXT NOT NULL,
  command_type TEXT NOT NULL,
  command_fingerprint TEXT NOT NULL,
  deployment_id TEXT,
  authority_epoch INTEGER CHECK (authority_epoch >= 1),
  fencing_token INTEGER NOT NULL CHECK (fencing_token >= 1),
  result_ref TEXT NOT NULL,
  state_key TEXT NOT NULL,
  state_revision INTEGER NOT NULL CHECK (state_revision >= 0),
  committed_at TEXT NOT NULL,
  UNIQUE (owner_id, agent_id, idempotency_key)
) STRICT;

INSERT INTO command_results_rebuilt (
  rowid, id, owner_id, agent_id, idempotency_key, command_type, command_fingerprint, deployment_id,
  authority_epoch, fencing_token, result_ref, state_key, state_revision, committed_at
)
SELECT
  rowid, id, owner_id, agent_id, idempotency_key, command_type, command_fingerprint, deployment_id,
  authority_epoch, fencing_token, result_ref, state_key, state_revision, committed_at
FROM command_results;

DROP TABLE command_results;

ALTER TABLE command_results_rebuilt RENAME TO command_results;

CREATE TABLE job_occurrences_rebuilt (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES scheduled_jobs(id) ON DELETE CASCADE,
  owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  stable_key TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('queued', 'admitted', 'running', 'retry_wait', 'blocked_credentials', 'blocked_approval', 'budget_blocked', 'capacity_blocked', 'completed', 'failed_terminal', 'missed')),
  deployment_id TEXT,
  authority_epoch INTEGER CHECK (authority_epoch >= 1),
  fencing_token INTEGER NOT NULL CHECK (fencing_token >= 1),
  attempt_count INTEGER NOT NULL CHECK (attempt_count >= 0),
  next_retry_at TEXT,
  deadline_at TEXT NOT NULL,
  run_id TEXT REFERENCES runs(id) ON DELETE SET NULL, revision INTEGER NOT NULL DEFAULT 1
  CHECK (revision >= 1), category TEXT NOT NULL DEFAULT 'default', data_classification TEXT NOT NULL DEFAULT 'private'
  CHECK (data_classification IN ('public', 'private', 'sensitive', 'restricted')), foreground INTEGER NOT NULL DEFAULT 0
  CHECK (foreground IN (0, 1)), parallel_safe INTEGER NOT NULL DEFAULT 0
  CHECK (parallel_safe IN (0, 1)), estimated_cost_micros INTEGER NOT NULL DEFAULT 0
  CHECK (estimated_cost_micros >= 0), reserved_cost_micros INTEGER NOT NULL DEFAULT 0
  CHECK (reserved_cost_micros >= 0), spent_cost_micros INTEGER NOT NULL DEFAULT 0
  CHECK (spent_cost_micros >= 0), work_lease_id TEXT, work_lease_holder_id TEXT, work_lease_acquired_at TEXT, work_lease_expires_at TEXT, last_error_code TEXT, record_json TEXT
  CHECK (record_json IS NULL OR json_valid(record_json)),
  UNIQUE (job_id, stable_key)
) STRICT;

INSERT INTO job_occurrences_rebuilt (
  rowid, id, job_id, owner_id, agent_id, stable_key, status, deployment_id, authority_epoch,
  fencing_token, attempt_count, next_retry_at, deadline_at, run_id, revision, category,
  data_classification, foreground, parallel_safe, estimated_cost_micros, reserved_cost_micros,
  spent_cost_micros, work_lease_id, work_lease_holder_id, work_lease_acquired_at,
  work_lease_expires_at, last_error_code, record_json
)
SELECT
  rowid, id, job_id, owner_id, agent_id, stable_key, status, deployment_id, authority_epoch,
  fencing_token, attempt_count, next_retry_at, deadline_at, run_id, revision, category,
  data_classification, foreground, parallel_safe, estimated_cost_micros, reserved_cost_micros,
  spent_cost_micros, work_lease_id, work_lease_holder_id, work_lease_acquired_at,
  work_lease_expires_at, last_error_code, record_json
FROM job_occurrences;

DROP TABLE job_occurrences;

ALTER TABLE job_occurrences_rebuilt RENAME TO job_occurrences;

CREATE INDEX job_occurrences_recovery_index
  ON job_occurrences(status, next_retry_at, deadline_at);

CREATE INDEX job_occurrences_active_job_index
  ON job_occurrences(job_id, status, work_lease_expires_at);

CREATE INDEX job_occurrences_capacity_index
  ON job_occurrences(owner_id, agent_id, status, foreground, category);

CREATE INDEX job_occurrences_budget_index
  ON job_occurrences(owner_id, agent_id, data_classification,
    reserved_cost_micros, spent_cost_micros);

CREATE UNIQUE INDEX job_occurrences_scope_identity
  ON job_occurrences(owner_id, agent_id, id);

CREATE INDEX job_occurrences_fk_run_id ON job_occurrences(run_id);
