import type { AgentId, OwnerId, RunId, ThreadId } from "@himawari-agent/domain";
import type { DataClassification, PayloadRef } from "./common.js";

export interface LegacySnapshotReference {
  readonly runId: RunId;
  readonly operationKey: string;
  readonly payloadRef: PayloadRef;
  readonly dataClassification: DataClassification;
}

export interface UnrecordedSnapshot extends LegacySnapshotReference {
  readonly threadId: ThreadId | null;
}

export interface OpenRunContinuation {
  readonly runId: RunId;
  readonly payloadRef: PayloadRef;
}

export interface LegacyRunStorageScope {
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
}

export interface LegacyRunStoragePort {
  unrecordedSnapshots(input: LegacyRunStorageScope): Promise<readonly UnrecordedSnapshot[]>;
  openContinuations(input: LegacyRunStorageScope): Promise<readonly OpenRunContinuation[]>;
}
