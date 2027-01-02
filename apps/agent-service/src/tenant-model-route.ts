import {
  ExecutionLiveFeed,
  MODEL_REQUEST_TEXT_RETENTION_DAYS,
  OpeningLine,
} from "@himawari-agent/application";
import {
  type RuntimeHealthModel,
  stableErrorCode,
  writeServiceDiagnostic,
} from "@himawari-agent/platform-node";
import { ModelRouteMonitor } from "./model-route-monitor.js";
import type { ProductionApplePush } from "./production-apple-push.js";
import { ProductionDecisionEmail } from "./production-decision-email.js";
import { inboxRetrySettings } from "./production-inbox-composition.js";
import { ProductionModelRequestTexts } from "./production-model-request-texts.js";
import { ModelOutageBreaker } from "./retry-backoff.js";
import type { TenantContext } from "./tenant-runtime-parts.js";
import { productionClock } from "./tenant-runtime-support.js";

const REQUEST_TEXT_SWEEP_INTERVAL_MS = 3_600_000;

export interface ModelRouteNeeds {
  readonly health: RuntimeHealthModel;
  readonly applePush: ProductionApplePush | undefined;
}

export function startModelRoute(tenant: TenantContext, { health, applePush }: ModelRouteNeeds) {
  const {
    configuration,
    repository,
    protector,
    errorOutput,
    runtimeTimers,
    clock,
    parts,
    lifecycle,
  } = tenant;
  const decisionEmail = new ProductionDecisionEmail({
    scope: { ownerId: configuration.ownerId, agentId: configuration.agentId },
    ledger: repository.decisionLedger(),
  });
  const live = new ExecutionLiveFeed();
  parts.live = live;
  const openingLine = new OpeningLine(live);
  const requestTexts =
    configuration.runPolicy?.operator === true
      ? new ProductionModelRequestTexts({
          ownerId: configuration.ownerId,
          agentId: configuration.agentId,
          index: repository.modelRequestTexts(),
          payloads: repository.payloadStore(configuration.ownerId, configuration.agentId),
          protector,
          clock: productionClock(),
          retentionDays:
            configuration.runPolicy.requestTextRetentionDays ?? MODEL_REQUEST_TEXT_RETENTION_DAYS,
        })
      : undefined;
  if (requestTexts !== undefined) {
    const sweepTexts = () =>
      void requestTexts.sweep().catch((error: unknown) =>
        writeServiceDiagnostic(errorOutput, {
          component: "agent-service",
          event: "model-request-text.sweep_failed",
          code: stableErrorCode(error),
        }),
      );
    sweepTexts();
    const textSweepTimer = setInterval(sweepTexts, REQUEST_TEXT_SWEEP_INTERVAL_MS);
    textSweepTimer.unref();
    runtimeTimers.add(textSweepTimer);
  }
  const modelRoute = new ModelRouteMonitor({
    scope: { ownerId: configuration.ownerId, agentId: configuration.agentId },
    store: repository.modelRouteAlerts(),
    observe: (dependency) => health?.observe(dependency),
    ...(applePush
      ? { announce: (announcement) => applePush.announceModelRoute(announcement) }
      : {}),
    now: () => clock.now(),
    onFailure: (error) =>
      writeServiceDiagnostic(errorOutput, {
        component: "agent-service",
        event: "model_route.monitor_failed",
        code: stableErrorCode(error),
      }),
  });
  parts.modelRoute = modelRoute;
  lifecycle.register({ name: "model-route", close: () => modelRoute.close() });
  const modelOutage = new ModelOutageBreaker({
    settings: () => inboxRetrySettings(configuration),
    refresh: () => modelRoute.refresh(),
  });
  modelRoute.subscribe((reading) => modelOutage.observe(reading));
  void modelRoute.refresh();
  return { modelRoute, modelOutage, live, openingLine, requestTexts, decisionEmail };
}
