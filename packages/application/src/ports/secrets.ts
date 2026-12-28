import type { AgentId, OwnerId, RunId } from "@himawari-agent/domain";

export interface SecretHandleRequest {
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly runId: RunId;
  readonly secretRef: string;
  readonly secretVersion: string;
  readonly purpose: string;
  readonly scopeRef: string;
  readonly expiresAt: string;
}

export interface SecretHandle {
  readonly ref: string;
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly runId: RunId;
  readonly secretRef: string;
  readonly secretVersion: string;
  readonly purpose: string;
  readonly scopeRef: string;
  readonly expiresAt: string;
  readonly revokedAt: string | null;
}

export interface SecretPort {
  issueHandle(request: SecretHandleRequest): Promise<SecretHandle>;
  inspectHandle(handleRef: string): Promise<SecretHandle | undefined>;
  revokeHandle(handleRef: string, revokedAt: string): Promise<SecretHandle>;
}
