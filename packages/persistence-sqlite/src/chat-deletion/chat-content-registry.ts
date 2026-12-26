export type RoundKey = "run" | "message" | "dispatched-thread" | "skill-trial";

export interface RoundColumn {
  readonly column: string;
  readonly holds: RoundKey;
  readonly ownerFrom?: "run";
  readonly at?: string;
}

export interface TextPointer {
  readonly column: string;
  readonly becomes: "null" | "blank-payload";
}

export type ChatContentHandling =
  | {
      readonly handling: "taken";
      readonly found: readonly RoundColumn[];
      readonly pointer?: TextPointer;
    }
  | { readonly handling: "points"; readonly pointer: TextPointer }
  | { readonly handling: "follows"; readonly parent: string }
  | {
      readonly handling: "cleared";
      readonly found: readonly RoundColumn[];
      readonly columns: Readonly<Record<string, "null" | "blank-payload" | "deleted-label">>;
      readonly stays: readonly string[];
    }
  | { readonly handling: "dropped"; readonly payloads: readonly string[] }
  | { readonly handling: "rebuilt"; readonly from: "messages" | "memories" }
  | { readonly handling: "with-memory" }
  | { readonly handling: "with-files" }
  | { readonly handling: "with-skill" }
  | { readonly handling: "kept"; readonly because: KeptReason };

export type KeptReason =
  | "ids-and-numbers"
  | "settings"
  | "accounts-and-keys"
  | "devices-and-senses"
  | "other-source"
  | "fixed-lists"
  | "sent-prompt-parts"
  | "done-for-the-owner"
  | "deletion-record";

const run = (column = "run_id"): RoundColumn => ({ column, holds: "run" });
const dispatched = (column = "thread_id"): RoundColumn => ({ column, holds: "dispatched-thread" });

const taken = (...found: readonly RoundColumn[]) => ({ handling: "taken" as const, found });
const follows = (parent: string): ChatContentHandling => ({ handling: "follows", parent });
const all = (tables: string, handling: ChatContentHandling) =>
  Object.fromEntries(
    tables
      .trim()
      .split(/\s+/u)
      .map((table) => [table, handling]),
  );
const columns = (names: string): readonly string[] => names.trim().split(/\s+/u);
const kept = (because: KeptReason, tables: string) => all(tables, { handling: "kept", because });

