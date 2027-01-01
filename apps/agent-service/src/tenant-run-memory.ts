import {
  type AuthorityFence,
  type ConfiguredCompletionsGenerationModelDescriptor,
  type DurableMemoryService,
  type JudgmentPort,
  type ModelInvocationAdmissionResolver,
  modelUsagePurpose,
  type ProductAuthorityFence,
  RecallPickJudgment,
  type RuntimeRequest,
} from "@himawari-agent/application";
import {
  type ConversationTurnService,
  conversationRecallTokens,
  type HybridMemoryProvider,
  MemoryEpisodeService,
} from "@himawari-agent/memory-engine";
import {
  type RuntimeHealthModel,
  stableErrorCode,
  writeServiceDiagnostic,
} from "@himawari-agent/platform-node";
import { approximateTokens } from "@himawari-agent/runtime-pi";
import { classifiedThreadTitleReader } from "./classified-thread-title.js";
import { type ContextExternalContent, originsOf } from "./context-external-content.js";
import { createLocalVectorCatchUp } from "./local-vector-catch-up.js";
import type { MainModel } from "./main-model.js";
import type { ModelJobs } from "./model-jobs.js";
import { putPayloadOnce } from "./payload-once.js";
import { type PlanUsageBrake, pickWhilePlanLasts } from "./plan-usage-brake.js";
import type { ProductionApplePush } from "./production-apple-push.js";
import { ProductionConversationRecall } from "./production-conversation-recall.js";
import { DEFAULT_MEMORY_BACKGROUND_SETTINGS } from "./production-memory-background.js";
import { DEFAULT_CASCADE_SETTINGS } from "./production-memory-cascade.js";
import type { ProductionMemoryComposition } from "./production-memory-composition.js";
import { DEFAULT_DREAM_SETTINGS } from "./production-memory-dream.js";
import type { ProductionMemoryWriter } from "./production-memory-write.js";
import type { ProductionConfiguredModelComposition } from "./production-model-composition.js";
import type { ProductionRunCompositionOptions } from "./production-run-composition.js";
import { createProductionRunMemory } from "./production-run-memory.js";
import type { TenantContext } from "./tenant-runtime-parts.js";
import { requireValue, siteField } from "./tenant-runtime-support.js";

export interface RunMemoryNeeds {
  readonly durableMemory: DurableMemoryService;
  readonly memoryComposition: ProductionMemoryComposition;
  readonly authority: ProductAuthorityFence;
  readonly authorityLease: AuthorityFence;
  readonly admission: ModelInvocationAdmissionResolver;
  readonly requeueStaleMemoryVectors: () => Promise<void>;
  readonly conversationTurns: ConversationTurnService | undefined;
  readonly health: RuntimeHealthModel;
}

