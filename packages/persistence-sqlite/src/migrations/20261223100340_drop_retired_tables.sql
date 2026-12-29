CREATE TABLE memory_generations_rebuilt (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  thread_id TEXT REFERENCES threads(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('pending', 'running', 'completed', 'failed_terminal')),
  model_descriptor_ref TEXT NOT NULL,
  policy_version TEXT NOT NULL,
  output_ref TEXT REFERENCES payloads(ref) ON DELETE RESTRICT
) STRICT;

INSERT INTO memory_generations_rebuilt (
  id, owner_id, agent_id, thread_id, status, model_descriptor_ref, policy_version, output_ref
)
SELECT
  id, owner_id, agent_id, thread_id, status, model_descriptor_ref, policy_version, output_ref
FROM memory_generations
ORDER BY rowid;

DROP TABLE memory_generations;

ALTER TABLE memory_generations_rebuilt RENAME TO memory_generations;

CREATE INDEX memory_generations_fk_output_ref ON memory_generations(output_ref);
CREATE INDEX memory_generations_fk_thread_id ON memory_generations(thread_id);

DROP TABLE thread_checkpoint_sources;
DROP TABLE thread_checkpoint_jobs;
DROP TABLE memory_capture_backlog;
DROP TABLE thread_derivative_provenance;
DROP TABLE thread_derivative_candidates;
DROP TABLE thread_summaries;
DROP TABLE built_in_challenges;
DROP TABLE built_in_accounts;
DROP TABLE built_in_session_credentials;
DROP TABLE github_history_policy_operations;
DROP TABLE github_coverage_gaps;
DROP TABLE github_webhook_receipts;
DROP TABLE github_repository_monitors;
DROP TABLE github_installations;
DROP TABLE owner_identity_bindings;
DROP TABLE inbox_deliveries;
DROP TABLE attention_decisions;
DROP TABLE attention_policy_states;
DROP TABLE decision_prereviews;
DROP TABLE decision_signals;
DROP TABLE ledger_observation_start;
DROP TABLE ledger_observation_checks;
