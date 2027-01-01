import {
  type RuntimeHealthModel,
  stableErrorCode,
  writeServiceDiagnostic,
} from "@himawari-agent/platform-node";
import type { ProductionHttpComposition } from "./production-http-composition.js";
import type { createProductionRunComposition } from "./production-run-composition.js";
import type { TenantContext } from "./tenant-runtime-parts.js";

const PERCEPTION_PRUNE_INTERVAL_MS = 3_600_000;

export interface UpkeepNeeds {
  readonly http: ProductionHttpComposition;
  readonly health: RuntimeHealthModel;
  readonly runs: ReturnType<typeof createProductionRunComposition>;
}

export function startUpkeep(tenant: TenantContext, { http, health, runs }: UpkeepNeeds) {
  const { configuration, errorOutput, runtimeTimers, authorityLifecycle, lifecycle } = tenant;
  const { perception: prunedPerception } = http;
  const prunePerception = () =>
    void prunedPerception
      .prune({ ownerId: configuration.ownerId, agentId: configuration.agentId })
      .catch((error: unknown) =>
        writeServiceDiagnostic(errorOutput, {
          component: "agent-service",
          event: "perception.prune_failed",
          code: stableErrorCode(error),
        }),
      );
  prunePerception();
  const perceptionPruneTimer = setInterval(prunePerception, PERCEPTION_PRUNE_INTERVAL_MS);
  perceptionPruneTimer.unref();
  runtimeTimers.add(perceptionPruneTimer);
  http.app.addHook("onRequest", async (request, reply) => {
    const requestPath = request.url.split("?", 1)[0] ?? "";
    if (requestPath === "/health/ready") {
      try {
        await authorityLifecycle.assertActive();
        health?.observe({
          name: "authority",
          required: true,
          status: "healthy",
          reasonCode: null,
        });
      } catch {
        health?.observe({
          name: "authority",
          required: true,
          status: "unavailable",
          reasonCode: "AUTHORITY_UNAVAILABLE",
        });
      }
      return;
    }
    if (request.url.startsWith("/health/")) return;
    if (!lifecycle.serving || !authorityLifecycle.isAccepting() || runs?.loop.state !== "running")
      return reply.code(503).send({ error: "SERVICE_NOT_READY" });
    try {
      await authorityLifecycle.assertActive();
    } catch {
      return reply.code(503).send({ error: "AUTHORITY_UNAVAILABLE" });
    }
  });
}
