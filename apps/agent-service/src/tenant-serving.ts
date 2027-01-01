import type { DurableMemoryService } from "@himawari-agent/application";
import {
  REQUIRED_HEALTH_DEPENDENCIES,
  type RuntimeHealthModel,
  stableErrorCode,
  writeServiceDiagnostic,
} from "@himawari-agent/platform-node";
import type { ProductionHttpComposition } from "./production-http-composition.js";
import { applyMemoryCorrections } from "./production-memory-corrections.js";
import type { ProductionMemoryWorker } from "./production-memory-worker.js";
import type { ProductionOwnerNotices } from "./production-owner-notices.js";
import type { ProductionPushOutbox } from "./production-push-outbox.js";
import type { createProductionRunComposition } from "./production-run-composition.js";
import type { TenantContext } from "./tenant-runtime-parts.js";
import { siteField } from "./tenant-runtime-support.js";

export interface ServingNeeds {
  readonly pushOutbox: ProductionPushOutbox | undefined;
  readonly ownerNotices: ProductionOwnerNotices;
  readonly memoryWorker: ProductionMemoryWorker | undefined;
  readonly runs: ReturnType<typeof createProductionRunComposition>;
  readonly durableMemory: DurableMemoryService;
  readonly http: ProductionHttpComposition;
  readonly health: RuntimeHealthModel;
}

export async function startServing(
  tenant: TenantContext,
  { pushOutbox, ownerNotices, memoryWorker, runs, durableMemory, http, health }: ServingNeeds,
) {
  const { protector, configuration, ids, clock, repository, errorOutput, parts, lifecycle } =
    tenant;
  pushOutbox?.start();
  ownerNotices.start();
  const probe = await protector.protect({
    ownerId: configuration.ownerId,
    agentId: configuration.agentId,
    ref: ids.next("startup-key-probe"),
    plaintext: new TextEncoder().encode("payload-key-probe"),
    dataClassification: "private",
    contentType: "text/plain",
    createdAt: clock.now(),
  });
  const restoredProbe = await protector.unprotect({
    ownerId: configuration.ownerId,
    agentId: configuration.agentId,
    payload: probe,
  });
  if (new TextDecoder().decode(restoredProbe) !== "payload-key-probe")
    throw new Error("PAYLOAD_KEY_PROBE_FAILED");
  await memoryWorker?.start();
  await runs.loop.start();
  runs.memoryBackground?.start();
  if (durableMemory)
    void applyMemoryCorrections(
      {
        scope: { ownerId: configuration.ownerId, agentId: configuration.agentId },
        protector,
        stateRoot: configuration.stateRoot,
      },
      () => {
        const products = repository;
        return {
          store: products.memoryChangeBatches(),
          state: products.productMemoryState(),
          book: products.memoryBook(),
          memory: durableMemory,
          payloads: products.payloadStore(configuration.ownerId, configuration.agentId),
          clock: { now: () => clock.now() },
        };
      },
    ).then(
      (report) => {
        if (report)
          writeServiceDiagnostic(errorOutput, {
            component: "agent-service",
            event: "memory-corrections.done",
            ...report,
          });
      },
      (error: unknown) =>
        writeServiceDiagnostic(errorOutput, {
          component: "agent-service",
          event: "memory-corrections.failed",
          code: stableErrorCode(error),
          ...siteField(error),
        }),
    );
  runs.roundTitleBackground?.start();
  runs.memoryBackgroundStatus?.start();
  void runs.cacheKeepalive.start().catch((error: unknown) =>
    writeServiceDiagnostic(errorOutput, {
      component: "agent-service",
      event: "cache-keepalive.failed",
      code: stableErrorCode(error),
      ...siteField(error),
    }),
  );
  await http.listen(() => {
    if (parts.authorityLost) throw parts.authorityLossError;
    health.setLive(true);
    for (const name of [
      ...REQUIRED_HEALTH_DEPENDENCIES,
      "identity-trust",
      "run-dispatch",
      "memory-consumer",
    ])
      health.observe({
        name,
        required: true,
        status: "healthy",
        reasonCode: null,
      });
    health.setAuthorityActive(true);
    lifecycle.ready();
  });
}
