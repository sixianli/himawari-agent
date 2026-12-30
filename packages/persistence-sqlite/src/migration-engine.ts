import { createHash } from "node:crypto";
import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync } from "node:fs";
import { readFile as readFileAsync } from "node:fs/promises";
import { hostname } from "node:os";
import path from "node:path";
import BetterSqlite3 from "better-sqlite3";
import { isRetiredName, olderReleaseBreaks, readSchemaShape } from "./schema-shape.ts";

export const MINIMUM_SQLITE_VERSION = "3.51.3" as const;
export const MIGRATION_PHASES = ["expand", "backfill", "verify", "contract"] as const;

export type MigrationPhase = (typeof MIGRATION_PHASES)[number];
export type SqliteDatabase = InstanceType<typeof BetterSqlite3>;

export const SQLITE_MIGRATION_ERROR_CODES = Object.freeze({
  DEFINITION_GAP: "SQLITE_MIGRATION_DEFINITION_GAP",
  DEFINITION_INVALID: "SQLITE_MIGRATION_DEFINITION_INVALID",
  DIGEST_MISMATCH: "SQLITE_MIGRATION_DIGEST_MISMATCH",
  UNKNOWN_APPLIED_MIGRATION: "SQLITE_MIGRATION_UNKNOWN_APPLIED",
  LEDGER_GAP: "SQLITE_MIGRATION_LEDGER_GAP",
  SNAPSHOT_REQUIRED: "SQLITE_MIGRATION_SNAPSHOT_REQUIRED",
  SNAPSHOT_INVALID: "SQLITE_MIGRATION_SNAPSHOT_INVALID",
  REHEARSAL_INVALID: "SQLITE_MIGRATION_REHEARSAL_INVALID",
  OLDER_RELEASE_SHUT_OUT: "SQLITE_MIGRATION_OLDER_RELEASE_SHUT_OUT",
  WRITER_TOO_OLD: "SQLITE_MIGRATION_WRITER_TOO_OLD",
  SCHEMA_NOT_CURRENT: "SQLITE_MIGRATION_SCHEMA_NOT_CURRENT",
  UNMANAGED_SCHEMA: "SQLITE_MIGRATION_UNMANAGED_SCHEMA",
  SQLITE_VERSION_UNSAFE: "SQLITE_MIGRATION_SQLITE_VERSION_UNSAFE",
  INTEGRITY_CHECK_FAILED: "SQLITE_MIGRATION_INTEGRITY_CHECK_FAILED",
} as const);

export type SqliteMigrationErrorCode =
  (typeof SQLITE_MIGRATION_ERROR_CODES)[keyof typeof SQLITE_MIGRATION_ERROR_CODES];

export class SqliteMigrationError extends Error {
  readonly code: SqliteMigrationErrorCode;
  readonly details: Readonly<Record<string, string>>;

  constructor(
    code: SqliteMigrationErrorCode,
    message: string,
    details: Readonly<Record<string, string>> = {},
  ) {
    super(message);
    this.name = "SqliteMigrationError";
    this.code = code;
    this.details = Object.freeze({ ...details });
  }
}

export interface MigrationDefinition {
  readonly id: string;
  readonly sequence: number;
  readonly name: string;
  readonly changeSet: string;
  readonly phase: MigrationPhase;
  readonly sql: string;
  readonly digest: string;
  readonly rebuilds?: readonly string[];
  readonly retires?: readonly string[];
}

export interface MigrationLedgerRecord {
  readonly id: string;
  readonly sequence: number;
  readonly name: string;
  readonly phase: MigrationPhase;
  readonly digest: string;
  readonly appliedAt: string;
}

export interface VerifiedMigrationSnapshot {
  readonly host: string;
  readonly sourceDatabasePath: string;
  readonly snapshotPath: string;
  readonly schemaSequence: number;
  readonly schemaFingerprint: string;
  readonly digest: string;
  readonly verifiedAt: string;
}

export interface RehearsedMigrations {
  readonly migrationIds: readonly string[];
  readonly schemaFingerprint: string;
}

export interface AppliedMigration {
  readonly id: string;
  readonly milliseconds: number;
  readonly retires: readonly string[];
  readonly olderReleaseBreaks: readonly string[];
}

export interface MigrationResult {
  readonly appliedSequences: readonly number[];
  readonly currentSequence: number;
}

export interface MigrationIdentity {
  readonly id: string;
  readonly digest: string;
}

export interface SchemaIdentity {
  readonly count: number;
  readonly ids: readonly string[];
  readonly fingerprint: string;
}