export function startRunMemory(
  tenant: TenantContext,
  {
    durableMemory,
    memoryComposition,
    authority,
    authorityLease,
    admission,
    requeueStaleMemoryVectors,
    conversationTurns,
    health,
  }: RunMemoryNeeds,
) {
  const {
    configuration,
    repository,
    authorityLifecycle,
    clock,
    payloads,
    errorOutput,
    parts,
    protector,
    ownerTimeZone,
    output,
  } = tenant;
  const memory = createProductionRunMemory({
    configuration,
    memory: durableMemory,
    projection: memoryComposition,
    budget: repository.modelBudgetPort(
      configuration.ownerId,
      configuration.agentId,
      authority,
      authorityLease,
    ),
    assertActive: () => authorityLifecycle.assertActive(),
    now: () => clock.now(),
    payloads,
    admission,
    diagnostic: (event) => writeServiceDiagnostic(errorOutput, event),
  });
  parts.governedMemory = memory;
  const approvalThreadTitle = classifiedThreadTitleReader({
    configuration,
    threads: repository.threadRepository(),
    payloads,
    protector,
  });
  parts.approvalThreadTitle = approvalThreadTitle;
  const memoryEpisodes = new MemoryEpisodeService({
    store: repository.memoryEpisodes(),
    threads: repository.threadRepository(),
    readText: async ({ ownerId, agentId, ref }) => {
      const payload = await payloads.get(ref);
      if (!payload || payload.contentType !== "text/plain") return undefined;
      return new TextDecoder("utf-8", { fatal: true }).decode(
        await protector.unprotect({
          ownerId,
          agentId,
          payload,
        }),
      );
    },
    storeText: (input) =>
      putPayloadOnce(payloads, input.ref, () =>
        protector.protect({
          ownerId: input.ownerId,
          agentId: input.agentId,
          ref: input.ref,
          contentType: "text/plain",
          dataClassification: input.dataClassification,
          plaintext: new TextEncoder().encode(input.text),
          createdAt: input.createdAt,
        }),
      ),
    embedder: memoryComposition.projection.embedder,
    timeZone: ownerTimeZone,
    now: () => clock.now(),
  });
  const backgroundEmbed = <T>(
    dataClassification: RuntimeRequest["dataClassification"],
    operation: () => Promise<T>,
  ) =>
    memory.embedForMaintenance(
      {
        deadlineAt: new Date(
          Date.parse(clock.now()) + configuration.deadlines.providerRequestMs,
        ).toISOString(),
        dataClassification,
      },
      operation,
    );
  parts.runMemoryEpisodes = memoryEpisodes;
  const localEmbedding = memoryComposition.localRuntime;
  const catchUpLocalVectors = async () => {
    await requeueStaleMemoryVectors();
    const maintenanceWithin = <T>(
      dataClassification: RuntimeRequest["dataClassification"],
      operation: () => Promise<T>,
    ) =>
      memory.embedForMaintenance(
        {
          deadlineAt: new Date(
            Date.parse(clock.now()) + configuration.deadlines.providerRequestMs,
          ).toISOString(),
          dataClassification,
        },
        operation,
      );
    if (conversationTurns) {
      for (;;) {
        const embedded = await conversationTurns.backfillEmbeddings({
          ownerId: configuration.ownerId,
          agentId: configuration.agentId,
          limit: 100,
          within: maintenanceWithin,
        });
        if (embedded === 0) break;
      }
    }
    if (!memoryEpisodes) return;
    for (;;) {
      const embedded = await memoryEpisodes.backfillEmbeddings({
        ownerId: configuration.ownerId,
        agentId: configuration.agentId,
        limit: 100,
        within: ({ dataClassification }, operation) =>
          memory.embedForMaintenance(
            {
              deadlineAt: new Date(
                Date.parse(clock.now()) + configuration.deadlines.providerRequestMs,
              ).toISOString(),
              dataClassification,
            },
            operation,
          ),
      });
      if (embedded === 0) break;
    }
  };
  const catchUp = createLocalVectorCatchUp({
    run: catchUpLocalVectors,
    failed: (error, retryInMs) =>
      writeServiceDiagnostic(errorOutput, {
        component: "agent-service",
        event: "memory.embedding_catch_up_failed",
        code: stableErrorCode(error),
        retryInMs: String(retryInMs),
      }),
  });
  localEmbedding.observe((state, reasonCode) => {
    const ready = state === "ready";
    health?.observe({
      name: "memory-embedding",
      required: false,
      status: ready ? "healthy" : "unavailable",
      reasonCode: ready ? null : (reasonCode ?? `EMBEDDING_LOCAL_${state.toUpperCase()}`),
    });
    writeServiceDiagnostic(output, {
      component: "agent-service",
      event: "memory.embedding_local_state",
      state,
      ...(reasonCode === null ? {} : { code: reasonCode }),
    });
    catchUp.observe(ready);
  });
  void localEmbedding.start();
  return { memory, memoryEpisodes, backgroundEmbed, approvalThreadTitle };
}

export interface MemoryJobOptionsNeeds {
  readonly memoryEpisodes: MemoryEpisodeService;
  readonly conversationTurns: ConversationTurnService | undefined;
  readonly backgroundEmbed: <T>(
    dataClassification: RuntimeRequest["dataClassification"],
    operation: () => Promise<T>,
  ) => Promise<T>;
  readonly primaryModel: ConfiguredCompletionsGenerationModelDescriptor | undefined;
  readonly memoryWriter: ProductionMemoryWriter;
  readonly externalContent: ContextExternalContent;
  readonly projection: HybridMemoryProvider;
}

