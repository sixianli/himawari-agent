import type { CancelCoordinatedRunInput } from "@himawari-agent/application";
import type { DeveloperMetricsPort } from "@himawari-agent/application/developer-metrics";

type CancelRun = (input: Pick<CancelCoordinatedRunInput, "runId" | "command">) => Promise<void>;

export function recordingOwnerStops(options: {
  readonly cancelRun: CancelRun;
  readonly metrics: Pick<DeveloperMetricsPort, "recordOwnerStop">;
  readonly ownerId: string;
  readonly agentId: string;
  readonly clock: () => string;
  readonly onFailure: (error: unknown) => void;
}): CancelRun {
  return async (input) => {
    await options.cancelRun(input);
    try {
      await options.metrics.recordOwnerStop({
        ownerId: options.ownerId,
        agentId: options.agentId,
        runId: input.runId,
        stoppedAt: options.clock(),
      });
    } catch (error) {
      options.onFailure(error);
    }
  };
}