const bundledMigrationFiles = [
  {
    sequence: 1,
    name: "initial_product_schema",
    changeSet: "initial-product-schema",
    phase: "expand" as const,
    file: "0001_initial_product_schema.sql",
  },
  {
    sequence: 2,
    name: "storage_health_samples",
    changeSet: "storage-health-samples",
    phase: "expand" as const,
    file: "0002_storage_health_samples.sql",
  },
  {
    sequence: 3,
    name: "product_state_transaction_expand",
    changeSet: "product-state-transaction",
    phase: "expand" as const,
    file: "0003_product_state_transaction_expand.sql",
  },
  {
    sequence: 4,
    name: "product_state_transaction_backfill",
    changeSet: "product-state-transaction",
    phase: "backfill" as const,
    file: "0004_product_state_transaction_backfill.sql",
  },
  {
    sequence: 5,
    name: "product_state_transaction_verify",
    changeSet: "product-state-transaction",
    phase: "verify" as const,
    file: "0005_product_state_transaction_verify.sql",
  },
  {
    sequence: 6,
    name: "product_state_transaction_contract",
    changeSet: "product-state-transaction",
    phase: "contract" as const,
    file: "0006_product_state_transaction_contract.sql",
  },
  {
    sequence: 7,
    name: "durable_repository_records",
    changeSet: "durable-repository-records",
    phase: "expand" as const,
    file: "0007_durable_repository_records.sql",
  },
  {
    sequence: 8,
    name: "payload_envelope_metadata",
    changeSet: "payload-envelope-metadata",
    phase: "expand" as const,
    file: "0008_payload_envelope_metadata.sql",
  },
  {
    sequence: 9,
    name: "durable_background_recovery",
    changeSet: "durable-background-recovery",
    phase: "expand" as const,
    file: "0009_durable_background_recovery.sql",
  },
  {
    sequence: 10,
    name: "identity_bindings",
    changeSet: "identity-bindings",
    phase: "expand" as const,
    file: "0010_identity_bindings.sql",
  },
  {
    sequence: 11,
    name: "memory_projection_reliability",
    changeSet: "memory-projection-reliability",
    phase: "expand" as const,
    file: "0011_memory_projection_reliability.sql",
  },
  {
    sequence: 12,
    name: "sensitive_memory_approvals",
    changeSet: "sensitive-memory-approvals",
    phase: "expand" as const,
    file: "0012_sensitive_memory_approvals.sql",
  },
  {
    sequence: 13,
    name: "thread_distillation",
    changeSet: "thread-distillation",
    phase: "expand" as const,
    file: "0013_thread_distillation.sql",
  },
  {
    sequence: 14,
    name: "governed_authorization_and_github_history",
    changeSet: "governed-authorization-and-github-history",
    phase: "expand" as const,
    file: "0014_governed_authorization_and_github_history.sql",
  },
  {
    sequence: 15,
    name: "thread_lifecycle_and_search",
    changeSet: "thread-lifecycle-and-search",
    phase: "expand" as const,
    file: "0015_thread_lifecycle_and_search.sql",
  },
  {
    sequence: 16,
    name: "thread_gateway_events",
    changeSet: "thread-finished-runs",
    phase: "expand" as const,
    file: "0016_thread_gateway_events.sql",
  },
  {
    sequence: 17,
    name: "governance_mutation_receipts",
    changeSet: "governance-mutation-receipts",
    phase: "expand" as const,
    file: "0017_governance_mutation_receipts.sql",
  },
  {
    sequence: 18,
    name: "run_coordination_checkpoints",
    changeSet: "run-coordination-checkpoints",
    phase: "contract" as const,
    file: "0018_run_coordination_checkpoints.sql",
  },
  {
    sequence: 19,
    name: "run_payload_artifacts",
    changeSet: "run-payload-artifacts",
    phase: "contract" as const,
    file: "0019_run_payload_artifacts.sql",
  },
  {
    sequence: 20,
    name: "capability_invocation_receipts",
    changeSet: "capability-invocation-receipts",
    phase: "contract" as const,
    file: "0020_capability_invocation_receipts.sql",
  },
  {
    sequence: 21,
    name: "run_execution_leases",
    changeSet: "run-execution-leases",
    phase: "contract" as const,
    file: "0021_run_execution_leases.sql",
  },
  {
    sequence: 22,
    name: "model_budget_ledger",
    changeSet: "model-budget-ledger",
    phase: "contract" as const,
    file: "0022_model_budget_ledger.sql",
  },
  {
    sequence: 23,
    name: "model_invocation_identities",
    changeSet: "model-invocation-identities",
    phase: "contract" as const,
    file: "0023_model_invocation_identities.sql",
  },
  {
    sequence: 24,
    name: "embedding_invocation_source",
    changeSet: "embedding-invocation-source",
    phase: "contract" as const,
    file: "0024_embedding_invocation_source.sql",
  },
  {
    sequence: 25,
    name: "memory_projection_budget",
    changeSet: "memory-projection-budget",
    phase: "contract" as const,
    file: "0025_memory_projection_budget.sql",
  },
  {
    sequence: 26,
    name: "durable_runtime_suspension",
    changeSet: "durable-runtime-suspension",
    phase: "contract" as const,
    file: "0026_durable_runtime_suspension.sql",
  },
  {
    sequence: 27,
    name: "sandbox_job_observations",
    changeSet: "sandbox-job-observations",
    phase: "contract" as const,
    file: "0027_sandbox_job_observations.sql",
  },
  {
    sequence: 28,
    name: "sandbox_execution_resources",
    changeSet: "sandbox-execution-resources",
    phase: "contract" as const,
    file: "0028_sandbox_execution_resources.sql",
  },
  {
    sequence: 29,
    name: "sandbox_execution_preparation",
    changeSet: "sandbox-execution-preparation",
    phase: "contract" as const,
    file: "0029_sandbox_execution_preparation.sql",
  },
  {
    sequence: 30,
    name: "run_model_selection",
    changeSet: "run-model-selection",
    phase: "expand" as const,
    file: "0030_run_model_selection.sql",
  },
  {
    sequence: 31,
    name: "built_in_identity",
    changeSet: "built-in-identity",
    phase: "expand" as const,
    file: "0031_built_in_identity.sql",
  },
  {
    sequence: 32,
    name: "runtime_history",
    changeSet: "runtime-history",
    phase: "expand" as const,
    file: "0032_runtime_history.sql",
  },
  {
    sequence: 33,
    name: "sandbox_release_receipts",
    changeSet: "sandbox-release-receipts",
    phase: "expand" as const,
    file: "0033_sandbox_release_receipts.sql",
  },
  {
    sequence: 34,
    name: "authorization_reservations",
    changeSet: "authorization-reservations",
    phase: "expand" as const,
    file: "0034_authorization_reservations.sql",
  },
  {
    sequence: 35,
    name: "workspace_admission_queue",
    changeSet: "workspace-admission-queue",
    phase: "expand" as const,
    file: "0035_workspace_admission_queue.sql",
  },
  {
    sequence: 36,
    name: "fixed_file_scope_contract",
    changeSet: "fixed-file-scope-contract",
    phase: "expand" as const,
    file: "0036_fixed_file_scope_contract.sql",
  },
  {
    sequence: 37,
    name: "fixed_file_recovery_artifacts",
    changeSet: "fixed-file-recovery-artifacts",
    phase: "expand" as const,
    file: "0037_fixed_file_recovery_artifacts.sql",
  },
  {
    sequence: 38,
    name: "private_network_scope_contract",
    changeSet: "private-network-scope-contract",
    phase: "expand" as const,
    file: "0038_private_network_scope_contract.sql",
  },
  {
    sequence: 39,
    name: "automatic_action_reviews",
    changeSet: "automatic-action-reviews",
    phase: "expand" as const,
    file: "0039_automatic_action_reviews.sql",
  },
  {
    sequence: 40,
    name: "sandbox_reservation_stop_fence",
    changeSet: "sandbox-reservation-stop-fence",
    phase: "expand" as const,
    file: "0040_sandbox_reservation_stop_fence.sql",
  },
  {
    sequence: 41,
    name: "sandbox_reservation_release_receipts",
    changeSet: "sandbox-reservation-release-receipts",
    phase: "expand" as const,
    file: "0041_sandbox_reservation_release_receipts.sql",
  },
  {
    sequence: 42,
    name: "sandbox_resource_incidents",
    changeSet: "sandbox-resource-incidents",
    phase: "expand" as const,
    file: "0042_sandbox_resource_incidents.sql",
  },
  {
    sequence: 43,
    name: "sandbox_recovery_scheduling",
    changeSet: "sandbox-recovery-scheduling",
    phase: "expand" as const,
    file: "0043_sandbox_recovery_scheduling.sql",
  },
  {
    sequence: 44,
    name: "sandbox_queue_authority_bindings",
    changeSet: "sandbox-queue-authority-bindings",
    phase: "expand" as const,
    file: "0044_sandbox_queue_authority_bindings.sql",
  },
  {
    sequence: 45,
    name: "queued_tool_batch_recovery",
    changeSet: "queued-tool-batch-recovery",
    phase: "expand" as const,
    file: "0045_queued_tool_batch_recovery.sql",
  },
  {
    sequence: 46,
    name: "directory_move_contract",
    changeSet: "directory-move-contract",
    phase: "expand" as const,
    file: "0046_directory_move_contract.sql",
  },
  {
    sequence: 47,
    name: "workspace_copy_contract",
    changeSet: "workspace-copy-contract",
    phase: "expand" as const,
    file: "0047_workspace_copy_contract.sql",
  },
  {
    sequence: 48,
    name: "task_execution_environments",
    changeSet: "task-execution-environments",
    phase: "expand" as const,
    file: "0048_task_execution_environments.sql",
  },
  {
    sequence: 49,
    name: "thread_title_budget",
    changeSet: "thread-title-budget",
    phase: "contract" as const,
    file: "0049_thread_title_budget.sql",
  },
  {
    sequence: 50,
    name: "sandbox_reservation_administration",
    changeSet: "sandbox-reservation-administration",
    phase: "contract" as const,
    file: "0050_sandbox_reservation_administration.sql",
  },
  {
    sequence: 51,
    name: "srt_task_environment_release",
    changeSet: "srt-task-environment-release",
    phase: "contract" as const,
    file: "0051_srt_task_environment_release.sql",
  },
  {
    sequence: 52,
    name: "memory_engine",
    changeSet: "memory-engine",
    phase: "expand" as const,
    file: "0052_memory_engine.sql",
  },
  {
    sequence: 53,
    name: "memory_episodes",
    changeSet: "memory-episodes",
    phase: "expand" as const,
    file: "0053_memory_episodes.sql",
  },
  {
    sequence: 54,
    name: "memory_consolidation",
    changeSet: "memory-consolidation",
    phase: "expand" as const,
    file: "0054_memory_consolidation.sql",
  },
  {
    sequence: 55,
    name: "memory_reminders",
    changeSet: "memory-reminders",
    phase: "expand" as const,
    file: "0055_memory_reminders.sql",
  },
  {
    sequence: 56,
    name: "authority_revision",
    changeSet: "authority-revision",
    phase: "expand" as const,
    file: "0056_authority_revision.sql",
  },
  {
    sequence: 57,
    name: "memory_page",
    changeSet: "memory-page",
    phase: "expand" as const,
    file: "0057_memory_page.sql",
  },
  {
    sequence: 58,
    name: "web_push",
    changeSet: "web-push",
    phase: "expand" as const,
    file: "0058_web_push.sql",
  },
  {
    sequence: 59,
    name: "run_background_holds",
    changeSet: "run-background-holds",
    phase: "expand" as const,
    file: "0059_run_background_holds.sql",
  },
  {
    sequence: 60,
    name: "thread_artifacts",
    changeSet: "thread-artifacts",
    phase: "expand" as const,
    file: "0060_thread_artifacts.sql",
  },
  {
    sequence: 61,
    name: "web_push_feedback",
    changeSet: "web-push-feedback",
    phase: "expand" as const,
    file: "0061_web_push_feedback.sql",
  },
  {
    sequence: 62,
    name: "proactive_checks",
    changeSet: "proactive-checks",
    phase: "expand" as const,
    file: "0062_proactive_checks.sql",
  },
  {
    sequence: 63,
    name: "owner_preferences",
    changeSet: "owner-preferences",
    phase: "expand" as const,
    file: "0063_owner_preferences.sql",
  },
  {
    sequence: 64,
    name: "uploaded_thread_files",
    changeSet: "uploaded-thread-files",
    phase: "expand" as const,
    file: "0064_uploaded_thread_files.sql",
  },
  {
    sequence: 65,
    name: "memory_history",
    changeSet: "memory-history",
    phase: "expand" as const,
    file: "0065_memory_history.sql",
  },
  {
    sequence: 66,
    name: "memory_profile_pins",
    changeSet: "memory-profile-pins",
    phase: "expand" as const,
    file: "0066_memory_profile_pins.sql",
  },
  {
    sequence: 67,
    name: "owner_preferences_everywhere",
    changeSet: "owner-preferences-everywhere",
    phase: "expand" as const,
    file: "0067_owner_preferences_everywhere.sql",
  },
  {
    sequence: 68,
    name: "model_usage_observations",
    changeSet: "model-usage-observations",
    phase: "expand" as const,
    file: "0068_model_usage_observations.sql",
  },
  {
    sequence: 69,
    name: "decision_ledger",
    changeSet: "decision-ledger",
    phase: "expand" as const,
    file: "0069_decision_ledger.sql",
  },
  {
    sequence: 70,
    name: "decision_ledger_payloads",
    changeSet: "decision-ledger-payloads",
    phase: "expand" as const,
    file: "0070_decision_ledger_payloads.sql",
  },
  {
    sequence: 71,
    name: "web_push_account_kinds",
    changeSet: "web-push-account-kinds",
    phase: "expand" as const,
    file: "0071_web_push_account_kinds.sql",
  },
  {
    sequence: 72,
    name: "thread_artifact_deleted_at",
    changeSet: "thread-artifact-deleted-at",
    phase: "expand" as const,
    file: "0072_thread_artifact_deleted_at.sql",
  },
  {
    sequence: 73,
    name: "muse_reference_paired_message",
    changeSet: "muse-reference-paired-message",
    phase: "expand" as const,
    file: "0073_muse_reference_paired_message.sql",
  },
  {
    sequence: 74,
    name: "ledger_observation",
    changeSet: "ledger-observation",
    phase: "expand" as const,
    file: "0074_ledger_observation.sql",
  },
  {
    sequence: 75,
    name: "muse_intake",
    changeSet: "muse-intake",
    phase: "expand" as const,
    file: "0075_muse_intake.sql",
  },
  {
    sequence: 76,
    name: "proactive_processed_received_at",
    changeSet: "proactive-processed-received-at",
    phase: "expand" as const,
    file: "0076_proactive_processed_received_at.sql",
  },
  {
    sequence: 77,
    name: "thread_prompt_bundles",
    changeSet: "thread-prompt-bundles",
    phase: "expand" as const,
    file: "0077_thread_prompt_bundles.sql",
  },
  {
    sequence: 78,
    name: "sensitive_interceptions",
    changeSet: "sensitive-interceptions",
    phase: "expand" as const,
    file: "0078_sensitive_interceptions.sql",
  },
  {
    sequence: 79,
    name: "muse_intake_gmail_message",
    changeSet: "muse-intake-gmail-message",
    phase: "expand" as const,
    file: "0079_muse_intake_gmail_message.sql",
  },
  {
    sequence: 80,
    name: "decision_signals",
    changeSet: "decision-signals",
    phase: "expand" as const,
    file: "0080_decision_signals.sql",
  },
  {
    sequence: 81,
    name: "proactive_push_backoff",
    changeSet: "proactive-push-backoff",
    phase: "expand" as const,
    file: "0081_proactive_push_backoff.sql",
  },
  {
    sequence: 82,
    name: "gap_case_marks",
    changeSet: "gap-case-marks",
    phase: "expand" as const,
    file: "0082_gap_case_marks.sql",
  },
  {
    sequence: 83,
    name: "model_invocation_owner_lost",
    changeSet: "model-invocation-owner-lost",
    phase: "expand" as const,
    file: "0083_model_invocation_owner_lost.sql",
  },
  {
    sequence: 84,
    name: "memory_consolidation_basis",
    changeSet: "memory-consolidation-basis",
    phase: "expand" as const,
    file: "0084_memory_consolidation_basis.sql",
  },
  {
    sequence: 85,
    name: "memory_reminder_cancelled",
    changeSet: "memory-reminder-cancelled",
    phase: "expand" as const,
    file: "0085_memory_reminder_cancelled.sql",
  },
  {
    sequence: 86,
    name: "rule_book",
    changeSet: "rule-book",
    phase: "expand" as const,
    file: "0086_rule_book.sql",
  },
  {
    sequence: 87,
    name: "rule_book_memory_link",
    changeSet: "rule-book-memory-link",
    phase: "expand" as const,
    file: "0087_rule_book_memory_link.sql",
  },
  {
    sequence: 88,
    name: "memory_capture_backlog",
    changeSet: "memory-capture-backlog",
    phase: "expand" as const,
    file: "0088_memory_capture_backlog.sql",
  },
  {
    sequence: 89,
    name: "consolidation_hold",
    changeSet: "consolidation-hold",
    phase: "expand" as const,
    file: "0089_consolidation_hold.sql",
  },
  {
    sequence: 90,
    name: "memory_checkup",
    changeSet: "memory-checkup",
    phase: "expand" as const,
    file: "0090_memory_checkup.sql",
  },
  {
    sequence: 91,
    name: "decision_prereviews",
    changeSet: "decision-prereviews",
    phase: "expand" as const,
    file: "0091_decision_prereviews.sql",
  },
  {
    sequence: 92,
    name: "real_eval",
    changeSet: "real-eval",
    phase: "expand" as const,
    file: "0092_real_eval.sql",
  },
  {
    sequence: 93,
    name: "external_memory_proposals",
    changeSet: "external-memory-proposals",
    phase: "expand" as const,
    file: "0093_external_memory_proposals.sql",
  },
  {
    sequence: 94,
    name: "memory_conversation_review",
    changeSet: "memory-conversation-review",
    phase: "expand" as const,
    file: "0094_memory_conversation_review.sql",
  },
  {
    sequence: 95,
    name: "correction_propagation",
    changeSet: "correction-propagation",
    phase: "expand" as const,
    file: "0095_correction_propagation.sql",
  },
] as const;

