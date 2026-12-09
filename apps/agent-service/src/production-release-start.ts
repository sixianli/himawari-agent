import { fileURLToPath } from "node:url";
import type { DeveloperMetricsPort } from "@himawari-agent/application/developer-metrics";
import { releaseDirectoryOf } from "./production-server-status-control.js";

export function runningRelease(file: string = fileURLToPath(import.meta.url)): string | null {
  return releaseDirectoryOf(file)?.name ?? null;
}

export async function recordReleaseStart(input: {
  readonly metrics: Pick<DeveloperMetricsPort, "recordReleaseStart">;
  readonly ownerId: string;
  readonly agentId: string;
  readonly startedAt: string;
  readonly onFailure: (error: unknown) => void;
  readonly file?: string;
}): Promise<void> {
  try {
    const release = runningRelease(input.file);
    if (release === null) return;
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
