import {
  type ClockPort,
  DurableMemoryService,
  type ProductConfiguration,
} from "@himawari-agent/application";
import type { SqliteProductStateRepository } from "@himawari-agent/persistence-sqlite";
import {
  type EnvelopePayloadProtector,
  stableErrorCode,
  writeServiceDiagnostic,
} from "@himawari-agent/platform-node";
import type { ProductionAuthorityLifecycle } from "./production-authority-lifecycle.js";
import type { FailureIsolation } from "./production-failure-isolation.js";
import type { ProductionMemoryComposition } from "./production-memory-composition.js";
import { ProductionMemoryWorker } from "./production-memory-worker.js";
import type { ProductionServiceLifecycle } from "./production-service-lifecycle.js";
import type { TenantParts } from "./tenant-runtime-parts.js";
import { AGENT_SERVICE_ERROR_CODES } from "./tenant-runtime-support.js";

export interface DurableMemoryNeeds {
  readonly memoryComposition: ProductionMemoryComposition | undefined;
  readonly repository: SqliteProductStateRepository;
  readonly configuration: ProductConfiguration;
  readonly protector: EnvelopePayloadProtector;
  readonly webEnabled: boolean;
  readonly parts: TenantParts;
  readonly agentServiceBootId: string;
  readonly clock: ClockPort;
  readonly failureIsolation: FailureIsolation;
  readonly authorityLifecycle: ProductionAuthorityLifecycle;
  readonly errorOutput: NodeJS.WritableStream;
  readonly lifecycle: ProductionServiceLifecycle;
}

export async function startDurableMemory({
  memoryComposition,
  repository,
  configuration,
  protector,
  webEnabled,
  parts,
  agentServiceBootId,
  clock,
  failureIsolation,
  authorityLifecycle,
  errorOutput,
  lifecycle,
}: DurableMemoryNeeds) {
  let durableMemory: DurableMemoryService | undefined;
  let requeueStaleMemoryVectors: () => Promise<void> = async () => {};
  let memoryWorker: ProductionMemoryWorker | undefined;
  if (memoryComposition) {
    const payloads = repository.payloadStore(configuration.ownerId, configuration.agentId);
    const activeProtector = protector;
    const memory = new DurableMemoryService({
      state: repository.productMemoryState(),
      jobs: repository.memoryProjectionJobs(),
      provider: memoryComposition.projection,
      dedupeSameSource: memoryComposition.dedupeSameSource,
      ...(webEnabled
        ? ({
            project: (job, memory, operation) => {
              if (!parts.governedMemory) throw new Error("MEMORY_ADMISSION_NOT_READY");
              return parts.governedMemory.project(job, memory, operation);
            },
          } satisfies Partial<ConstructorParameters<typeof DurableMemoryService>[0]>)
        : {}),
      content: {
        readText: async (ref) => {
          const payload = await payloads.get(ref);
          if (!payload) throw new Error("MEMORY_PAYLOAD_MISSING");
          return new TextDecoder("utf-8", { fatal: true }).decode(
            await activeProtector.unprotect({
              ownerId: configuration.ownerId,
              agentId: configuration.agentId,
              payload,
            }),
          );
        },
      },
      projectionLeaseMs: configuration.deadlines.providerRequestMs + 30000,
      workerId: `${agentServiceBootId}:memory`,
      now: () => clock.now(),
    });
    durableMemory = memory;
    const memoryIndex = repository.memoryIndex();
    const embedder = memoryComposition.projection.embedder;
    const embeddableClassifications = memoryComposition.projection.embeddableClassifications;
    requeueStaleMemoryVectors = async () => {
      let afterMemoryId: Parameters<typeof memoryIndex.listUnindexed>[0]["afterMemoryId"] = null;
      while (embedder) {
        const unindexed = await memoryIndex.listUnindexed({
          ownerId: configuration.ownerId,
          agentId: configuration.agentId,
          model: embedder.model,
          dimensions: embedder.dimensions,
          embeddableClassifications,
          afterMemoryId,
          limit: 500,
        });
        if (unindexed.length === 0) break;
        await memory.requeueProjection(unindexed);
        afterMemoryId = unindexed.at(-1) ?? null;
      }
    };
    memoryWorker = new ProductionMemoryWorker({
      service: memory,
      isolateFailure: (error) => failureIsolation.isolate(error, "memory_projection"),
      assertActive: async () => {
        if (!authorityLifecycle) throw new Error(AGENT_SERVICE_ERROR_CODES.AUTHORITY_LOST);
        await authorityLifecycle.assertActive();
        if (parts.authorityLost) throw new Error(AGENT_SERVICE_ERROR_CODES.AUTHORITY_LOST);
      },
      onFailure: (error) => {
        writeServiceDiagnostic(errorOutput, {
          component: "agent-service",
          event: "memory-consumer.failed",
          code: stableErrorCode(error),
        });
        parts.health?.setAuthorityActive(false);
        parts.authorityLost = true;
        parts.authorityLossError = error;
        parts.resolveAuthorityLoss?.();
      },
    });
    const worker = memoryWorker;
    lifecycle.register({
      name: "memory-worker",
      stopAccepting: () => worker.stopAccepting(),
      drain: () => worker.drain(),
      close: () => worker.drain(),
    });
    if (!webEnabled) await memoryWorker.start();
  }
  return { durableMemory, requeueStaleMemoryVectors, memoryWorker };
}