export const LEGACY_MIGRATION_COUNT: number = bundledMigrationFiles.length;

const TIMESTAMPED_MIGRATION_FILE = /^(\d{14})_([a-z][a-z0-9_]*)\.sql$/;
const MIGRATION_META_FILE = /^(\d{14})_([a-z][a-z0-9_]*)\.meta\.json$/;
const MIGRATION_FILE_SYNC_DIRECTORY = new URL("./migrations/", import.meta.url);

function legacyMigrationId(sequence: number): string {
  return String(sequence).padStart(4, "0");
}

export const LATEST_MIGRATION_SEQUENCE: number =
  LEGACY_MIGRATION_COUNT +
  readdirSync(MIGRATION_FILE_SYNC_DIRECTORY).filter((name) => TIMESTAMPED_MIGRATION_FILE.test(name))
    .length;

export function migrationSetFingerprint(entries: readonly MigrationIdentity[]): string {
  const lines = [...entries]
    .sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0))
    .map((entry) => `${entry.id} ${entry.digest}\n`);
  return sha256(`himawari.migration-set.v1\n${lines.join("")}`);
}

export function bundledMigrationIdentities(
  directory: URL = MIGRATION_FILE_SYNC_DIRECTORY,
): readonly MigrationIdentity[] {
  const entries = [
    ...bundledMigrationFiles.map((metadata) => ({
      id: legacyMigrationId(metadata.sequence),
      file: metadata.file,
    })),
    ...readdirSync(directory).flatMap((file) => {
      if (bundledMigrationFiles.some((metadata) => metadata.file === file)) return [];
      if (MIGRATION_META_FILE.test(file)) return [];
      const match = TIMESTAMPED_MIGRATION_FILE.exec(file);
      if (!match) {
        throw new SqliteMigrationError(
          SQLITE_MIGRATION_ERROR_CODES.DEFINITION_INVALID,
          `Unrecognized file in the migration directory: ${file}`,
          { file },
        );
      }
      return [{ id: match[1] as string, file }];
    }),
  ];
  return entries.map((entry) => ({
    id: entry.id,
    digest: sha256(readFileSync(new URL(entry.file, directory), "utf8")),
  }));
}