export function memoryJobOptions(
  tenant: TenantContext,
  {
    memoryEpisodes,
    conversationTurns,
    backgroundEmbed,
    primaryModel,
    memoryWriter,
    externalContent,
    projection,
  }: MemoryJobOptionsNeeds,
) {
  const { errorOutput, configuration } = tenant;
  return {
    ...(memoryEpisodes
      ? {
          episodes: {
            service: memoryEpisodes,
            ...(conversationTurns ? { turns: conversationTurns } : {}),
            embedWithin: (request, _slot, operation) =>
              backgroundEmbed(request.dataClassification, operation),
            onFailure: (error) =>
              writeServiceDiagnostic(errorOutput, {
                component: "agent-service",
                event: "memory-episode.failed",
                code: stableErrorCode(error),
                ...siteField(error),
              }),
          },
        }
      : {}),
    ...(configuration.memory.dream?.enabled !== false
      ? {
          dream: {
            settings: () => ({
              ...DEFAULT_DREAM_SETTINGS,
              ...configuration.memory.dream,
            }),
            contextWindow:
              primaryModel && "contextWindow" in primaryModel
                ? primaryModel.contextWindow
                : undefined,
            writer: memoryWriter,
            externalOrigins: async (threadId) =>
              originsOf(await externalContent.readThread(threadId)),
            search: (request, query, limit) =>
              backgroundEmbed(request.dataClassification, () =>
                projection.search({
                  ownerId: request.ownerId,
                  agentId: request.agentId,
                  query,
                  limit,
                  relevanceCutoff: true,
                  includeReference: true,
                }),
              ),
            onResult: (result) =>
              writeServiceDiagnostic(errorOutput, {
                component: "agent-service",
                event: "memory-dream.completed",
                batchId: result.batchId,
                created: result.written.created,
                updated: result.written.updated,
                trashed: result.written.trashed,
                ...Object.fromEntries(
                  Object.entries(result.skipped).map(([code, count]) => [`skipped_${code}`, count]),
                ),
              }),
            onFailure: (error) =>
              writeServiceDiagnostic(errorOutput, {
                component: "agent-service",
                event: "memory-dream.failed",
                code: stableErrorCode(error),
                ...siteField(error),
              }),
          },
        }
      : {}),
    ...(configuration.memory.cascade?.enabled !== false
      ? {
          cascade: {
            settings: () => ({
              ...DEFAULT_CASCADE_SETTINGS,
              ...configuration.memory.cascade,
            }),
            writer: memoryWriter,
            search: (request, query, limit) =>
              backgroundEmbed(request.dataClassification, () =>
                projection.search({
                  ownerId: request.ownerId,
                  agentId: request.agentId,
                  query,
                  limit,
                  relevanceCutoff: true,
                  includeReference: true,
                }),
              ),
            onResult: (result) =>
              writeServiceDiagnostic(errorOutput, {
                component: "agent-service",
                event: "memory-cascade.completed",
                batchId: result.batchId,
                updated: result.updated,
                stale: result.stale,
                unsure: result.unsure,
                ...Object.fromEntries(
                  Object.entries(result.skipped).map(([code, count]) => [`skipped_${code}`, count]),
                ),
              }),
            onFailure: (error) =>
              writeServiceDiagnostic(errorOutput, {
                component: "agent-service",
                event: "memory-cascade.failed",
                code: stableErrorCode(error),
                ...siteField(error),
              }),
          },
        }
      : {}),
  } satisfies Partial<NonNullable<ProductionRunCompositionOptions["memoryCapture"]>>;
}

export interface RunMemoryOptionsNeeds {
  readonly modelComposition: ProductionConfiguredModelComposition;
  readonly memoryJobs: ReturnType<typeof memoryJobOptions>;
  readonly automaticModelRef: string;
  readonly mainModel: MainModel;
  readonly health: RuntimeHealthModel;
  readonly applePush: ProductionApplePush | undefined;
  readonly modelJobs: ModelJobs;
  readonly judge: JudgmentPort | undefined;
  readonly planBrake: PlanUsageBrake | undefined;
  readonly memory: ReturnType<typeof createProductionRunMemory>;
  readonly conversationTurns: ConversationTurnService | undefined;
  readonly primaryContextWindow: number | undefined;
}

