import type {
  AgentId,
  DeviceActionRunPort,
  ExecutionLiveFeed,
  OwnerId,
  RunLifecyclePort,
} from "@himawari-agent/application";
import type { SqliteProductStateRepository } from "@himawari-agent/persistence-sqlite";

export interface ProductionDeviceActionRunOptions {
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly repository: Pick<SqliteProductStateRepository, "runLifecycle">;
  readonly live: () => Pick<ExecutionLiveFeed, "stepWaits"> | undefined;
}

export function productionDeviceActionRun({
  ownerId,
  agentId,
  repository,
  live,
}: ProductionDeviceActionRunOptions): DeviceActionRunPort {
  const runs = repository.runLifecycle(ownerId, agentId);
  return {
    stoppedByOwner: async (runId) =>
      (await runs.readRun(runId as Parameters<RunLifecyclePort["readRun"]>[0]))?.run.status ===
      "cancelled",
    waiting: ({ runId, toolCallId, waitingFor }) =>
      live()?.stepWaits(runId, toolCallId, waitingFor),
  };
}
