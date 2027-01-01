import type { VaultService } from "@himawari-agent/application";
import { writeServiceDiagnostic } from "@himawari-agent/platform-node";
import type { createProductionRunComposition } from "./production-run-composition.js";
import { stopWithin } from "./tenant-runs.js";
import type { TenantContext } from "./tenant-runtime-parts.js";

export interface RunStopsNeeds {
  readonly runs: ReturnType<typeof createProductionRunComposition>;
  readonly readHandoverWaitMs: () => Promise<number>;
  readonly announceHandoverWait: (waitMs: number) => Promise<void>;
  readonly vault: VaultService;
  readonly runStopTimeoutMs: number;
}

export function registerRunStops(
  tenant: TenantContext,
  { runs, readHandoverWaitMs, announceHandoverWait, vault, runStopTimeoutMs }: RunStopsNeeds,
) {
  const { lifecycle, parts, errorOutput } = tenant;
  let runDrain: ReturnType<typeof runs.loop.stop> | undefined;
  let runInterruption: Promise<void> | undefined;
  lifecycle.register({
    name: "runs",
    settle: async () => {
      const waitMs = await readHandoverWaitMs().catch(() => 0);
      if (waitMs <= 0) return;
      await announceHandoverWait(waitMs).catch(() => undefined);
      runs.dispatcher.stopAccepting();
      const [, , { paused, unsettled }] = await Promise.all([
        vault.handOver().catch(() => undefined),
        stopWithin(parts.http?.stopInbox(), waitMs),
        runs.coordinator.pauseAllForHandover(waitMs),
      ]);
      if (paused + unsettled > 0)
        writeServiceDiagnostic(errorOutput, {
          component: "agent-service",
          event: "runs.handover_pause",
          waitMs,
          paused,
          unsettled,
        });
    },
    stopAccepting: () => {
      runs.dispatcher.stopAccepting();
      runs.memoryBackgroundStatus?.close();
      void runs.memoryBackground?.stop().catch(() => undefined);
      void runs.roundTitleBackground?.stop().catch(() => undefined);
      void runs.cacheKeepalive.stop().catch(() => undefined);
      runDrain = runs.loop.stop(runStopTimeoutMs);
      void runDrain.catch(() => undefined);
      runInterruption = runs.coordinator.interruptAllExecutions("SERVICE_STOPPING");
      void runInterruption.catch(() => undefined);
    },
    drain: async () => {
      await runInterruption;
      const drained = await runDrain;
      if (!drained?.drained) throw new Error("RUN_DRAIN_DEADLINE_EXCEEDED");
    },
    close: async () => {
      try {
        await runDrain;
      } finally {
        await runs.titles?.stop();
        runs.memoryBackgroundStatus?.close();
        await stopWithin(runs.memoryBackground?.stop(), runStopTimeoutMs);
        await stopWithin(runs.roundTitleBackground?.stop(), runStopTimeoutMs);
        await stopWithin(runs.cacheKeepalive.stop(), runStopTimeoutMs);
      }
    },
  });
}