export function runMemoryOptions(
  tenant: TenantContext,
  {
    modelComposition,
    memoryJobs,
    automaticModelRef,
    mainModel,
    health,
    applePush,
    modelJobs,
    judge,
    planBrake,
    memory,
    conversationTurns,
    primaryContextWindow,
  }: RunMemoryOptionsNeeds,
) {
  const { ownerTimeZone, configuration, repository, errorOutput, payloads, protector, clock } =
    tenant;
  return {
    ...(modelComposition.composition.generateText
      ? {
          memoryCapture: {
            timeZone: ownerTimeZone,
            ...memoryJobs,
            background: {
              settings: () => ({
                ...DEFAULT_MEMORY_BACKGROUND_SETTINGS,
                ...configuration.memory.background,
              }),
              fallbackModelRef: async () => {
                const saved = await repository
                  .ownerPreferences()
                  .read({ ownerId: configuration.ownerId, agentId: configuration.agentId });
                const generation = configuration.modelDescriptors.filter(
                  (descriptor) => descriptor.role !== "embedding",
                );
                const chosen =
                  generation.find((descriptor) => descriptor.ref === saved.modelRef) ??
                  generation.find((descriptor) => descriptor.role === "primary");
                return chosen?.ref === automaticModelRef
                  ? (await mainModel.current()).modelRef
                  : chosen?.ref;
              },
              observe: (dependency) => health?.observe(dependency),
              ...(applePush
                ? {
                    announce: (announcement) =>
                      requireValue(applePush).announceMemoryBackground(
                        announcement,
                        ownerTimeZone.current(),
                      ),
                  }
                : {}),
              onStatusFailure: (error) =>
                writeServiceDiagnostic(errorOutput, {
                  component: "agent-service",
                  event: "memory-background.status_failed",
                  code: stableErrorCode(error),
                }),
            },
            held: (job) => modelJobs.held(job),
            onBackgroundHold: (work, held) =>
              writeServiceDiagnostic(errorOutput, {
                component: "agent-service",
                event: "memory-background.exam_hold",
                work,
                held,
              }),
            onBackgroundFailure: (work, error) =>
              writeServiceDiagnostic(errorOutput, {
                component: "agent-service",
                event: "memory-background.failed",
                work,
                code: stableErrorCode(error),
                ...siteField(error),
              }),
            generate: (request, prompt, gate, purpose, call) => {
              const generateMemoryText = modelComposition?.composition.generateMemoryText;
              if (!generateMemoryText) throw new Error("MEMORY_CAPTURE_MODEL_UNAVAILABLE");
              return modelJobs.run({
                job: call.job,
                mainModelRef: request.modelRef,
                materialTokens: approximateTokens(prompt),
                check: call.check,
                ask: (choice, again) =>
                  generateMemoryText(
                    { ...request, ...choice },
                    prompt,
                    gate,
                    {
                      job: call.job,
                      invocationId: call.invocationId,
                      retryToolCall: call.retryToolCall,
                      purpose: modelUsagePurpose(purpose),
                    },
                    again,
                  ),
              });
            },
          },
        }
      : {}),
    ...(judge && planBrake
      ? {
          recallPick: pickWhilePlanLasts(new RecallPickJudgment(judge), planBrake),
          searchMemoriesAhead: memory.searchOutsideRun,
        }
      : {}),
    ...(conversationTurns
      ? {
          conversationRecall: new ProductionConversationRecall({
            turns: conversationTurns,
            payloads,
            protector,
            embedWithin: (context, operation) => memory.embedWithin(context, operation),
            embedOutsideRun: (context, operation) =>
              memory.embedForExternalRead(context, operation),
            maximumTokens: conversationRecallTokens(primaryContextWindow),
            providerRequestMs: configuration.deadlines.providerRequestMs,
            timeZone: ownerTimeZone,
            now: () => clock.now(),
            onFailure: (error) =>
              writeServiceDiagnostic(errorOutput, {
                component: "agent-service",
                event: "conversation-recall.failed",
                code: stableErrorCode(error),
              }),
          }),
        }
      : {}),
  } satisfies Partial<ProductionRunCompositionOptions>;
}
