import type { RecordedClassification } from "./data-classification.ts";
import { DOMAIN_ERROR_CODES, DomainError } from "./errors.ts";
import type {
  AgentId,
  BackupId,
  DeploymentId,
  HealthSnapshotId,
  JobId,
  MessageId,
  OccurrenceId,
  OwnerId,
  RunId,
  ThreadId,
  TransferId,
  TurnId,
} from "./identifiers.ts";

export type ProductDataClassification = RecordedClassification;

export interface ProductAuthorityFence {
  readonly deploymentId: DeploymentId;
  readonly authorityEpoch: number;
  readonly fencingToken: number;
}

export type DeploymentStatus = "inactive_ready" | "active" | "retired_pending_transfer" | "retired";

export interface DeploymentAuthorityState {
  readonly id: DeploymentId;
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly revision: number;
  readonly status: DeploymentStatus;
  readonly authorityEpoch: number;
  readonly fencingToken: number;
  readonly transferId: TransferId | null;
}

function invalidTransition(kind: string, current: string, next: string): never {
  throw new DomainError(
    DOMAIN_ERROR_CODES.INVALID_STATE_TRANSITION,
    `${kind} cannot transition from ${current} to ${next}`,
    { kind, current, next },
  );
}

function assertPositiveInteger(value: number, field: string): void {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new DomainError(
      DOMAIN_ERROR_CODES.INVALID_STATE_VALUE,
      `${field} must be a positive safe integer`,
      { field, value: String(value) },
    );
  }
}

export function activateDeployment(
  deployment: DeploymentAuthorityState,
  next: { readonly authorityEpoch: number; readonly fencingToken: number },
): DeploymentAuthorityState {
  if (deployment.status !== "inactive_ready") {
    return invalidTransition("deployment", deployment.status, "active");
  }
  assertPositiveInteger(next.authorityEpoch, "authorityEpoch");
  assertPositiveInteger(next.fencingToken, "fencingToken");
  if (next.authorityEpoch <= deployment.authorityEpoch) {
    throw new DomainError(
      DOMAIN_ERROR_CODES.STALE_AUTHORITY_FENCE,
      "A deployment must activate with a monotonically higher authority epoch",
      {
        currentEpoch: String(deployment.authorityEpoch),
        requestedEpoch: String(next.authorityEpoch),
      },
    );
  }
  return Object.freeze({
    ...deployment,
    revision: deployment.revision + 1,
    status: "active" as const,
    authorityEpoch: next.authorityEpoch,
    fencingToken: next.fencingToken,
  });
}

export function retireDeployment(
  deployment: DeploymentAuthorityState,
  next: "retired_pending_transfer" | "retired",
): DeploymentAuthorityState {
  const allowed =
    (deployment.status === "active" && next === "retired_pending_transfer") ||
    (deployment.status === "retired_pending_transfer" && next === "retired");
  if (!allowed) return invalidTransition("deployment", deployment.status, next);
  return Object.freeze({ ...deployment, revision: deployment.revision + 1, status: next });
}

export interface ProductThreadMessage {
  readonly id: MessageId;
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly threadId: ThreadId;
  readonly turnId: TurnId | null;
  readonly runId: RunId | null;
  readonly sequence: number;
  readonly role: "owner" | "agent" | "system";
  readonly contentRef: string;
  readonly dataClassification: ProductDataClassification;
  readonly status: "committed" | "partial" | "failed";
  readonly committedAt: string;
  readonly internal?: true;
  readonly fromChatApp?: string;
  readonly sentToChatApp?: string;
  readonly answersBelow?: boolean;
}

export type BackgroundJobStatus = "active" | "paused" | "revoked";

export interface BackgroundJobState {
  readonly id: JobId;
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly threadId: ThreadId | null;
  readonly revision: number;
  readonly status: BackgroundJobStatus;
  readonly authorizationRef: string;
  readonly nextOccurrenceAt: string | null;
}

export type BackgroundOccurrenceStatus =
  | "queued"
  | "admitted"
  | "running"
  | "retry_wait"
  | "blocked_credentials"
  | "blocked_approval"
  | "budget_blocked"
  | "capacity_blocked"
  | "completed"
  | "failed_terminal"
  | "missed";

export interface BackgroundOccurrence {
  readonly id: OccurrenceId;
  readonly jobId: JobId;
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly revision: number;
  readonly stableKey: string;
  readonly status: BackgroundOccurrenceStatus;
  readonly authority: ProductAuthorityFence;
  readonly category: string;
  readonly dataClassification: ProductDataClassification;
  readonly foreground: boolean;
  readonly parallelSafe: boolean;
  readonly estimatedCostMicros: number;
  readonly reservedCostMicros: number;
  readonly spentCostMicros: number;
  readonly attemptCount: number;
  readonly nextRetryAt: string | null;
  readonly deadlineAt: string;
  readonly runId: RunId | null;
  readonly workLease: {
    readonly id: string;
    readonly holderId: string;
    readonly acquiredAt: string;
    readonly expiresAt: string;
  } | null;
  readonly lastErrorCode: string | null;
}

export interface RecoveryPointState {
  readonly id: BackupId;
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly status: "creating" | "verified" | "failed";
  readonly manifestRef: string | null;
}

export type TransferStatus =
  | "proposed"
  | "exporting"
  | "exported_verified"
  | "importing"
  | "inactive_ready"
  | "activated"
  | "abandoned";

export interface TransferState {
  readonly id: TransferId;
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly sourceDeploymentId: DeploymentId;
  readonly targetDeploymentId: DeploymentId;
  readonly status: TransferStatus;
  readonly authorityEpoch: number;
  readonly packageRef: string | null;
}

export type DependencyHealthStatus = "healthy" | "degraded" | "unavailable";

export interface DependencyHealth {
  readonly name: string;
  readonly required: boolean;
  readonly status: DependencyHealthStatus;
  readonly reasonCode: string | null;
  readonly since?: string | null;
  readonly alertedAt?: string | null;
  readonly affected?: readonly string[];
}

export interface DeploymentHealthSnapshot {
  readonly id: HealthSnapshotId;
  readonly live: boolean;
  readonly ready: boolean;
  readonly status: "healthy" | "degraded" | "not_ready" | "not_live";
  readonly dependencies: readonly DependencyHealth[];
}

export function evaluateDeploymentHealth(input: {
  readonly live: boolean;
  readonly authorityActive: boolean;
  readonly snapshotId: HealthSnapshotId;
  readonly dependencies: readonly DependencyHealth[];
}): DeploymentHealthSnapshot {
  const requiredUnavailable = input.dependencies.some(
    (dependency) => dependency.required && dependency.status !== "healthy",
  );
  const ready = input.live && input.authorityActive && !requiredUnavailable;
  const degraded = input.dependencies.some((dependency) => dependency.status !== "healthy");
  return Object.freeze({
    id: input.snapshotId,
    live: input.live,
    ready,
    status: !input.live ? "not_live" : !ready ? "not_ready" : degraded ? "degraded" : "healthy",
    dependencies: Object.freeze([...input.dependencies]),
  });
}
