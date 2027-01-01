import {
  LegacyRunStorageConversion,
  RUN_LOG_RETENTION_DAYS,
  RunLogRetentionService,
  type RunPayloadArtifactPort,
} from "@himawari-agent/application";
import { stableErrorCode, writeServiceDiagnostic } from "@himawari-agent/platform-node";
import type { ProductionTrials } from "./production-trials.js";
import type { TenantContext } from "./tenant-runtime-parts.js";
import { productionClock } from "./tenant-runtime-support.js";

const RUN_LOG_SWEEP_INTERVAL_MS = 86_400_000;

const FREE_PAGES_PER_RECLAIM = 2_048;

export interface RunLogsNeeds {
  readonly artifacts: RunPayloadArtifactPort;
  readonly trials: ProductionTrials;
}

export async function startRunLogs(tenant: TenantContext, { artifacts, trials }: RunLogsNeeds) {
  const {
    configuration,
    repository,
    payloads,
    protector,
    ids,
    errorOutput,
    authorityLifecycle,
    clock,
    runtimeTimers,
  } = tenant;
  const converted = await new LegacyRunStorageConversion({
    ownerId: configuration.ownerId,
    agentId: configuration.agentId,
    legacy: repository.legacyRunStorage(),
    artifacts,
    payloads,
    protector,
    ids,
  }).convert();
  if (Object.values(converted).some((count) => count > 0))
    writeServiceDiagnostic(errorOutput, {
      component: "agent-service",
      event: "legacy-run-storage.converted",
      ...converted,
    });
  const runLogs = new RunLogRetentionService({
    port: repository.runLogRetention(),
    clock: productionClock(),
    ownerId: configuration.ownerId,
    agentId: configuration.agentId,
    authority: () => authorityLifecycle.authorityFence(),
  });
  let legacyPurged = false;
  const sweepRunLogs = () =>
    void (async () => {
      if (!legacyPurged) {
        const purged = await runLogs.purgeLegacy();
        legacyPurged = true;
        if (purged.artifacts > 0)
          writeServiceDiagnostic(errorOutput, {
            component: "agent-service",
            event: "run-log-retention.legacy_purged",
            ...purged,
          });
      }
      const swept = await runLogs.sweep();
      await trials?.expire(
        new Date(Date.parse(clock.now()) - RUN_LOG_RETENTION_DAYS.normal * 86400000).toISOString(),
      );
      let reclaimedPages = 0;
      for (;;) {
        const reclaim = await repository.reclaimFreePages(FREE_PAGES_PER_RECLAIM);
        reclaimedPages += reclaim.reclaimed;
        if (reclaim.remaining === 0 || reclaim.reclaimed === 0) break;
        await new Promise((resolve) => setImmediate(resolve));
      }
      if (swept.runs === 0 && swept.threadEvents === 0 && reclaimedPages === 0) return;
      writeServiceDiagnostic(errorOutput, {
        component: "agent-service",
        event: "run-log-retention.swept",
        ...swept,
        reclaimedPages,
      });
    })().catch((error: unknown) =>
      writeServiceDiagnostic(errorOutput, {
        component: "agent-service",
        event: "run-log-retention.sweep_failed",
        code: stableErrorCode(error),
      }),
    );
  sweepRunLogs();
  const runLogSweepTimer = setInterval(sweepRunLogs, RUN_LOG_SWEEP_INTERVAL_MS);
  runLogSweepTimer.unref();
  runtimeTimers.add(runLogSweepTimer);
}
