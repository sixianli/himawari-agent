import type { AgentId, OwnerId, ProductAuthorityFence } from "@himawari-agent/domain";
import type { RunPayloadArtifactPurpose } from "./run-payload-artifacts.js";

export interface RunLogArtifactRule {
  readonly purpose: RunPayloadArtifactPurpose;
  readonly prefix: string;
  readonly expires: boolean;
  readonly keptWhileUndoable: boolean;
}

export interface ExpireRunLogsInput {
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly authority: ProductAuthorityFence;
  readonly normalEndedBefore: string;
  readonly problemEndedBefore: string;
  readonly rules: readonly RunLogArtifactRule[];
  readonly runLimit: number;
  readonly expiredAt: string;
}

export interface ExpireRunLogsResult {
  readonly runs: number;
  readonly traceEvents: number;
  readonly artifacts: number;
  readonly payloads: number;
  readonly payloadsStillReferenced: number;
  readonly unregisteredArtifacts: number;
  readonly more: boolean;
}

export interface RunLogRetentionPort {
  expire(input: ExpireRunLogsInput): Promise<ExpireRunLogsResult>;
}
