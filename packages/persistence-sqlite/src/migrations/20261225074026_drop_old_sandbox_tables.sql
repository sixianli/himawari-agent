CREATE TABLE authorization_reservations_rebuilt (
  id TEXT PRIMARY KEY,
  grant_id TEXT NOT NULL REFERENCES grants(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK(status IN ('reserved', 'committed', 'released')),
  cost_micros INTEGER NOT NULL CHECK(cost_micros >= 0),
  expires_at TEXT NOT NULL,
  record_json TEXT NOT NULL CHECK(json_valid(record_json))
) STRICT;

INSERT INTO authorization_reservations_rebuilt (
  id, grant_id, status, cost_micros, expires_at, record_json
)
SELECT id, grant_id, status, cost_micros, expires_at, record_json
FROM authorization_reservations;

DROP TABLE authorization_reservations;

ALTER TABLE authorization_reservations_rebuilt RENAME TO authorization_reservations;

CREATE INDEX authorization_reservations_capacity ON authorization_reservations(grant_id, status);

CREATE TRIGGER authority_revision_authorization_reservations_insert AFTER INSERT ON authorization_reservations
BEGIN
  UPDATE authority_revision SET value = value + 1 WHERE id = 1;
END;

CREATE TRIGGER authority_revision_authorization_reservations_update AFTER UPDATE ON authorization_reservations
BEGIN
  UPDATE authority_revision SET value = value + 1 WHERE id = 1;
END;

CREATE TRIGGER authority_revision_authorization_reservations_delete AFTER DELETE ON authorization_reservations
BEGIN
  UPDATE authority_revision SET value = value + 1 WHERE id = 1;
END;

DROP TABLE sandbox_queue_authority_bindings;
DROP TABLE sandbox_admission_queue;
DROP TABLE sandbox_operation_observations;
DROP TABLE sandbox_workspace_occupancy;
DROP TABLE sandbox_execution_intents;
DROP TABLE sandbox_legacy_occupancy;
DROP TABLE sandbox_release_receipts;
DROP TABLE sandbox_workspace_barriers;
DROP TABLE sandbox_reservation_release_receipts;
DROP TABLE execution_environment_leases;
DROP TABLE execution_environment_calls;
DROP TABLE execution_environment_release_receipts;
DROP TABLE sandbox_job_observations;
DROP TABLE capability_handles;
DROP TABLE sandbox_execution_observations;
DROP TABLE execution_environment_stop_intents;
DROP TABLE sandbox_jobs;
DROP TABLE capability_declarations;
DROP TABLE sandbox_execution_records;
DROP TABLE execution_environments;
DROP TABLE capability_invocation_receipts;
DROP TABLE execution_jobs;
