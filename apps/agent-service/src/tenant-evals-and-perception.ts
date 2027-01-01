import { createHash } from "node:crypto";
import path from "node:path";
import {
  DEVICE_CONFIGURATION_DEFAULTS,
  type DurableMemoryService,
  defaultDeviceHardLimits,
  OwnerProfileService,
  PERCEPTION_CONFIGURATION_DEFAULTS,
  type ProactiveConfiguration,
} from "@himawari-agent/application";
import { stableErrorCode, writeServiceDiagnostic } from "@himawari-agent/platform-node";
import type { ConfiguredPiModelDescriptor } from "@himawari-agent/runtime-pi";
import type { ProductionConfiguredModelComposition } from "./production-model-composition.js";
import { createProductionModelEgress } from "./production-model-egress.js";
import { ProductionPerceptionExtraction } from "./production-perception-extraction.js";
import { ProductionPerceptionInbox } from "./production-perception-inbox.js";
import {
  createProductionRealEval,
  createRealEvalModel,
  type ProductionRealEval,
  RealEvalSampleExpiry,
} from "./production-real-eval.js";
import { ProductionReminderWriter } from "./production-reminder-writer.js";
import {
  type createProductionRunMemory,
  embeddingAdmissionDescriptor,
} from "./production-run-memory.js";
import type { TenantContext } from "./tenant-runtime-parts.js";
import { hostModelSources } from "./tenant-runtime-support.js";

export interface EvalsAndPerceptionNeeds {
  readonly modelComposition: ProductionConfiguredModelComposition;
  readonly durableMemory: DurableMemoryService;
  readonly memory: ReturnType<typeof createProductionRunMemory>;
  readonly proactiveConfiguration: ProactiveConfiguration | undefined;
  readonly proactiveDescriptor: ConfiguredPiModelDescriptor | undefined;
}

