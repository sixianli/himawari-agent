import { existsSync, rmSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import type { ClockPort, ProductConfiguration } from "@himawari-agent/application";
import type { SqliteProductStateRepository } from "@himawari-agent/persistence-sqlite";
import {
  agentServiceHandoverStopMarker,
  agentServiceStopPlan,
  type StateRootLayout,
  stableErrorCode,
  writeServiceDiagnostic,
} from "@himawari-agent/platform-node";
import { recordReleaseStart } from "./production-release-start.js";

const HANDOVER_STEP_WINDOW_MS = 7 * 86_400_000;

const HANDOVER_STEP_QUANTILE = 0.99;

export interface HandoverNeeds {
  readonly layout: StateRootLayout;
  readonly clock: ClockPort;
  readonly repository: SqliteProductStateRepository;
  readonly configuration: ProductConfiguration;
  readonly runStopTimeoutMs: number;
  readonly errorOutput: NodeJS.WritableStream;
}

export async function startHandover({
  layout,
  clock,
  repository,
  configuration,
  runStopTimeoutMs,
  errorOutput,
}: HandoverNeeds) {
  const handoverStopMarker = agentServiceHandoverStopMarker(layout);
  const stopPlan = agentServiceStopPlan(layout);
  rmSync(stopPlan, { force: true });
  rmSync(handoverStopMarker, { force: true });
  const announceHandoverWait = (waitMs: number) =>
    writeFile(stopPlan, `${JSON.stringify({ waitMs, announcedAt: clock.now() })}\n`, {
      mode: 0o600,
    });
  const readHandoverWaitMs = async () => {
    if (!existsSync(handoverStopMarker)) return 0;
    const until = clock.now();
    const step = await repository.developerMetrics().readStepDuration({
      ownerId: configuration.ownerId,
      agentId: configuration.agentId,
      since: new Date(Date.parse(until) - HANDOVER_STEP_WINDOW_MS).toISOString(),
      until,
      quantile: HANDOVER_STEP_QUANTILE,
    });
    const waitMs = Math.min(step.quantileMs ?? runStopTimeoutMs, runStopTimeoutMs);
    writeServiceDiagnostic(errorOutput, {
      component: "agent-service",
      event: "runs.handover_settling",
      waitMs,
    });
    return waitMs;
  };
  await recordReleaseStart({
    metrics: repository.developerMetrics(),
    ownerId: configuration.ownerId,
    agentId: configuration.agentId,
    startedAt: clock.now(),
    onFailure: (error) =>
      writeServiceDiagnostic(errorOutput, {
        component: "agent-service",
        event: "release-start.record_failed",
        code: stableErrorCode(error),
      }),
  });
  return { readHandoverWaitMs, announceHandoverWait };
}
