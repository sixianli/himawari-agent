import type {
  AgentId,
  BackupId,
  DeploymentId,
  OwnerId,
  RecoveryPointState,
} from "@himawari-agent/domain";

export interface RecoveryPointManifest {
  readonly backupId: BackupId;
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly deploymentId: DeploymentId;
  readonly schemaVersion: string;
  readonly authorityEpoch: number;
  readonly manifestRef: string;
  readonly digest: string;
  readonly verifiedAt: string;
}

export interface RecoveryPointPort {
  create(state: RecoveryPointState): Promise<RecoveryPointManifest>;
  verify(backupId: BackupId): Promise<RecoveryPointManifest>;
}