export function startEvalsAndPerception(
  tenant: TenantContext,
  {
    modelComposition,
    durableMemory,
    memory,
    proactiveConfiguration,
    proactiveDescriptor,
  }: EvalsAndPerceptionNeeds,
) {
  const { configuration, protector, repository, ownerTimeZone, clock, ids, errorOutput } = tenant;
  const realEvalConfiguration = configuration.runPolicy?.realEval;
  const realEvalDescriptor = realEvalConfiguration
    ? modelComposition.descriptors.generation.find(
        ({ ref }) => ref === realEvalConfiguration.modelRef,
      )
    : undefined;
  let realEval: ProductionRealEval | RealEvalSampleExpiry | undefined;
  if (realEvalConfiguration && realEvalConfiguration.mode !== "off") {
    if (!realEvalDescriptor || !protector || !durableMemory)
      throw new Error("REAL_EVAL_RUNTIME_UNAVAILABLE");
    const realEvalProtector = protector;
    const realEvalRepository = repository;
    const realEvalModels = modelComposition;
    const realEvalPayloads = repository.payloadStore(configuration.ownerId, configuration.agentId);
    realEval = createProductionRealEval({
      configuration: realEvalConfiguration,
      scope: { ownerId: configuration.ownerId, agentId: configuration.agentId },
      memoryLimit: configuration.runPolicy?.memoryLimit ?? 1,
      recallEstimateMicros: configuration.modelDescriptors.some(({ role }) => role === "embedding")
        ? embeddingAdmissionDescriptor(configuration).estimatedCostMicros
        : 0,
      store: repository.realEval(),
      state: repository.productMemoryState(),
      payloads: realEvalPayloads,
      protector: realEvalProtector,
      memory: durableMemory,
      embed: memory.embedForMailCheck,
      profile: (keep) =>
        new OwnerProfileService({
          state: realEvalRepository.productMemoryState(),
          pins: realEvalRepository.memoryBook(),
          readText: async (record) => {
            const payload = await realEvalPayloads.get(record.contentRef);
            if (!payload || payload.contentType !== "text/plain") return undefined;
            try {
              return new TextDecoder("utf-8", { fatal: true }).decode(
                await realEvalProtector.unprotect({
                  ownerId: configuration.ownerId,
                  agentId: configuration.agentId,
                  payload,
                }),
              );
            } catch {
              return undefined;
            }
          },
          storeText: async ({ ref, text }) => keep(ref, text),
          digest: (text) => createHash("sha256").update(text).digest("hex"),
          timeZone: ownerTimeZone,
        }),
      model: createRealEvalModel({
        modelRef: realEvalConfiguration.modelRef,
        invoker: (maxOutputTokens) =>
          realEvalModels.composition.proactiveModel(realEvalConfiguration.modelRef, {
            maxOutputTokens,
            requestTimeoutMs: realEvalConfiguration.requestTimeoutMs,
            purpose: "other",
          }),
        cost: realEvalDescriptor.cost,
        requestTimeoutMs: realEvalConfiguration.requestTimeoutMs,
        now: () => clock.now(),
      }),
      ledger: realEvalRepository.decisionLedger(),
      sampleDirectory: path.join(configuration.stateRoot, "real-eval"),
      now: () => clock.now(),
      newId: () => ids.next("real-eval"),
      onRun: (report, trigger) =>
        writeServiceDiagnostic(errorOutput, {
          component: "agent-service",
          event: "real-eval.completed",
          trigger,
          outcome: report.outcome,
          costMicros: report.costMicros,
        }),
      onFailure: (error) =>
        writeServiceDiagnostic(errorOutput, {
          component: "agent-service",
          event: "real-eval.failed",
          code: stableErrorCode(error),
        }),
    });
  } else
    realEval = new RealEvalSampleExpiry({
      directory: path.join(configuration.stateRoot, "real-eval"),
      now: () => clock.now(),
      onFailure: (error) =>
        writeServiceDiagnostic(errorOutput, {
          component: "agent-service",
          event: "real-eval.failed",
          code: stableErrorCode(error),
        }),
    });
  let perceptionInbox: ProductionPerceptionInbox | undefined;
  let perceptionExtraction: ProductionPerceptionExtraction | undefined;
  if (proactiveConfiguration && proactiveDescriptor && durableMemory) {
    const extractionScope = {
      ownerId: configuration.ownerId,
      agentId: configuration.agentId,
    };
    const extractionPayloads = repository.payloadStore(
      configuration.ownerId,
      configuration.agentId,
    );
    const extractionModels = modelComposition;
    const extractionModelRef = proactiveConfiguration.modelRef;
    const extractionConfiguration = () =>
      configuration.runPolicy?.perception ?? PERCEPTION_CONFIGURATION_DEFAULTS;
    let extractionEgress: ReturnType<typeof createProductionModelEgress> | undefined;
    const episodeInbox = new ProductionPerceptionInbox({
      scope: extractionScope,
      store: repository.perception(),
      timeZone: ownerTimeZone,
      clock: { now: () => clock.now() },
    });
    perceptionInbox = episodeInbox;
    perceptionExtraction = new ProductionPerceptionExtraction({
      scope: extractionScope,
      store: repository.perception(),
      onEpisode: (input) => episodeInbox.episode(input),
      model: createRealEvalModel({
        modelRef: extractionModelRef,
        invoker: (maxOutputTokens) =>
          extractionModels.composition.proactiveModel(extractionModelRef, {
            maxOutputTokens,
            requestTimeoutMs: extractionConfiguration().extractRequestTimeoutSeconds * 1000,
            purpose: "other",
          }),
        cost: proactiveDescriptor.cost,
        requestTimeoutMs: extractionConfiguration().extractRequestTimeoutSeconds * 1000,
        now: () => clock.now(),
      }),
      memory: durableMemory,
      memories: repository.productMemoryState(),
      book: repository.memoryBook(),
      reminders: new ProductionReminderWriter({
        configuration,
        memory: durableMemory,
        state: repository.productMemoryState(),
        book: repository.memoryBook(),
        reminders: repository.memoryReminders(),
        payloads: extractionPayloads,
        protector,
        clock: { now: () => clock.now() },
        timeZone: ownerTimeZone,
      }),
      payloads: extractionPayloads,
      protector,
      tag: async () => {
        extractionEgress ??= createProductionModelEgress(
          configuration,
          hostModelSources(configuration),
        );
        return extractionEgress.externalTag();
      },
      configuration: extractionConfiguration,
      deviceConfiguration: () =>
        configuration.runPolicy?.device ?? {
          ...DEVICE_CONFIGURATION_DEFAULTS,
          limits: defaultDeviceHardLimits(),
        },
      timeZone: ownerTimeZone,
      clock: { now: () => clock.now() },
      onReport: (report) =>
        writeServiceDiagnostic(errorOutput, {
          component: "agent-service",
          event: "perception.extracted",
          ...report,
        }),
      onFailure: (error) =>
        writeServiceDiagnostic(errorOutput, {
          component: "agent-service",
          event: "perception.extract_failed",
          code: stableErrorCode(error),
        }),
    });
  }
  return { realEval, perceptionExtraction, perceptionInbox };
}