export function bundledSchemaFingerprint(directory: URL = MIGRATION_FILE_SYNC_DIRECTORY): string {
  return migrationSetFingerprint(bundledMigrationIdentities(directory));
}

export function describeMigrationSet(migrations: readonly MigrationDefinition[]): SchemaIdentity {
  return Object.freeze({
    count: migrations.length,
    ids: Object.freeze(migrations.map((migration) => migration.id).sort()),
    fingerprint: migrationSetFingerprint(migrations),
  });
}

function sha256(content: string | Uint8Array): string {
  return createHash("sha256").update(content).digest("hex");
}

const FILE_DIGEST_CHUNK_BYTES = 8 * 1024 * 1024;

function fileSha256(filePath: string): string {
  const hash = createHash("sha256");
  const chunk = Buffer.allocUnsafe(FILE_DIGEST_CHUNK_BYTES);
  const descriptor = openSync(filePath, "r");
  try {
    for (;;) {
      const read = readSync(descriptor, chunk, 0, chunk.length, null);
      if (read === 0) break;
      hash.update(chunk.subarray(0, read));
    }
  } finally {
    closeSync(descriptor);
  }
  return hash.digest("hex");
}

function compareVersions(left: string, right: string): number {
  const leftParts = left.split(".").map(Number);
  const rightParts = right.split(".").map(Number);
  for (let index = 0; index < Math.max(leftParts.length, rightParts.length); index += 1) {
    const difference = (leftParts[index] ?? 0) - (rightParts[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

function validateDefinitions(migrations: readonly MigrationDefinition[]): void {
  const phases = new Set<string>(MIGRATION_PHASES);
  const phaseOrder = new Map(MIGRATION_PHASES.map((phase, index) => [phase, index]));
  const lastPhaseByChangeSet = new Map<string, number>();
  const seenIds = new Set<string>();
  let lastTimestampId = "";
  for (const [index, migration] of migrations.entries()) {
    const expectedSequence = index + 1;
    if (migration.sequence !== expectedSequence) {
      throw new SqliteMigrationError(
        SQLITE_MIGRATION_ERROR_CODES.DEFINITION_GAP,
        `Expected migration sequence ${expectedSequence}, received ${migration.sequence}`,
        { expectedSequence: String(expectedSequence), actualSequence: String(migration.sequence) },
      );
    }
    const legacyPosition = expectedSequence <= LEGACY_MIGRATION_COUNT;
    const idValid = legacyPosition
      ? migration.id === legacyMigrationId(expectedSequence)
      : /^\d{14}$/.test(migration.id) && migration.id > lastTimestampId;
    if (!idValid || seenIds.has(migration.id)) {
      throw new SqliteMigrationError(
        SQLITE_MIGRATION_ERROR_CODES.DEFINITION_INVALID,
        `Migration ${migration.sequence} has an invalid, duplicate or out-of-order id`,
        { sequence: String(migration.sequence), id: migration.id },
      );
    }
    seenIds.add(migration.id);
    if (!legacyPosition) lastTimestampId = migration.id;
    if (
      !/^[a-z][a-z0-9_]*$/.test(migration.name) ||
      !/^[a-z][a-z0-9-]*$/.test(migration.changeSet) ||
      !phases.has(migration.phase)
    ) {
      throw new SqliteMigrationError(
        SQLITE_MIGRATION_ERROR_CODES.DEFINITION_INVALID,
        `Migration ${migration.sequence} has invalid immutable metadata`,
        { sequence: String(migration.sequence), name: migration.name, phase: migration.phase },
      );
    }
    const currentPhase = phaseOrder.get(migration.phase) ?? -1;
    const lastPhase = lastPhaseByChangeSet.get(migration.changeSet) ?? -1;
    if (currentPhase < lastPhase) {
      throw new SqliteMigrationError(
        SQLITE_MIGRATION_ERROR_CODES.DEFINITION_INVALID,
        `Migration change set ${migration.changeSet} moves backward from a later phase`,
        { sequence: String(migration.sequence), changeSet: migration.changeSet },
      );
    }
    lastPhaseByChangeSet.set(migration.changeSet, currentPhase);
    const actualDigest = sha256(migration.sql);
    if (actualDigest !== migration.digest) {
      throw new SqliteMigrationError(
        SQLITE_MIGRATION_ERROR_CODES.DIGEST_MISMATCH,
        `Migration ${migration.sequence} SQL no longer matches its digest`,
        { sequence: String(migration.sequence), expected: migration.digest, actual: actualDigest },
      );
    }
  }
}

function applicationTables(database: SqliteDatabase): readonly string[] {
  return database
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
    .all()
    .map((row) => (row as { name: string }).name);
}

function ensureInternalSchema(database: SqliteDatabase): void {
  const existingTables = applicationTables(database);
  if (existingTables.length > 0 && !existingTables.includes("schema_migration_ledger")) {
    throw new SqliteMigrationError(
      SQLITE_MIGRATION_ERROR_CODES.UNMANAGED_SCHEMA,
      "Refusing to adopt a database that has product tables without a migration ledger",
      { tables: [...existingTables].sort().join(",") },
    );
  }

  database.exec(`
    CREATE TABLE IF NOT EXISTS schema_migration_ledger (
      sequence INTEGER PRIMARY KEY CHECK (sequence >= 1),
      name TEXT NOT NULL,
      phase TEXT NOT NULL CHECK (phase IN ('expand', 'backfill', 'verify', 'contract')),
      digest TEXT NOT NULL,
      applied_at TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS schema_metadata (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    ) STRICT;
  `);
}

export function readMigrationLedger(database: SqliteDatabase): readonly MigrationLedgerRecord[] {
  const hasLedger = applicationTables(database).includes("schema_migration_ledger");
  if (!hasLedger) return [];
  const hasIdColumn = ledgerHasIdColumn(database);
  const rows = database
    .prepare(
      `SELECT sequence, name, phase, digest, applied_at AS appliedAt, ${hasIdColumn ? "migration_id" : "NULL"} AS migrationId FROM schema_migration_ledger ORDER BY sequence`,
    )
    .all() as (Omit<MigrationLedgerRecord, "id"> & { migrationId: string | null })[];
  return rows.map(({ migrationId, ...record }) => ({
    id: migrationId ?? legacyMigrationId(record.sequence),
    ...record,
  }));
}

function ledgerHasIdColumn(database: SqliteDatabase): boolean {
  return (
    database
      .prepare(
        "SELECT 1 FROM pragma_table_info('schema_migration_ledger') WHERE name = 'migration_id'",
      )
      .pluck()
      .get() === 1
  );
}

function ensureLedgerIdColumn(database: SqliteDatabase): void {
  if (!ledgerHasIdColumn(database)) {
    database.exec("ALTER TABLE schema_migration_ledger ADD COLUMN migration_id TEXT");
  }
  database.exec(
    "CREATE UNIQUE INDEX IF NOT EXISTS schema_migration_ledger_migration_id ON schema_migration_ledger (migration_id) WHERE migration_id IS NOT NULL",
  );
}

export function readSchemaIdentity(database: SqliteDatabase): SchemaIdentity {
  const ledger = readMigrationLedger(database);
  return Object.freeze({
    count: ledger.length,
    ids: Object.freeze(ledger.map((record) => record.id).sort()),
    fingerprint: migrationSetFingerprint(ledger),
  });
}

function validateLedger(
  ledger: readonly MigrationLedgerRecord[],
  migrations: readonly MigrationDefinition[],
  minimumWriterSequence: number,
): void {
  const definitions = new Map(migrations.map((migration) => [migration.id, migration]));
  const applied = new Set(ledger.map((record) => record.id));
  const everyDefinitionApplied = migrations.every((migration) => applied.has(migration.id));
  for (const [index, record] of ledger.entries()) {
    const expectedSequence = index + 1;
    if (record.sequence !== expectedSequence) {
      throw new SqliteMigrationError(
        SQLITE_MIGRATION_ERROR_CODES.LEDGER_GAP,
        `Migration ledger has a gap before sequence ${record.sequence}`,
        { expectedSequence: String(expectedSequence), actualSequence: String(record.sequence) },
      );
    }
    const definition = definitions.get(record.id);
    if (!definition) {
      if (everyDefinitionApplied && record.sequence > minimumWriterSequence) continue;
      throw new SqliteMigrationError(
        SQLITE_MIGRATION_ERROR_CODES.UNKNOWN_APPLIED_MIGRATION,
        `Database contains unknown migration ${record.sequence}`,
        { sequence: String(record.sequence), id: record.id, name: record.name },
      );
    }
    if (
      definition.name !== record.name ||
      definition.phase !== record.phase ||
      definition.digest !== record.digest
    ) {
      throw new SqliteMigrationError(
        SQLITE_MIGRATION_ERROR_CODES.DIGEST_MISMATCH,
        `Applied migration ${record.sequence} does not match the immutable definition`,
        {
          sequence: String(record.sequence),
          expectedDigest: definition.digest,
          actualDigest: record.digest,
        },
      );
    }
  }
}

function readMetadataNumber(database: SqliteDatabase, key: string): number {
  const value = database
    .prepare("SELECT value FROM schema_metadata WHERE key = ?")
    .pluck()
    .get(key);
  return value === undefined ? 0 : Number(value);
}

function writeSchemaMetadata(
  database: SqliteDatabase,
  sequence: number,
  minimumWriterSequence: number,
  updatedAt: string,
): void {
  const statement = database.prepare(`
    INSERT INTO schema_metadata (key, value, updated_at)
    VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
  `);
  statement.run("current_sequence", String(sequence), updatedAt);
  statement.run("minimum_writer_sequence", String(minimumWriterSequence), updatedAt);
}

const CHANGES_EXISTING_SCHEMA = /\b(?:DROP|ALTER)\b/iu;

function verifyRehearsal(
  database: SqliteDatabase,
  rehearsed: RehearsedMigrations,
  migrations: readonly MigrationDefinition[],
  pending: readonly MigrationDefinition[],
): void {
  const passed = new Set(rehearsed.migrationIds);
  const missing = pending.filter((migration) => !passed.has(migration.id));
  if (missing.length === 0 && rehearsed.schemaFingerprint === migrationSetFingerprint(migrations))
    return;
  throw new SqliteMigrationError(
    SQLITE_MIGRATION_ERROR_CODES.REHEARSAL_INVALID,
    "The rehearsal on a copy did not run the migrations that are waiting here",
    { databasePath: database.name, missing: missing.map(({ id }) => id).join(",") },
  );
}

function verifySnapshot(
  database: SqliteDatabase,
  snapshot: VerifiedMigrationSnapshot | undefined,
  currentSequence: number,
): void {
  if (!snapshot) {
    throw new SqliteMigrationError(
      SQLITE_MIGRATION_ERROR_CODES.SNAPSHOT_REQUIRED,
      "An existing schema must have a verified same-host snapshot before migration",
      { currentSequence: String(currentSequence) },
    );
  }
  let snapshotDigest: string;
  try {
    snapshotDigest = fileSha256(snapshot.snapshotPath);
  } catch (error) {
    throw new SqliteMigrationError(
      SQLITE_MIGRATION_ERROR_CODES.SNAPSHOT_INVALID,
      "The pre-migration snapshot cannot be read",
      { cause: error instanceof Error ? error.message : "unknown" },
    );
  }
  if (
    snapshot.host !== hostname() ||
    snapshot.sourceDatabasePath !== database.name ||
    snapshot.schemaSequence !== currentSequence ||
    snapshot.schemaFingerprint !== readSchemaIdentity(database).fingerprint ||
    snapshotDigest !== snapshot.digest
  ) {
    throw new SqliteMigrationError(
      SQLITE_MIGRATION_ERROR_CODES.SNAPSHOT_INVALID,
      "The pre-migration snapshot does not match the current database and ledger",
      {
        databasePath: database.name,
        snapshotSource: snapshot.sourceDatabasePath,
        currentSequence: String(currentSequence),
        snapshotSequence: String(snapshot.schemaSequence),
      },
    );
  }
  const snapshotDatabase = new BetterSqlite3(snapshot.snapshotPath, {
    readonly: true,
    fileMustExist: true,
  });
  try {
    if (snapshotDatabase.pragma("integrity_check", { simple: true }) !== "ok") {
      throw new SqliteMigrationError(
        SQLITE_MIGRATION_ERROR_CODES.SNAPSHOT_INVALID,
        "The pre-migration snapshot failed integrity_check",
      );
    }
    const snapshotLedger = readMigrationLedger(snapshotDatabase);
    const snapshotSequence = snapshotLedger.at(-1)?.sequence ?? 0;
    if (
      snapshotSequence !== snapshot.schemaSequence ||
      migrationSetFingerprint(snapshotLedger) !== snapshot.schemaFingerprint
    ) {
      throw new SqliteMigrationError(
        SQLITE_MIGRATION_ERROR_CODES.SNAPSHOT_INVALID,
        "The pre-migration snapshot ledger does not match its declared sequence",
        {
          declaredSequence: String(snapshot.schemaSequence),
          actualSequence: String(snapshotSequence),
        },
      );
    }
  } finally {
    snapshotDatabase.close();
  }
}

export function applyMigrations(
  database: SqliteDatabase,
  migrations: readonly MigrationDefinition[],
  options: {
    readonly snapshot?: VerifiedMigrationSnapshot;
    readonly rehearsed?: RehearsedMigrations;
    readonly onApplied?: (migration: AppliedMigration) => void;
  } = {},
): MigrationResult {
  validateDefinitions(migrations);
  ensureInternalSchema(database);
  const ledger = readMigrationLedger(database);
  let minimumWriterSequence = readMetadataNumber(database, "minimum_writer_sequence");
  validateLedger(ledger, migrations, minimumWriterSequence);
  const currentSequence = ledger.length;
  const appliedIds = new Set(ledger.map((record) => record.id));
  const pending = migrations.filter((migration) => !appliedIds.has(migration.id));

  if (pending.length === 0) {
    assertWritableSchema(database, migrations.length, migrations);
    return { appliedSequences: [], currentSequence };
  }
  const rehearsed = options.snapshot ? undefined : options.rehearsed;
  if (currentSequence > 0) {
    if (rehearsed) verifyRehearsal(database, rehearsed, migrations, pending);
    else verifySnapshot(database, options.snapshot, currentSequence);
  }

  const appliedSequences: number[] = [];
  const applied: { id: string; digest: string }[] = ledger.map(({ id, digest }) => ({
    id,
    digest,
  }));
  for (const migration of pending) {
    const rebuilding = (migration.rebuilds ?? []).length > 0;
    assertReferencedDropsAreRebuilds(database, migration);
    let breaks: readonly string[] = [];
    const startedAt = performance.now();
    const report = () =>
      options.onApplied?.({
        id: migration.id,
        milliseconds: performance.now() - startedAt,
        retires: migration.retires ?? [],
        olderReleaseBreaks: breaks,
      });
    const applyOne = database.transaction(() => {
      ensureLedgerIdColumn(database);
      const shapeBefore =
        currentSequence > 0 && CHANGES_EXISTING_SCHEMA.test(migration.sql)
          ? readSchemaShape(database)
          : undefined;
      database.exec(migration.sql);
      if (rebuilding) assertRebuildKeptForeignKeys(database, migration);
      breaks = shapeBefore
        ? olderReleaseBreaks(shapeBefore, readSchemaShape(database), migration.retires)
        : [];
      if (rehearsed && breaks.length > 0)
        throw new SqliteMigrationError(
          SQLITE_MIGRATION_ERROR_CODES.OLDER_RELEASE_SHUT_OUT,
          "This migration would stop the release that is being replaced from taking over again",
          { id: migration.id, breaks: breaks.join("; ") },
        );
      const appliedAt = new Date().toISOString();
      const sequence = applied.length + 1;
      database
        .prepare(
          "INSERT INTO schema_migration_ledger (sequence, name, phase, digest, applied_at, migration_id) VALUES (?, ?, ?, ?, ?, ?)",
        )
        .run(
          sequence,
          migration.name,
          migration.phase,
          migration.digest,
          appliedAt,
          migration.id.length === 4 ? null : migration.id,
        );
      applied.push({ id: migration.id, digest: migration.digest });
      if (currentSequence === 0 || breaks.length > 0) minimumWriterSequence = sequence;
      writeSchemaMetadata(database, sequence, minimumWriterSequence, appliedAt);
      return sequence;
    });
    if (!rebuilding) {
      appliedSequences.push(applyOne.immediate());
      report();
      continue;
    }
    if (database.inTransaction)
      throw new SqliteMigrationError(
        SQLITE_MIGRATION_ERROR_CODES.DEFINITION_INVALID,
        "A table rebuild must start outside a transaction",
        { id: migration.id },
      );
    database.pragma("foreign_keys = OFF");
    try {
      appliedSequences.push(applyOne.immediate());
    } finally {
      database.pragma("foreign_keys = ON");
    }
    report();
  }

  assertWritableSchema(database, migrations.length, migrations);
  return { appliedSequences, currentSequence: migrations.length };
}

const DROPPED_TABLE = /\bDROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?["`[]?([A-Za-z_][A-Za-z0-9_]*)/giu;

function assertReferencedDropsAreRebuilds(
  database: SqliteDatabase,
  migration: MigrationDefinition,
): void {
  const declared = new Set(migration.rebuilds ?? []);
  const dropped = new Map<string, number>();
  for (const match of migration.sql.matchAll(DROPPED_TABLE)) {
    const table = (match[1] as string).toLowerCase();
    if (!dropped.has(table)) dropped.set(table, match.index);
  }
  if (dropped.size === 0) return;
  const tables = database
    .prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
    .all() as readonly { name: string }[];
  for (const { name: child } of tables) {
    const parents = database
      .prepare('SELECT DISTINCT "table" AS parent FROM pragma_foreign_key_list(?)')
      .all(child) as readonly { parent: string }[];
    for (const { parent } of parents) {
      const table = parent.toLowerCase();
      const parentDropped = dropped.get(table);
      const childDropped = dropped.get(child.toLowerCase());
      if (
        table === child.toLowerCase() ||
        parentDropped === undefined ||
        declared.has(table) ||
        (childDropped !== undefined && childDropped < parentDropped)
      )
        continue;
      throw new SqliteMigrationError(
        SQLITE_MIGRATION_ERROR_CODES.DEFINITION_INVALID,
        "A migration drops a table that other tables reference without declaring it in rebuilds",
        { id: migration.id, table, referencedBy: child },
      );
    }
  }
}

function assertRebuildKeptForeignKeys(
  database: SqliteDatabase,
  migration: MigrationDefinition,
): void {
  for (const table of migration.rebuilds ?? []) {
    const exists = database
      .prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?")
      .get(table);
    if (!exists)
      throw new SqliteMigrationError(
        SQLITE_MIGRATION_ERROR_CODES.DEFINITION_INVALID,
        "A rebuilt table is missing after its migration",
        { id: migration.id, table },
      );
  }
  const rebuilt = new Set(migration.rebuilds ?? []);
  const broken = (
    database.pragma("foreign_key_check") as readonly { table: string; parent: string }[]
  ).filter(({ table, parent }) => rebuilt.has(table) || rebuilt.has(parent));
  if (broken.length > 0)
    throw new SqliteMigrationError(
      SQLITE_MIGRATION_ERROR_CODES.INTEGRITY_CHECK_FAILED,
      "A table rebuild left rows that break a foreign key",
      { id: migration.id, violations: String(broken.length) },
    );
}

export function assertWritableSchema(
  database: SqliteDatabase,
  writerSequence: number,
  known?: readonly MigrationIdentity[],
): void {
  ensureInternalSchema(database);
  const ledger = readMigrationLedger(database);
  const currentSequence = ledger.at(-1)?.sequence ?? 0;
  const minimumWriterSequence = readMetadataNumber(database, "minimum_writer_sequence");
  if (minimumWriterSequence > writerSequence) {
    throw new SqliteMigrationError(
      SQLITE_MIGRATION_ERROR_CODES.WRITER_TOO_OLD,
      "This binary is older than the database minimum writer sequence",
      {
        writerSequence: String(writerSequence),
        currentSequence: String(currentSequence),
        minimumWriterSequence: String(minimumWriterSequence),
      },
    );
  }
  if (currentSequence < writerSequence) {
    throw new SqliteMigrationError(
      SQLITE_MIGRATION_ERROR_CODES.SCHEMA_NOT_CURRENT,
      "Writes are forbidden until every known migration is applied",
      { writerSequence: String(writerSequence), currentSequence: String(currentSequence) },
    );
  }
  if (!known) return;
  const applied = new Map(ledger.map((record) => [record.id, record.digest]));
  const knownIds = new Set(known.map(({ id }) => id));
  if (
    known.some(({ id, digest }) => applied.get(id) !== digest) ||
    ledger.some(({ id, sequence }) => sequence <= minimumWriterSequence && !knownIds.has(id))
  ) {
    throw new SqliteMigrationError(
      SQLITE_MIGRATION_ERROR_CODES.SCHEMA_NOT_CURRENT,
      "The applied migrations are a different set from the ones this binary knows",
      { writerSequence: String(writerSequence), currentSequence: String(currentSequence) },
    );
  }
}

export function sqliteLibraryVersion(): string {
  const database = new BetterSqlite3(":memory:");
  try {
    return database.prepare("SELECT sqlite_version()").pluck().get() as string;
  } finally {
    database.close();
  }
}

export function readSqliteRuntimeStatus(database: SqliteDatabase) {
  const sqliteVersion = database.prepare("SELECT sqlite_version()").pluck().get() as string;
  return Object.freeze({
    sqliteVersion,
    foreignKeys: database.pragma("foreign_keys", { simple: true }) === 1,
    journalMode: database.pragma("journal_mode", { simple: true }) as string,
    synchronous:
      database.pragma("synchronous", { simple: true }) === 2
        ? ("full" as const)
        : ("other" as const),
    busyTimeoutMs: database.pragma("busy_timeout", { simple: true }) as number,
    quickCheck: database.pragma("quick_check", { simple: true }) as string,
  });
}

const INCREMENTAL_VACUUM = 2;

export function openQualifiedDatabase(databasePath: string): SqliteDatabase {
  const database = new BetterSqlite3(path.resolve(databasePath));
  if (Number(database.pragma("auto_vacuum", { simple: true })) !== INCREMENTAL_VACUUM)
    database.pragma("auto_vacuum = INCREMENTAL");
  database.pragma("foreign_keys = ON");
  database.pragma("journal_mode = WAL");
  database.pragma("synchronous = FULL");
  database.pragma("busy_timeout = 5000");
  database.pragma("wal_autocheckpoint = 1000");
  const status = readSqliteRuntimeStatus(database);
  if (compareVersions(status.sqliteVersion, MINIMUM_SQLITE_VERSION) < 0) {
    database.close();
    throw new SqliteMigrationError(
      SQLITE_MIGRATION_ERROR_CODES.SQLITE_VERSION_UNSAFE,
      `SQLite ${status.sqliteVersion} is below the qualified minimum ${MINIMUM_SQLITE_VERSION}`,
      { sqliteVersion: status.sqliteVersion, minimum: MINIMUM_SQLITE_VERSION },
    );
  }
  if (
    !status.foreignKeys ||
    status.journalMode !== "wal" ||
    status.synchronous !== "full" ||
    status.quickCheck !== "ok"
  ) {
    database.close();
    throw new SqliteMigrationError(
      SQLITE_MIGRATION_ERROR_CODES.INTEGRITY_CHECK_FAILED,
      "SQLite runtime qualification pragmas or quick_check failed",
    );
  }
  return database;
}

export function inspectSqliteDatabaseReadOnly(databasePath: string) {
  const database = new BetterSqlite3(path.resolve(databasePath), {
    readonly: true,
    fileMustExist: true,
  });
  try {
    const tables = database
      .prepare(
        "SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
      )
      .pluck()
      .all() as string[];
    const hasLedger = tables.includes("schema_migration_ledger");
    const ledger = hasLedger ? readMigrationLedger(database) : [];
    return Object.freeze({
      sqliteVersion: database.prepare("SELECT sqlite_version()").pluck().get() as string,
      quickCheck: database.pragma("quick_check", { simple: true }) as string,
      schemaSequence: ledger.at(-1)?.sequence ?? 0,
      migrationCount: ledger.length,
      managed: hasLedger,
      applicationTableCount: tables.length,
    });
  } finally {
    database.close();
  }
}

export async function createVerifiedMigrationSnapshot(
  database: SqliteDatabase,
  snapshotPath: string,
): Promise<VerifiedMigrationSnapshot> {
  if (database.pragma("integrity_check", { simple: true }) !== "ok") {
    throw new SqliteMigrationError(
      SQLITE_MIGRATION_ERROR_CODES.INTEGRITY_CHECK_FAILED,
      "Source database failed integrity_check before snapshot",
    );
  }
  const sourceLedger = readMigrationLedger(database);
  const sourceSequence = sourceLedger.at(-1)?.sequence ?? 0;
  const sourceFingerprint = migrationSetFingerprint(sourceLedger);
  let snapshotFingerprint = "";
  const absoluteSnapshotPath = path.resolve(snapshotPath);
  if (absoluteSnapshotPath === database.name) {
    throw new SqliteMigrationError(
      SQLITE_MIGRATION_ERROR_CODES.SNAPSHOT_INVALID,
      "The pre-migration snapshot must not overwrite the source database",
    );
  }
  await database.backup(absoluteSnapshotPath, { progress: () => 0x7fffffff });
  const snapshotDatabase = new BetterSqlite3(absoluteSnapshotPath, {
    readonly: true,
    fileMustExist: true,
  });
  try {
    if (snapshotDatabase.pragma("integrity_check", { simple: true }) !== "ok") {
      throw new SqliteMigrationError(
        SQLITE_MIGRATION_ERROR_CODES.SNAPSHOT_INVALID,
        "Created snapshot failed integrity_check",
      );
    }
    const snapshotLedger = readMigrationLedger(snapshotDatabase);
    snapshotFingerprint = migrationSetFingerprint(snapshotLedger);
    const snapshotSequence = snapshotLedger.at(-1)?.sequence ?? 0;
    const sourceSequenceAfterBackup = readMigrationLedger(database).at(-1)?.sequence ?? 0;
    if (
      snapshotSequence !== sourceSequence ||
      sourceSequenceAfterBackup !== sourceSequence ||
      snapshotFingerprint !== sourceFingerprint ||
      readSchemaIdentity(database).fingerprint !== sourceFingerprint
    ) {
      throw new SqliteMigrationError(
        SQLITE_MIGRATION_ERROR_CODES.SNAPSHOT_INVALID,
        "The source schema changed while the pre-migration snapshot was created",
        {
          sourceSequence: String(sourceSequence),
          sourceSequenceAfterBackup: String(sourceSequenceAfterBackup),
          snapshotSequence: String(snapshotSequence),
        },
      );
    }
  } finally {
    snapshotDatabase.close();
  }
  return Object.freeze({
    host: hostname(),
    sourceDatabasePath: database.name,
    snapshotPath: absoluteSnapshotPath,
    schemaSequence: sourceSequence,
    schemaFingerprint: snapshotFingerprint,
    digest: fileSha256(absoluteSnapshotPath),
    verifiedAt: new Date().toISOString(),
  });
}

async function migrationDeclarations(
  directory: URL,
  entry: { readonly id: string; readonly name: string },
): Promise<{ readonly rebuilds: readonly string[]; readonly retires: readonly string[] }> {
  const file = new URL(`${entry.id}_${entry.name}.meta.json`, directory);
  if (!existsSync(file)) return { rebuilds: [], retires: [] };
  const meta = JSON.parse(await readFileAsync(file, "utf8")) as {
    readonly rebuilds?: unknown;
    readonly retires?: unknown;
  };
  const names = (value: unknown, valid: (name: unknown) => boolean, message: string) => {
    if (value === undefined) return [];
    if (!Array.isArray(value) || !value.every(valid))
      throw new SqliteMigrationError(SQLITE_MIGRATION_ERROR_CODES.DEFINITION_INVALID, message, {
        id: entry.id,
      });
    return Object.freeze([...(value as string[])]);
  };
  return {
    rebuilds: names(
      meta.rebuilds,
      (table) => typeof table === "string" && /^[a-z][a-z0-9_]*$/u.test(table),
      "A migration's rebuilds must list table names",
    ),
    retires: names(
      meta.retires,
      isRetiredName,
      "A migration's retires must list table, table.column or table(column,column)",
    ),
  };
}

let bundledMigrations: Promise<readonly MigrationDefinition[]> | undefined;

export function loadBundledMigrations(): Promise<readonly MigrationDefinition[]> {
  bundledMigrations ??= readBundledMigrations().catch((error: unknown) => {
    bundledMigrations = undefined;
    throw error;
  });
  return bundledMigrations;
}

async function readBundledMigrations(): Promise<readonly MigrationDefinition[]> {
  const migrationDirectory = new URL("./migrations/", import.meta.url);
  const legacy = await Promise.all(
    bundledMigrationFiles.map(async (metadata) => {
      const sql = await readFileAsync(new URL(metadata.file, migrationDirectory), "utf8");
      return Object.freeze({
        ...metadata,
        id: legacyMigrationId(metadata.sequence),
        sql,
        digest: sha256(sql),
      });
    }),
  );
  const legacyFiles = new Set<string>(bundledMigrationFiles.map((metadata) => metadata.file));
  const timestamped: { id: string; name: string; file: string }[] = [];
  for (const file of readdirSync(migrationDirectory)) {
    if (legacyFiles.has(file) || MIGRATION_META_FILE.test(file)) continue;
    const match = TIMESTAMPED_MIGRATION_FILE.exec(file);
    if (!match) {
      throw new SqliteMigrationError(
        SQLITE_MIGRATION_ERROR_CODES.DEFINITION_INVALID,
        `Unrecognized file in the migration directory: ${file}`,
        { file },
      );
    }
    timestamped.push({ id: match[1] as string, name: match[2] as string, file });
  }
  timestamped.sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
  const fresh = await Promise.all(
    timestamped.map(async (entry, index) => {
      const sql = await readFileAsync(new URL(entry.file, migrationDirectory), "utf8");
      const { rebuilds, retires } = await migrationDeclarations(migrationDirectory, entry);
      return Object.freeze({
        id: entry.id,
        sequence: legacy.length + index + 1,
        name: entry.name,
        changeSet: entry.name.replace(/_/g, "-"),
        phase: "expand" as const,
        file: entry.file,
        sql,
        digest: sha256(sql),
        ...(rebuilds.length > 0 ? { rebuilds } : {}),
        ...(retires.length > 0 ? { retires } : {}),
      });
    }),
  );
  const migrations = [...legacy, ...fresh];
  validateDefinitions(migrations);
  return Object.freeze(migrations);
}
