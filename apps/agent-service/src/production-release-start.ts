import { fileURLToPath } from "node:url";
import type { DeveloperMetricsPort } from "@himawari-agent/application/developer-metrics";
import { releaseDirectoryOf } from "./production-server-status-control.js";

export async function recordReleaseStart(input: {
  readonly metrics: Pick<DeveloperMetricsPort, "recordReleaseStart">;
  readonly ownerId: string;
  readonly agentId: string;
  readonly startedAt: string;
  readonly onFailure: (error: unknown) => void;
  readonly file?: string;
}): Promise<void> {
  try {
    const release = releaseDirectoryOf(input.file ?? fileURLToPath(import.meta.url))?.name;
    if (release === undefined) return;
    await input.metrics.recordReleaseStart({
      ownerId: input.ownerId,
      agentId: input.agentId,
      release,
      startedAt: input.startedAt,
    });
  } catch (error) {
    input.onFailure(error);
  }
}
