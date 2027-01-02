import type { ProductConfiguration } from "@himawari-agent/application";
import type { SqliteProductStateRepository } from "@himawari-agent/persistence-sqlite";
import { writeServiceDiagnostic } from "@himawari-agent/platform-node";
import { FailureIsolation } from "./production-failure-isolation.js";
import type { ProductionServiceLifecycle } from "./production-service-lifecycle.js";
import type { RunningService } from "./running-service.js";
import type { TenantParts } from "./tenant-runtime-parts.js";
import { AGENT_SERVICE_ERROR_CODES, productionClock } from "./tenant-runtime-support.js";

export function isolatedFailureBudget(
  configuration: Pick<ProductConfiguration, "concurrency" | "deadlines">,
): { readonly maximumFailures: number; readonly windowMs: number } {
  const configured = configuration.concurrency.isolatedFailures;
  return {
    maximumFailures: configured?.maximum ?? configuration.concurrency.totalRuns + 1,
    windowMs: configured?.windowMs ?? configuration.deadlines.runMs,
  };
}

export interface FailureIsolationNeeds {
  readonly configuration: ProductConfiguration;
  readonly parts: TenantParts;
  readonly runningService: RunningService;
  readonly repository: Pick<SqliteProductStateRepository, "deploymentAuthorityPort">;
  readonly errorOutput: NodeJS.WritableStream;
  readonly lifecycle: ProductionServiceLifecycle;
}

export function startFailureIsolation({
  configuration,
  parts,
  runningService,
  repository,
  errorOutput,
  lifecycle,
}: FailureIsolationNeeds) {
  const failureBudget = isolatedFailureBudget(configuration);
  const failureIsolation = new FailureIsolation({
    sharedResourcesHealthy: async () => {
      if (parts.failed) throw new Error(AGENT_SERVICE_ERROR_CODES.RUNTIME_FAILED);
      await runningService.assertActive();
      await repository.deploymentAuthorityPort().read(configuration.deploymentId);
      if (parts.failed) throw new Error(AGENT_SERVICE_ERROR_CODES.RUNTIME_FAILED);
    },
    ...failureBudget,
    mostRunsAtOnce: () => parts.runs?.room.mostAtOnce() ?? 0,
    nowMs: () => Date.parse(productionClock().now()),
    onIsolated: (failure) =>
      writeServiceDiagnostic(errorOutput, {
        component: "agent-service",
        event: "failure.isolated",
        ...failure,
      }),
    onRecentChanged: (recent) =>
      parts.health?.observe({
        name: "isolated-failures",
        required: false,
        status: recent > 0 ? "degraded" : "healthy",
        reasonCode: recent > 0 ? "RECENT_ISOLATED_FAILURES" : null,
      }),
  });
  lifecycle.register({
    name: "failure-isolation",
    stopAccepting: () => failureIsolation.stop(),
    close: () => undefined,
  });
  return { failureIsolation, failureBudget };
}
