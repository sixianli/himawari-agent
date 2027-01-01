import {
  type AgentId,
  type DurableMemoryService,
  type JudgmentPort,
  MemoryCheckupService,
  memoryCheckupCapacity,
  type OwnerId,
  type ProactiveConfiguration,
  type ProactiveSealPort,
  type ProactiveStorePort,
  type SecretReferenceDescriptor,
} from "@himawari-agent/application";
import { MEMORY_AUTO_COMMIT_GATE, thresholdFor } from "@himawari-agent/calibration";
import {
  createGmailReader,
  createGmailSender,
  createGoogleOAuth,
  readGmailAccount,
  stableErrorCode,
  writeServiceDiagnostic,
} from "@himawari-agent/platform-node";
import type { ConfiguredPiModelDescriptor } from "@himawari-agent/runtime-pi";
import {
  MEMORY_CLASSIFICATION_BATCH_CHARACTERS,
  MEMORY_CLASSIFICATION_OUTPUT_TOKENS_PER_ITEM,
  memoryClassificationFailureCode,
  ProductionMemoryClassifier,
} from "./production-memory-classification.js";
import { findSourceMessageIds } from "./production-memory-control.js";
import {
  importDuplicateFailureCode,
  productionImportDuplicateChecker,
} from "./production-memory-import-duplicates.js";
import type { ProductionConfiguredModelComposition } from "./production-model-composition.js";
import {
  PROACTIVE_MAX_OUTPUT_TOKENS,
  ProductionProactive,
  proactiveCostEstimator,
  proactiveRedirectUri,
} from "./production-proactive.js";
import type { ProductionQuietHours } from "./production-quiet-hours.js";
import { createRealEvalModel } from "./production-real-eval.js";
import type { TenantContext } from "./tenant-runtime-parts.js";
import { hostModelSources } from "./tenant-runtime-support.js";

export interface ProactiveWorkNeeds {
  readonly judge: JudgmentPort | undefined;
  readonly proactiveConfiguration: ProactiveConfiguration | undefined;
  readonly proactiveDescriptor: ConfiguredPiModelDescriptor | undefined;
  readonly modelComposition: ProductionConfiguredModelComposition;
  readonly proactiveSecret: SecretReferenceDescriptor | undefined;
  readonly proactiveStore: ProactiveStorePort | undefined;
  readonly proactiveSeal: ProactiveSealPort | undefined;
  readonly durableMemory: DurableMemoryService;
  readonly proactiveScope: { ownerId: OwnerId; agentId: AgentId };
  readonly quietHours: ProductionQuietHours;
}

