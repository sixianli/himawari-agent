export const RUN_COMPLETION_RECOVERY_SQL = `
  r.status IN ('running','reconciling_external_result')
  AND ((c.phase='runtime_settled' AND c.terminal_status='completed')
    OR (c.phase='reconciling_external_result'
      AND c.diagnostic_code='RUN_RESOURCE_CLEANUP_UNCONFIRMED'
      AND (c.terminal_status IS NULL OR c.terminal_status='completed')))
  AND (c.output_kind='no-answer' OR (c.output_kind='assistant-answer' AND c.final_answer_ref IS NOT NULL))
  AND EXISTS (SELECT 1 FROM run_payload_artifacts input
    JOIN payloads payload ON payload.ref=input.payload_ref
      AND payload.owner_id=input.owner_id AND payload.agent_id=input.agent_id
    WHERE input.owner_id=r.owner_id AND input.agent_id=r.agent_id AND input.run_id=r.id
      AND input.purpose='context' AND input.operation_key='run-execution-input:v1'
      AND payload.lifecycle_state='active')`;

const LIVE_MODEL_INVOCATION_SQL = `
  SELECT 1 FROM model_invocation_identities live
  WHERE live.owner_id=r.owner_id AND live.agent_id=r.agent_id AND live.run_id=r.id
    AND live.status IN ('reserved','started') AND live.authority_lease_id=@authorityLeaseId`;

export const RUN_EXPIRED_RECONCILIATION_SQL = `
  r.status='reconciling_external_result'
  AND c.phase='reconciling_external_result'
  AND c.terminal_status IS NULL AND c.output_kind IS NULL
  AND NOT EXISTS (${LIVE_MODEL_INVOCATION_SQL})
  AND (
    (c.diagnostic_code='RUNTIME_TOOL_RESULT_UNKNOWN'
      AND NOT EXISTS (
        SELECT 1 FROM model_invocation_identities model
        WHERE model.owner_id=r.owner_id AND model.agent_id=r.agent_id AND model.run_id=r.id
          AND model.status='unknown'))
    OR c.diagnostic_code IN ('RUN_EXECUTION_DEADLINE_EXCEEDED','PERSISTED_EXECUTION_RECONCILIATION_REQUIRED','RUNTIME_ATTEMPT_INTERRUPTED','SERVICE_STOPPING','EXECUTION_LEASE_RENEWAL_FAILED','RUN_EXECUTION_FAILED_WITHOUT_RESULT')
  )`;