export const CHAT_CONTENT_REGISTRY: Readonly<Record<string, ChatContentHandling>> = Object.freeze({
  thread_messages: taken(run(), { column: "id", holds: "message" }),
  threads: taken({ column: "id", holds: "dispatched-thread" }),
  ...all(
    `run_payload_artifacts trace_events run_checkpoints run_coordination_checkpoints
    approval_requests attention_decisions automatic_action_reviews capability_invocation_receipts
    gateway_run_snapshots gateway_stream_events inbox_deliveries round_titles missed_records
    held_file_changes run_background_holds conversation_heads conversation_segments
    vault_release_requests device_actions run_set_asides file_labels`,
    taken(run()),
  ),
  thread_task_changes: taken(run()),
  main_thread_reviews: taken(run("created_by_run_id")),
  conversation_items: follows("run_payload_artifacts"),
  conversation_covered_runs: follows("conversation_heads"),
  run_coordination_worker_results: follows("run_coordination_checkpoints"),
  run_message_folds: follows("thread_messages"),
  message_urgency: follows("thread_messages"),
  ...all(
    "run_retries run_carried_words chat_app_messages owed_requests tool_recovery_waits",
    follows("thread_messages"),
  ),
  thread_search_projection: follows("thread_messages"),
  ...all(
    `sandbox_jobs sandbox_execution_records execution_environment_calls`,
    follows("capability_invocation_receipts"),
  ),
  ...all("sandbox_job_observations sandbox_legacy_occupancy", follows("sandbox_jobs")),
  ...all(
    `sandbox_execution_intents sandbox_execution_observations sandbox_operation_observations
    sandbox_release_receipts sandbox_reservation_release_receipts sandbox_workspace_barriers
    sandbox_workspace_occupancy`,
    follows("sandbox_execution_records"),
  ),
  ...all(
    `subthreads thread_tasks thread_checkpoint_jobs memory_generations thread_summaries
    thread_title_search_projection gateway_thread_snapshots thread_fork_lineage
    condition_tasks project_lines trials`,
    follows("threads"),
  ),
  ...all("trial_actions trial_files trial_given_files", follows("trials")),
  ...all(
    `subthread_exchanges subthread_timers result_board_entries result_board_waits
    result_board_reads`,
    follows("subthreads"),
  ),
  result_board_notices: taken(dispatched("receiver_thread_id"), dispatched("writer_thread_id")),
  thread_command_receipts: {
    ...taken(dispatched()),
    pointer: { column: "result_ref", becomes: "blank-payload" },
  },
  thread_gateway_events: {
    ...taken(dispatched()),
    pointer: { column: "payload_ref", becomes: "null" },
  },
  reliable_events: {
    handling: "points",
    pointer: { column: "payload_ref", becomes: "blank-payload" },
  },
  thread_checkpoint_sources: follows("thread_checkpoint_jobs"),
  ...all("project_versions project_pulls", follows("project_lines")),
  project_merges: follows("project_pulls"),
  project_runs: taken({ ...run(), ownerFrom: "run" }),
  project_planned_lines: taken({ ...run(), ownerFrom: "run" }),
  skill_trials: taken(run(), { column: "id", holds: "skill-trial" }),
  skill_trial_grades: follows("skill_trials"),
  acceptance_checks: taken(dispatched("subject_id")),
  ...all("acceptance_requirements acceptance_runs", follows("acceptance_checks")),
  acceptance_results: follows("acceptance_requirements"),
  acceptance_evidence: follows("acceptance_results"),
  thread_derivative_candidates: follows("memory_generations"),
  thread_derivative_provenance: follows("thread_derivative_candidates"),
  triggers: {
    handling: "cleared",
    found: [run("id")],
    columns: { payload_ref: "blank-payload" },
    stays: columns(
      `id owner_id agent_id thread_id idempotency_key source_type source_id source_proof_ref occurred_at`,
    ),
  },
  inbox_events: {
    handling: "cleared",
    found: [run()],
    columns: { summary_ref: "null" },
    stays: columns(
      `id owner_id agent_id source_kind source_ref source_version external_content from_owner priority thread_id status outcome reason_code run_id attempts created_at updated_at subthread_id failures not_before chat_app`,
    ),
  },
  action_ledger: {
    handling: "cleared",
    found: [run()],
    columns: { detail: "deleted-label", title: "null", preview: "null", reason: "null" },
    stays: columns(
      `id owner_id agent_id run_id tool_call_id step thread_id tool capability_ref undo state basis basis_ref error_code created_at started_at settled_at hold_until undo_of`,
    ),
  },
  decision_ledger: {
    handling: "cleared",
    found: [{ ...run("inputs"), at: "$.runId" }],
    columns: { reason_ref: "null" },
    stays: columns(
      `id owner_id agent_id kind scenario checked_at counts verdict outcome reason_code subject_ref inputs content_ref push_source_key cost_micros duration_ms owner_rating rated_at category confidence_permille inferred`,
    ),
  },
  cache_keepalive_states: { handling: "dropped", payloads: ["payload_ref"] },
  ...all("conversation_turns conversation_turn_terms memory_episodes memory_episode_terms", {
    handling: "rebuilt",
    from: "messages",
  }),
  ...all("memory_search_index memory_search_terms memory_entities memory_projection_jobs", {
    handling: "rebuilt",
    from: "memories",
  }),
  ...all(
    `memory_records memory_provenance memory_history_events memory_numbers memory_derivations
    memory_reminders memory_review_items memory_profile_pins memory_cascade_requests
    memory_change_batches memory_change_batch_items memory_change_batch_flags
    memory_change_batch_rules memory_checkup_items memory_consolidation_runs
    memory_consolidation_changes memory_consolidation_change_basis memory_conversation_reviews
    memory_conversation_review_changes memory_people memory_person_aliases memory_person_links
    memory_person_mentions memory_person_suggestions real_eval_questions rule_book_rules
    rule_book_history memory_capture_backlog`,
    { handling: "with-memory" },
  ),
  thread_artifacts: { handling: "with-files" },
  owner_skill_versions: { handling: "with-skill" },
  model_request_texts: { handling: "kept", because: "sent-prompt-parts" },
  thread_prompt_bundles: { handling: "kept", because: "sent-prompt-parts" },
  ...kept(
    "done-for-the-owner",
    `scheduled_jobs projects project_repositories project_orders own_mails own_mail_files
    owner_skills owed_things owed_changes phone_calls phone_shops_refusing_ai`,
  ),
  ...kept(
    "deletion-record",
    "chat_deletions chat_deletion_rounds chat_deletion_messages chat_deletion_payloads chat_deletion_rebuilds chat_deletion_memories chat_deletion_files chat_deletion_marks",
  ),
  ...kept(
    "ids-and-numbers",
    `runs run_starts turns run_execution_leases run_log_expiries owner_run_stops perception_uses
    run_first_text_observations run_ending_observations tool_call_observations model_unavailability model_budget_accounts
    model_budget_allocations model_invocation_identities model_invocation_rejections
    model_usage_observations model_request_tool_loading model_job_events model_request_shapes model_request_parts model_route_alerts
    capability_handles authorization_reservations authorization_usage
    governance_mutation_receipts command_results job_occurrences deletion_tombstones
    recovery_points backup_restore_markers storage_health_samples service_heartbeats
    service_processes service_release_starts skill_reads abilities owed_asks owed_reviews machine_samples app_reports app_scroll_hitches
    ledger_observation_start ledger_observation_checks observation_events real_eval_runs
    app_connection_profiles limit_usage own_mail_months own_mail_submissions own_mail_reads chat_app_turns chat_app_deliveries memory_number_counters sensitive_interceptions web_push_outbox web_push_attempts
    web_push_feedback web_push_cursors background_work_activities notification_action_tokens
    reliable_event_consumptions developer_recording_starts vault_usage schema_metadata
    schema_migration_ledger gateway_read_model_metadata attention_policy_states main_threads
    memory_import_batches execution_jobs execution_environments execution_environment_leases
    execution_environment_release_receipts execution_environment_stop_intents
    sandbox_admission_queue sandbox_queue_authority_bindings`,
  ),
  ...kept(
    "settings",
    `owner_preferences owner_time_zone_changes memory_settings proactive_settings
    own_mail_pauses proactive_source_settings perception_settings device_policies device_ability_choices web_push_account_kinds
    product_state_records mcp_sync_limits phone_settings`,
  ),
  ...kept(
    "accounts-and-keys",
    `owners agents owner_identity_bindings owner_passkeys sign_in_setup_code_attempts
    sign_in_setup_code_uses built_in_accounts built_in_challenges built_in_session_credentials
    devices product_sessions paired_devices device_request_nonces deployments authority_leases
    authority_revision authority_transfers grants capability_declarations app_connections
    app_connection_apps app_connection_clients chat_app_connections pending_authorizations proactive_connections
    github_installations mcp_connections mcp_oauth_clients mcp_oauth_tokens
    mcp_project_approvals vault_items vault_manifests apns_registrations
    own_mail_addresses own_mail_names`,
  ),
  ...kept(
    "devices-and-senses",
    `device_time_zones device_mirror_items device_upload_grants device_upload_grant_records
    health_fallback health_fallback_days location_track_points perception_records perception_episodes perception_extractions
    perception_media_items perception_media_links perception_search_terms
    perception_search_index_state perception_deletions perception_deletion_scopes
    perception_command_utterances owner_place_names`,
  ),
  ...kept(
    "other-source",
    `payloads audit_records external_memory_proposals
    external_memory_proposal_keys external_memory_proposal_unkeyed mcp_sync_entries
    mcp_sync_versions mcp_sync_attention mcp_sync_attention_entries mcp_sync_deletion_days
    mcp_projects mcp_project_names mcp_connection_usage_daily github_repository_monitors
    github_webhook_receipts github_coverage_gaps github_history_policy_operations
    source_insights proactive_processed_messages proactive_pushes
    decision_ledger_payloads decision_prereviews decision_signals`,
  ),
  ...kept(
    "fixed-lists",
    `decision_ledger_kinds decision_ledger_outcomes memory_change_batch_kinds
    memory_change_batch_rule_actions memory_change_flag_kinds model_usage_purposes
    owner_skill_sources skill_trial_states paired_device_kinds paired_device_release_channels thread_artifact_sources`,
  ),
});