export async function startProactiveWork(
  tenant: TenantContext,
  {
    judge,
    proactiveConfiguration,
    proactiveDescriptor,
    modelComposition,
    proactiveSecret,
    proactiveStore,
    proactiveSeal,
    durableMemory,
    proactiveScope,
    quietHours,
  }: ProactiveWorkNeeds,
) {
  const { configuration, errorOutput, clock, parts, ownerTimeZone, ids, repository, protector } =
    tenant;
  const memoryImportDuplicates = productionImportDuplicateChecker(
    configuration,
    judge,
    (error) =>
      writeServiceDiagnostic(errorOutput, {
        component: "agent-service",
        event: "memory.import_duplicates_failed",
        code: importDuplicateFailureCode(error),
      }),
    () => clock.now(),
  );
  parts.memoryImportDuplicates = memoryImportDuplicates;
  let memoryClassifier: ProductionMemoryClassifier | undefined;
  if (proactiveConfiguration && proactiveDescriptor && modelComposition)
    memoryClassifier = new ProductionMemoryClassifier({
      model: createRealEvalModel({
        modelRef: proactiveConfiguration.modelRef,
        invoker: (maxOutputTokens) =>
          modelComposition.composition.proactiveModel(proactiveConfiguration.modelRef, {
            maxOutputTokens,
            requestTimeoutMs: proactiveConfiguration.perCheckMs,
            purpose: "memory-capture",
          }),
        cost: proactiveDescriptor.cost,
        requestTimeoutMs: proactiveConfiguration.perCheckMs,
        now: () => clock.now(),
      }),
      dailyLimitMicros: proactiveConfiguration.dailyCostMicros,
      timeZone: ownerTimeZone,
      now: () => clock.now(),
      batchCharacters: MEMORY_CLASSIFICATION_BATCH_CHARACTERS,
      outputTokensPerItem: MEMORY_CLASSIFICATION_OUTPUT_TOKENS_PER_ITEM,
      newId: () => ids.next("memory-classify"),
      onFailure: (error) =>
        writeServiceDiagnostic(errorOutput, {
          component: "agent-service",
          event: "memory.classify_failed",
          code: memoryClassificationFailureCode(error),
        }),
    });
  parts.memoryClassifier = memoryClassifier;
  let proactive: ProductionProactive | undefined;
  if (
    proactiveConfiguration &&
    proactiveSecret &&
    proactiveDescriptor &&
    proactiveStore &&
    proactiveSeal
  ) {
    const oauth = createGoogleOAuth({
      clientId: proactiveConfiguration.gmail.clientId,
      clientSecret: await hostModelSources(configuration).provider.resolve(
        proactiveSecret.ref,
        proactiveSecret.version,
      ),
      redirectUri: proactiveRedirectUri(configuration.publicOrigin),
    });
    const reviewPayloads = repository.payloadStore(configuration.ownerId, configuration.agentId);
    const proactiveMemoryState = repository.productMemoryState();
    const readReviewText = async (ref: string) => {
      const payload = await reviewPayloads.get(ref);
      if (!payload || payload.contentType !== "text/plain" || !protector) return undefined;
      return new TextDecoder("utf-8", { fatal: true }).decode(
        await protector.unprotect({
          ownerId: configuration.ownerId,
          agentId: configuration.agentId,
          payload,
        }),
      );
    };
    const checkupScope = {
      ownerId: configuration.ownerId,
      agentId: configuration.agentId,
    };
    const checkupJobs = repository.memoryProjectionJobs();
    const checkupBook = repository.memoryBook();
    const checkupBasis = repository.memoryBasis();
    const checkup = durableMemory
      ? new MemoryCheckupService({
          scope: checkupScope,
          store: repository.memoryCheckup(),
          state: proactiveMemoryState,
          memory: durableMemory,
          readText: (record) => readReviewText(record.contentRef),
          generationFor: async (memoryId) => {
            return (
              (await checkupJobs.listByMemory(memoryId)).at(-1)?.generationId ??
              (await checkupBook.directGeneration(checkupScope))
            );
          },
          sourceMessageIds: (records) => findSourceMessageIds(checkupBook, checkupScope, records),
          pairs: async () =>
            (await checkupBasis.listHeldPairs(checkupScope)).map(([memoryId, relatedMemoryId]) => ({
              memoryId,
              relatedMemoryId,
            })),
          unusedDays: proactiveConfiguration.reviewMemoryUnusedDays,
          lowConfidenceThreshold: (category) => thresholdFor(MEMORY_AUTO_COMMIT_GATE, category),
          capacity: () =>
            memoryCheckupCapacity(
              proactiveConfiguration.reviewBudgetSeconds,
              proactiveConfiguration.reviewSecondsPerItem,
            ),
          timeZone: ownerTimeZone,
          now: () => clock.now(),
          id: () => ids.next("memory-checkup"),
        })
      : undefined;
    proactive = new ProductionProactive({
      ...(checkup ? { checkup } : {}),
      onLimit: (hit) =>
        writeServiceDiagnostic(errorOutput, {
          component: "agent-service",
          event: "proactive.source_limit_reached",
          ...hit,
        }),
      scope: proactiveScope,
      configuration: proactiveConfiguration,
      timeZone: ownerTimeZone,
      quietPeriods: async () => (await quietHours.read()).periods,
      store: proactiveStore,
      seal: proactiveSeal,
      pending: repository.pendingAuthorizations(),
      oauth,
      reader: createGmailReader({ oauth }),
      sender: createGmailSender({ oauth }),
      readAccount: (accessToken) => readGmailAccount({ accessToken }),
      model: modelComposition.composition.proactiveModel(proactiveConfiguration.modelRef, {
        maxOutputTokens: PROACTIVE_MAX_OUTPUT_TOKENS,
        requestTimeoutMs: proactiveConfiguration.perCheckMs,
      }),
      estimateCostMicros: proactiveCostEstimator(
        proactiveDescriptor.cost,
        PROACTIVE_MAX_OUTPUT_TOKENS,
      ),
      clock,
      ids,
      onDecision: (decision) =>
        writeServiceDiagnostic(errorOutput, {
          component: "agent-service",
          event: "proactive.checked",
          verdict: decision.verdict,
          code: decision.reasonCode,
          fetched: decision.counts.fetched,
          pushed: decision.counts.pushed,
          costMicros: decision.costMicros,
        }),
      onFailure: (error) =>
        writeServiceDiagnostic(errorOutput, {
          component: "agent-service",
          event: "proactive.failed",
          code: stableErrorCode(error),
        }),
      onAuthorizationFailed: (reason) =>
        writeServiceDiagnostic(errorOutput, {
          component: "agent-service",
          event: "proactive.authorization_failed",
          reason,
        }),
      onReadFailed: ({ source, operation, attempts, error }) =>
        writeServiceDiagnostic(errorOutput, {
          component: "agent-service",
          event: "proactive.read_failed",
          source,
          operation,
          attempts,
          code: stableErrorCode(error),
        }),
    });
    await proactive.restore();
  }
  parts.proactive = proactive;
  return { proactive, memoryClassifier, memoryImportDuplicates };
}
