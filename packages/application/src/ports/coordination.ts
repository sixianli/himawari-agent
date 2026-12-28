import type {
  AgentAuthorityLease,
  AgentId,
  AuthorityLeaseId,
  OwnerId,
  ThreadId,
} from "@himawari-agent/domain";
import type {
  ExecutionV2Event,
  ExecutionV2Request,
  ExecutionV2Response,
} from "@himawari-agent/execution-contracts";
import type { AdmitTriggerCommand } from "@himawari-agent/gateway-contracts";
import type { DataClassification, PayloadRef } from "./common.js";

export interface ExecutionTransportPort {
  request(message: ExecutionV2Request): Promise<ExecutionV2Response | null>;
  events(afterCursor: string | null): AsyncIterable<ExecutionV2Event>;
}

export interface ScheduledJob {
  readonly id: string;
  readonly revision: number;
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly threadId: ThreadId | null;
  readonly payloadRef: PayloadRef;
  readonly sourceProofRef: string;
  readonly dataClassification: DataClassification;
  readonly authorizationRef: string;
  readonly taskScopeRef: string;
  readonly capabilityRef: string;
  readonly operation: string;
  readonly resourceRef: string;
  readonly sideEffect: "none" | "reversible" | "irreversible";
  readonly estimatedCostMicros: number;
  readonly intervalMs: number;
  readonly minimumIntervalMs: number;
  readonly expiresAt: string;
  readonly revokedAt: string | null;
  readonly nextRunAt: string;
  readonly occurrence: number;
  readonly status: "active" | "paused" | "cancelled";
}

export type ScheduledJobWrite = Omit<ScheduledJob, "revision">;

export interface SchedulerPort {
  read(jobId: string): Promise<ScheduledJob | undefined>;
  upsert(job: ScheduledJobWrite, expectedRevision: number | null): Promise<ScheduledJob>;
  listDue(at: string, limit: number): Promise<readonly ScheduledJob[]>;
  cancel(jobId: string, expectedRevision: number): Promise<ScheduledJob>;
}

export interface TriggerAdmissionResult {
  readonly resultRef: string;
  readonly replayed: boolean;
}

export interface TriggerAdmissionPort {
  admit(command: AdmitTriggerCommand): Promise<TriggerAdmissionResult>;
}

export interface AuthorityLeaseRecord {
  readonly lease: AgentAuthorityLease;
  readonly fencingToken: number;
  readonly acquiredAt: string;
  readonly expiresAt: string;
}

export interface AuthorityLeasePort {
  claim(lease: AgentAuthorityLease, durationMs: number): Promise<AuthorityLeaseRecord>;
  current(agentId: AgentId): Promise<AuthorityLeaseRecord | undefined>;
  renew(leaseId: AuthorityLeaseId, durationMs: number): Promise<AuthorityLeaseRecord>;
  release(leaseId: AuthorityLeaseId): Promise<void>;
}
