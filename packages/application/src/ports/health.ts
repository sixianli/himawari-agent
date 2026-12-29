import type { DependencyHealth, DeploymentId, HealthSnapshotId } from "@himawari-agent/domain";

export interface HealthObservation {
  readonly deploymentId: DeploymentId;
  readonly snapshotId: HealthSnapshotId;
  readonly live: boolean;
  readonly authorityActive: boolean;
  readonly dependencies: readonly DependencyHealth[];
  readonly observedAt: string;
}
