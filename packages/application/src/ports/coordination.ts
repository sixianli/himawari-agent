import type { AgentId, OwnerId, ThreadId } from "@himawari-agent/domain";
import type { DataClassification, PayloadRef } from "./common.js";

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
