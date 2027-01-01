import { createHash } from "node:crypto";
import type { OwnerTimeZoneReader, ProjectPaceConfiguration } from "@himawari-agent/application";
import {
  type AgentRuntimePort,
  type ClockPort,
  type ContextConversationRecallPort,
  ContextFormationService,
  ContextProjectionService,
  type ExecutionLiveFeed,
  type IdGeneratorPort,
  isEarlierAuthority,
  latestRunStop,
  type MemoryPort,
  type MessageEffortPort,
  type ModelEgress,
  type ModelInvocationAdmissionDescriptor,
  type ModelInvocationAdmissionResolver,
  ModelInvocationAdmissionService,
  modelVisibleCeiling,
  type NamedSkillPort,
  type OpeningLine,
  OwnerProfileService,
  type PayloadProtectorPort,
  type PayloadRef,
  type ProductConfiguration,
  RecallOnItsWay,
  RecallPickAhead,
  type RecallPickAheadOptions,
  type RecallPickPort,
  RunAccountReader,
  RunCoordinator,
  type RunEndingReviewPort,
  RunEndingWords,
  RunExecutionInputService,
  type RunExecutionPolicy,
  type RunExecutionSource,
  type RunInCallPort,
  RuntimeContinuationService,
  type RuntimeEvent,
  RuntimeHistoryService,
  type RuntimeProjectionRequest,
  type RuntimeRequest,
  type RuntimeToolPort,
  SessionTraceRecorder,
  ThreadPromptBundleService,
  type ToolRefusalConfiguration,
  type TraceStorePort,
  toolPlaceRecorder,
} from "@himawari-agent/application";
import { canonicalAuthorizationSnapshot } from "@himawari-agent/application/action-intent-snapshot";
import { processStepWritesWholeFile } from "@himawari-agent/gateway-contracts";
import type { SqliteProductStateRepository } from "@himawari-agent/persistence-sqlite";
import type { TrustedModelAdmissionGate } from "@himawari-agent/platform-node";
import {
  type AnswersInTime,
  type AsksAhead,
  type CacheWarmOutcome,
  historyKeptSince,
  type IdleCompactionOutcome,
  PiAgentRuntimeAdapter,
  type PiAgentRuntimeAdapterDependencies,
  type PiModelBindingPort,
  RemotePiRuntime,
  type RuntimeToolCallProgress,
  type SentenceAhead,
} from "@himawari-agent/runtime-pi";
import {
  CALL_PICTURE_ORIGIN,
  type ContextExternalContent,
  markRecalledExternalRecords,
  OWNER_ATTACHMENT_ORIGIN,
} from "./context-external-content.js";
import type { MainModel } from "./main-model.js";
import {
  type MemoryModelCall,
  MemoryModelNotChargedError,
  memoryModelErrorCode,
} from "./memory-model-call.js";
import { watchModelCharge } from "./model-charge-watch.js";
import type { ModelJob } from "./model-jobs.js";
import type { ModelRouteMonitor } from "./model-route-monitor.js";
import { putPayloadOnce } from "./payload-once.js";
import { answerPlacing } from "./production-answer-places.js";
import type { ProductionAuthorityLifecycle } from "./production-authority-lifecycle.js";
import type { ProductionBackgroundCommands } from "./production-background-commands.js";
import {
  BackgroundRoom,
  type BackgroundRoomNotice,
  type RunAtWork,
} from "./production-background-room.js";
import {
  ProductionBackgroundRuns,
  type ProductionBackgroundRunsOptions,
} from "./production-background-runs.js";
import {
  type IdleCompactionObservation,
  ProductionCacheKeepalive,
  requestOutsideARun,
} from "./production-cache-keepalive.js";
import type { ProductionComputerTools } from "./production-computer-tools.js";
import type { FailureSource } from "./production-failure-isolation.js";
import { ProductionFileLabels } from "./production-file-labels.js";
import { isInboxRun } from "./production-inbox-delivery.js";
import {
  DEFAULT_MEMORY_BACKGROUND_SETTINGS,
  type MemoryBackgroundSettings,
  type MemoryBackgroundWork,
  type MemoryWorkRequest,
  type MemoryWorkScope,
  ProductionMemoryBackground,
} from "./production-memory-background.js";
import {
  type MemoryBackgroundAnnouncement,
  type MemoryBackgroundHealth,
  MemoryBackgroundMonitor,
} from "./production-memory-background-status.js";
import {
  backgroundModelAdmission,
  memoryBatchAdmission,
} from "./production-memory-batch-admission.js";
import {
  ProductionMemoryCascade,
  type ProductionMemoryCascadeOptions,
} from "./production-memory-cascade.js";
import {
  ProductionMemoryDream,
  type ProductionMemoryDreamOptions,
} from "./production-memory-dream.js";
import {
  ProductionMemoryEpisodes,
  type ProductionMemoryEpisodesOptions,
} from "./production-memory-episodes.js";
import type { ModelUsageRecording } from "./production-model-composition.js";
import type { OpeningWordsVerdicts } from "./production-opening-words.js";
import type { ProductionProjects } from "./production-projects.js";
import {
  type AnsweredWithRecall,
  ProductionRecallCitations,
} from "./production-recall-citations.js";
import { ProductionRoundTitles } from "./production-round-titles.js";
import {
  ProductionRunDispatchLoop,
  type ProductionRunDispatchLoopFailure,
} from "./production-run-dispatch-loop.js";
import { ProductionRunDispatcher } from "./production-run-dispatcher.js";
import { createProductionRunExpiry } from "./production-run-expiry.js";
import { observeRunEvents, type RunObservationRecording } from "./production-run-observations.js";
import { createProductionRunReconciler } from "./production-run-reconciler.js";
import {
  currentRunId,
  ProductionRunTimings,
  type RunTimingDiagnostic,
} from "./production-run-timing.js";
import type { StepResultCall } from "./production-step-results.js";
import { ProductionThreadTitles } from "./production-thread-titles.js";
import { createProductionTitledRuntime } from "./production-titled-runtime.js";
import type { ProductionToolRecovery } from "./production-tool-recovery.js";
import { ProductionUploadedFiles } from "./production-uploaded-files.js";
import type { CallSentenceAhead } from "./production-voice-brain.js";
import type { ModelOutageBreaker } from "./retry-backoff.js";

const PROJECT_PI_STOP_GRACE_MS = 15_000;
const MINUTE_MS = 60_000;
const PROJECT_PACE: ProjectPaceConfiguration = { quietMinutes: 15, commandMinutes: 60 };

export interface ProductionRunCompositionOptions {
  readonly egress: ModelEgress;
  readonly modelRoute?: Pick<ModelRouteMonitor, "watch">;
  readonly modelOutage?: ModelOutageBreaker;
  readonly externalContent?: Pick<ContextExternalContent, "mark" | "markRunSource" | "read">;
  readonly toolRefusalLimits?: ToolRefusalConfiguration;
  readonly calls?: RunInCallPort;
  readonly endings?: RunEndingReviewPort;
  readonly openingWords?: OpeningWordsVerdicts;
  readonly generateTitle?: (
    request: MemoryWorkRequest,
    prompt: string,
    admission: TrustedModelAdmissionGate,
  ) => Promise<string>;
  readonly generateFileLabels?: (
    request: MemoryWorkRequest,
    prompt: string,
    admission: TrustedModelAdmissionGate,
    files: number,
  ) => Promise<string>;
  readonly generateStepResults?: (
    request: MemoryWorkRequest,
    prompt: string,
    admission: TrustedModelAdmissionGate,
    call: StepResultCall,
  ) => Promise<string>;
  readonly onTitleFailure?: (error: unknown) => void;
  readonly mainModel?: Pick<MainModel, "consider" | "afterCompaction">;
  readonly onCacheKeepaliveFailure?: (error: unknown) => void;
  readonly onIdleCompaction?: (observation: IdleCompactionObservation) => void;
  readonly memoryCapture?: {
    readonly timeZone: OwnerTimeZoneReader;
    readonly generate: (
      request: MemoryWorkRequest,
      prompt: string,
      admission: TrustedModelAdmissionGate,
      purpose: string,
      call: MemoryModelCall,
    ) => Promise<string>;
    readonly episodes?: Pick<
      ProductionMemoryEpisodesOptions,
      "service" | "turns" | "embedWithin" | "onFailure"
    >;
    readonly dream?: Pick<
      ProductionMemoryDreamOptions,
      | "settings"
      | "contextWindow"
      | "writer"
      | "externalOrigins"
      | "search"
      | "onResult"
      | "onFailure"
    >;
    readonly cascade?: Pick<
      ProductionMemoryCascadeOptions,
      "settings" | "writer" | "search" | "onResult" | "onFailure"
    >;
    readonly background?: {
      readonly settings: () => MemoryBackgroundSettings;
      readonly fallbackModelRef: () => Promise<string | undefined>;
      readonly observe?: (health: MemoryBackgroundHealth) => void;
      readonly announce?: (announcement: MemoryBackgroundAnnouncement) => Promise<void>;
      readonly onStatusFailure?: (error: unknown) => void;
    };
    readonly held?: (job: ModelJob) => Promise<boolean>;
    readonly onBackgroundFailure?: (work: string, error: unknown) => void;
    readonly onBackgroundHold?: (work: string, held: boolean) => void;
  };
  readonly configuration: Pick<
    ProductConfiguration,
    "ownerId" | "agentId" | "concurrency" | "deadlines"
  > & {
    readonly runPolicy?: Pick<
      NonNullable<ProductConfiguration["runPolicy"]>,
      "freezeThreadPrompts" | "userComputers" | "inbox"
    >;
  };
  readonly repository: SqliteProductStateRepository;
  readonly authority: Pick<
    ProductionAuthorityLifecycle,
    "authorityFence" | "authorityLease" | "assertActive" | "isAccepting"
  >;
  readonly models: PiModelBindingPort;
  readonly modelRegistry: readonly ModelInvocationAdmissionDescriptor[];
  readonly protector: PayloadProtectorPort;
  readonly memory: Pick<MemoryPort, "search">;
  readonly conversationRecall?: ContextConversationRecallPort;
  readonly messageEffort?: MessageEffortPort;
  readonly recallPick?: RecallPickPort;
  readonly searchMemoriesAhead?: RecallPickAheadOptions["searchMemories"];
  readonly answeredWithRecall?: (answered: AnsweredWithRecall) => void;
  readonly namedSkills?: NamedSkillPort;
  readonly tools: RuntimeToolPort;
  readonly backgroundCommands?: ProductionBackgroundCommands;
  readonly resumeBackgroundCommands?: ProductionBackgroundRunsOptions["resume"];
  readonly nextRound?: ConstructorParameters<typeof RunCoordinator>[0]["nextRound"];
  readonly live?: Pick<ExecutionLiveFeed, "changed" | "thought">;
  readonly openingLine?: Pick<
    OpeningLine,
    "assistantText" | "assistantTextOver" | "withdraw" | "toolProgress"
  >;
  readonly answersInTime?: Omit<AnswersInTime, "applies" | "onThoughtTold">;
  readonly modelUsage?: ModelUsageRecording;
  readonly runObservations?: RunObservationRecording;
  readonly onModelAdmissionFailed?: (
    request: RuntimeRequest,
    failure: { readonly code: string; readonly reason: string | null },
  ) => void;
  readonly onModelResponse?: PiAgentRuntimeAdapterDependencies["onModelResponse"];
  readonly modelFallback?: PiAgentRuntimeAdapterDependencies["modelFallback"];
  readonly computerRoom?: ProductionComputerTools["roomForMore"];
  readonly failureWindowMs?: number;
  readonly onBackgroundRoomNotice?: (notice: BackgroundRoomNotice) => void;
  readonly onBackgroundRoomFailure?: (error: unknown) => void;
  readonly summaryFromRecord?: PiAgentRuntimeAdapterDependencies["summaryFromRecord"];
  readonly onCompactionSummaryRequest?: (
    request: RuntimeRequest,
    summary: { readonly sharedHead: boolean },
  ) => void;
  readonly onCallWrittenInThought?: (request: RuntimeRequest) => void;
  readonly onWentRoundInCircles?: PiAgentRuntimeAdapterDependencies["onWentRoundInCircles"];
  readonly onAskedAgainWithRecall?: (request: RuntimeRequest) => void;
  readonly onAskedAhead?: AsksAhead["onSettled"];
  readonly onModelStreamResent?: (
    request: RuntimeRequest,
    failure: { readonly code: string; readonly message: string },
  ) => void;
  readonly onModelStreamFailed?: (
    request: RuntimeRequest,
    failure: { readonly code: string; readonly message: string },
  ) => void;
  readonly policy: (source: RunExecutionSource) => Promise<RunExecutionPolicy>;
  readonly searchText?: (source: RunExecutionSource) => string | undefined;
  readonly clock: ClockPort;
  readonly ids: IdGeneratorPort;
  readonly instanceId: string;
  readonly cwd: string;
  readonly agentDir: string;
  readonly timeZone: OwnerTimeZoneReader;
  readonly memorySnapshotCharacters?: number;
  readonly onFailure: (failure: ProductionRunDispatchLoopFailure) => void;
  readonly isolateFailure?: (error: unknown, source: FailureSource) => Promise<void>;
  readonly onRunTiming?: (diagnostic: RunTimingDiagnostic) => void;
  readonly projectPace?: ProjectPaceConfiguration;
  readonly onProjectPiFailure?: (request: RuntimeRequest, code: string, detail: string) => void;
  readonly projects?: Pick<
    ProductionProjects,
    | "remote"
    | "runtime"
    | "lineOf"
    | "lastModelResponse"
    | "toolProgress"
    | "toolResult"
    | "runEnded"
  >;
  readonly recovery?: Pick<ProductionToolRecovery, "runtime">;
  readonly onRunSettled?: (runId: string, status: "completed" | "failed" | "cancelled") => void;
  readonly onRunAbandoned?: (runId: string) => void;
  readonly onRunFailed?: (runId: RuntimeRequest["runId"]) => void;
  readonly onAnswerPlaceFailure?: (error: unknown) => void;
  readonly onEndingWordsFailure?: (runId: RuntimeRequest["runId"], error: unknown) => void;
  readonly onBackgroundFailure?: (runId: string, error: unknown) => void;
}

function liveTrace(
  trace: TraceStorePort,
  live: Pick<ExecutionLiveFeed, "changed"> | undefined,
): TraceStorePort {
  if (!live) return trace;
  return {
    appendNext: async (event) => {
      const appended = await trace.appendNext(event);
      live.changed(appended.runId);
      return appended;
    },
    append: (event) => trace.append(event),
    readRun: (runId, afterSequence, limit) => trace.readRun(runId, afterSequence, limit),
    readSession: (sessionId, afterRecordedAt, limit) =>
      trace.readSession(sessionId, afterRecordedAt, limit),
    readRecentByType: (input) => trace.readRecentByType(input),
  };
}

export function createProductionRunComposition(options: ProductionRunCompositionOptions) {
  const { configuration, repository, authority, clock, ids, protector } = options;
  const { ownerId, agentId } = configuration;
  const fence = authority.authorityFence();
  const lease = authority.authorityLease();
  const timings = new ProductionRunTimings();
  const payloads = repository.payloadStore(ownerId, agentId);
  const artifacts = timings.methods(
    repository.runPayloadArtifactPort(ownerId, agentId, { product: fence, lease }),
    { commit: "payload.commit" },
  );
  const dispatch = repository.runDispatch(ownerId, agentId, fence, lease, options.instanceId);
  const checkpoints = timings.methods(repository.runCheckpointStore(ownerId, agentId, fence), {
    read: "checkpoint.read",
    compareAndSet: "checkpoint.write",
  });
  const admission: ModelInvocationAdmissionResolver = async (scope) => {
    if (scope.ownerId !== ownerId || scope.agentId !== agentId || !scope.executionLease)
      return undefined;
    await authority.assertActive();
    return timings.methods(
      new ModelInvocationAdmissionService({
        ownerId,
        agentId,
        runId: scope.runId,
        executionLease: scope.executionLease,
        dispatch,
        invocations: options.modelRoute
          ? options.modelRoute.watch(
              repository.modelInvocationIdentityPort(ownerId, agentId, fence, lease),
            )
          : repository.modelInvocationIdentityPort(ownerId, agentId, fence, lease),
        clock,
        registry: options.modelRegistry,
      }),
      { begin: "model.admission" },
      () => scope.runId,
    );
  };
  const trace = timings.methods(
    new SessionTraceRecorder({
      trace: timings.methods(liveTrace(repository.traceStore(), options.live), {
        appendNext: "trace.append",
      }),
      artifacts,
      protector: timings.methods(protector, { protect: "trace.protect" }, currentRunId),
      audit: timings.methods(repository.auditLedger(), { append: "trace.audit" }, currentRunId),
      clock,
      ids,
    }),
    { record: "trace.record" },
  );
  const recallCitations = new ProductionRecallCitations(
    (input) => trace.record(input),
    options.answeredWithRecall,
  );
  const markToolPlace = toolPlaceRecorder({
    trace: repository.traceStore(),
    record: (input) => trace.record(input),
  });
  const externalContent = options.externalContent;
  const recallPick = options.recallPick;
  const profileText = new Map<string, string>();
  const preferences = repository.ownerPreferences();
  const profile = new OwnerProfileService({
    state: repository.productMemoryState(),
    pins: repository.memoryBook(),
    ownerName: async (scope) => (await preferences.read(scope)).name,
    readText: async (record) => {
      const cached = profileText.get(record.contentRef);
      if (cached !== undefined) return cached;
      const payload = await payloads.get(record.contentRef);
      if (!payload || payload.contentType !== "text/plain") return undefined;
      const text = new TextDecoder("utf-8", { fatal: true }).decode(
        await protector.unprotect({ ownerId, agentId, payload }),
      );
      if (profileText.size >= 2000) profileText.clear();
      profileText.set(record.contentRef, text);
      return text;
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
          createdAt: clock.now(),
        }),
      ),
    digest: (text) => createHash("sha256").update(text).digest("hex"),
    reminders: repository.memoryReminders(),
    conversations: repository.conversationTurns(),
    ...(options.memorySnapshotCharacters
      ? { snapshotCharacterBudget: options.memorySnapshotCharacters }
      : {}),
    timeZone: options.timeZone,
  });
  const history = new RuntimeHistoryService({
    ownerId,
    agentId,
    clock,
    ids,
    artifacts,
    payloads,
    protector,
  });
  const recallOnItsWay = new RecallOnItsWay();
  const { searchMemoriesAhead } = options;
  const pickAhead =
    recallPick && searchMemoriesAhead
      ? new RecallPickAhead({
          ownerId,
          agentId,
          pick: recallPick,
          profile,
          searchMemories: searchMemoriesAhead,
          ...(options.conversationRecall ? { conversations: options.conversationRecall } : {}),
          threads: repository.threadRepository(),
          readText: async (ref) => {
            const payload = await payloads.get(ref);
            if (!payload?.contentType.startsWith("text/")) return undefined;
            return new TextDecoder().decode(
              await protector.unprotect({ ownerId, agentId, payload }),
            );
          },
          clock,
          deadlineMs: options.configuration.deadlines.providerRequestMs,
        })
      : undefined;
  const context = timings.methods(
    new ContextFormationService({
      recallOnItsWay,
      history,
      profile,
      ...(options.messageEffort ? { effort: options.messageEffort } : {}),
      memory: {
        search: (request) =>
          timings.measure(request.runId, "memory.search", () => options.memory.search(request)),
      },
      ...(recallPick
        ? { pick: timings.methods(recallPick, { pick: "recall.pick" }, currentRunId) }
        : {}),
      ...(pickAhead ? { pickedAhead: pickAhead } : {}),
      ...(externalContent
        ? {
            memoriesShown: async (request, memoryIds) => {
              await markRecalledExternalRecords({
                marker: externalContent,
                state: repository.productMemoryState(),
                runId: request.runId,
                ownerId: request.ownerId,
                agentId: request.agentId,
                memoryIds,
              });
            },
          }
        : {}),
      ...(options.conversationRecall
        ? {
            conversations: recallCitations.conversations(
              timings.methods(options.conversationRecall, { find: "recall.find" }),
            ),
            runtimeHistoryKeptSince: historyKeptSince,
          }
        : {}),
      trace,
      artifacts,
      payloads,
      protector,
      clock,
      ids,
      threads: repository.threadRepository(),
      ledger: repository.decisionLedger(),
    }),
    { form: "context.form" },
  );
  const resolvedProjection = timings.methods(
    new ContextProjectionService({
      recallOnItsWay,
      history,
      ownerId,
      agentId,
      threads: repository.threadRepository(),
      checkpoints,
      payloads,
      artifacts,
      protector,
      clock,
      ids,
      ...(options.namedSkills ? { skills: options.namedSkills } : {}),
    }),
    {
      resolveProjection: "pi.resolve_projection",
      historyMessageRef: "pi.history_message",
      captureHistory: "pi.history_write",
      loadHistory: "pi.history_read",
      captureFinalAnswer: "pi.final_answer",
    },
  );
  const contentProjection: typeof resolvedProjection = Object.assign(
    Object.create(resolvedProjection) as typeof resolvedProjection,
    {
      captureFinalAnswer: (input: Parameters<typeof resolvedProjection.captureFinalAnswer>[0]) =>
        resolvedProjection.captureFinalAnswer({
          ...input,
          text: recallCitations.finalAnswer(input.runId, input.text),
        }),
      captureStoppedAnswer: (input: Parameters<typeof resolvedProjection.captureFinalAnswer>[0]) =>
        resolvedProjection.captureStoppedAnswer({
          ...input,
          text: recallCitations.stoppedAnswer(input.text),
        }),
      resolveProjection: async (request: RuntimeProjectionRequest) => {
        const [resolved, livePicture] = await Promise.all([
          resolvedProjection.resolveProjection(request),
          options.calls?.pictureSaidWith?.(request.runId),
          externalContent?.markRunSource(request.runId),
        ]);
        if (resolved.ownerAttachments)
          await externalContent?.mark(request.runId, OWNER_ATTACHMENT_ORIGIN);
        if (!livePicture) return resolved;
        await externalContent?.mark(request.runId, CALL_PICTURE_ORIGIN);
        return { ...resolved, prompt: { ...resolved.prompt, livePicture } };
      },
    },
  );
  const projection = contentProjection;
  const accounts = new RunAccountReader({
    ownerId,
    agentId,
    trace: repository.traceStore(),
    payloads,
    protector,
  });
  const endingWords = new RunEndingWords({
    account: (runId) => accounts.read(runId),
    answerLocale: async (threadId) =>
      (await repository.threadRepository().read(ownerId, agentId, threadId))?.answerLocale ?? "",
    keep: ({ runId, ending, text }) =>
      contentProjection.captureStoppedAnswer({
        runId,
        ending,
        text,
        dataClassification: "private",
      }),
  });
  const reportedWords = async (
    runId: RuntimeRequest["runId"],
    words: Promise<PayloadRef | null>,
  ) => {
    try {
      return await words;
    } catch (error) {
      options.onEndingWordsFailure?.(runId, error);
      return null;
    }
  };
  const failedAnswer = (
    runId: RuntimeRequest["runId"],
    threadId: NonNullable<RuntimeRequest["threadId"]>,
  ) => reportedWords(runId, endingWords.failed(runId, threadId));
  const continuations = new RuntimeContinuationService({
    artifacts,
    payloads,
    protector,
    clock,
    ids,
    authorizeAuthorityChange: async (request, ref, previousAuthority) => {
      const saved = await checkpoints.read(request.runId);
      const stop = latestRunStop(saved?.checkpoint);
      return (
        stop !== undefined &&
        stop.continuationRef === ref &&
        (stop.authority === null
          ? previousAuthority.deploymentId === request.executionLease.deploymentId &&
            isEarlierAuthority(previousAuthority, request.executionLease)
          : canonicalAuthorizationSnapshot(previousAuthority) ===
            canonicalAuthorizationSnapshot(stop.authority))
      );
    },
    assertActive: async (request) => {
      if (request.ownerId !== ownerId || request.agentId !== agentId)
        throw new Error("RUNTIME_SCOPE_INVALID");
      await authority.assertActive();
      await dispatch.assertHeld({
        runId: request.runId,
        executionLeaseId: request.executionLease.executionLeaseId,
        expectedLeaseRevision: request.executionLease.expectedLeaseRevision,
      });
      const current = await repository.runLifecycle(ownerId, agentId, fence).readRun(request.runId);
      if (!current || current.run.status !== "running") throw new Error("RUNTIME_RUN_NOT_ACTIVE");
    },
  });
  const promptBundles =
    configuration.runPolicy?.freezeThreadPrompts === false
      ? undefined
      : timings.methods(
          new ThreadPromptBundleService({
            store: repository.threadPromptBundles(),
            payloads,
            artifacts,
            protector,
            clock,
            ids,
            trace: (input) => trace.record(input),
          }),
          { resolve: "pi.prompt_bundle" },
        );
  const madeWay = async ({ ownerId, agentId, runId }: RuntimeRequest): Promise<boolean> =>
    (await repository.threadRepository().listSetAside({ ownerId, agentId, runIds: [runId] }))
      .length > 0;
  const leaseOutsideARun = (
    purpose: string,
    threadId: string | null,
  ): RuntimeRequest["executionLease"] =>
    Object.freeze({
      executionLeaseId:
        `${purpose}:${threadId}` as RuntimeRequest["executionLease"]["executionLeaseId"],
      expectedLeaseRevision: 0,
      authorityLeaseId: lease.leaseId,
      authorityFencingToken: lease.fencingToken,
      deploymentId: fence.deploymentId,
      authorityEpoch: fence.authorityEpoch,
      fencingToken: fence.fencingToken,
      consumerId: options.instanceId,
    });
  const cacheKeepaliveFailure = (error: unknown) => options.onCacheKeepaliveFailure?.(error);
  const cacheKeepalive: ProductionCacheKeepalive = new ProductionCacheKeepalive({
    ownerId,
    agentId,
    store: repository.cacheKeepalive(),
    payloads,
    protector,
    ids,
    now: () => clock.now(),
    assertActive: () => authority.assertActive(),
    authority: () => ({ fence, lease }),
    executionLease: (threadId) => leaseOutsideARun("cache-keepalive", threadId),
    warm: (input): Promise<CacheWarmOutcome> => chatRuntime.warmCache(input),
    idleCompaction: {
      history: async (threadId) => {
        const latest = await repository
          .threadRepository()
          .readLatestRuntimeHistory(ownerId, agentId, threadId);
        return latest && resolvedProjection.loadHistory(latest.reference, modelVisibleCeiling());
      },
      compact: (input): Promise<IdleCompactionOutcome> => chatRuntime.compactWhileIdle(input),
      save: (base, messages) =>
        resolvedProjection.captureHistory({
          runId: base.runId,
          dataClassification: base.dataClassification,
          messages,
          base,
        }),
      cache: (input) => chatRuntime.cacheAfterCompaction(input),
      onOutcome: (observation) => options.onIdleCompaction?.(observation),
    },
    ...(options.mainModel ? { mainModel: options.mainModel } : {}),
    onFailure: cacheKeepaliveFailure,
  });
  const observeRunEvent = options.runObservations
    ? observeRunEvents({ ownerId, agentId, recording: options.runObservations })
    : undefined;
  const placeAnswerOf = answerPlacing({
    ownerId,
    agentId,
    threads: repository.threadRepository(),
    onFailure: (error) => options.onAnswerPlaceFailure?.(error),
  });
  const observedEvents = {
    onRunEvent: async (event: RuntimeEvent) => {
      await placeAnswerOf(event);
      await observeRunEvent?.(event);
    },
  };
  const liveProgress = options.openingLine
    ? {
        onAssistantText: (
          request: RuntimeRequest,
          message: { readonly timestamp: unknown; readonly text: string },
        ) =>
          options.openingLine?.assistantText({
            threadId: request.threadId,
            runId: request.runId,
            timestamp: message.timestamp,
            text: recallCitations.liveText(message.text),
          }),
        onAssistantTextOver: (
          { threadId, runId }: RuntimeRequest,
          { timestamp }: { readonly timestamp: unknown },
        ) => options.openingLine?.assistantTextOver({ threadId, runId, timestamp }),
        onToolCallProgress: (request: RuntimeRequest, progress: RuntimeToolCallProgress) =>
          options.openingLine?.toolProgress({
            threadId: request.threadId,
            runId: request.runId,
            calls: progress.calls.map(({ content, ...call }) =>
              content !== undefined && processStepWritesWholeFile(call.name)
                ? { ...call, content }
                : call,
            ),
          }),
      }
    : {};
  const { computerRoom } = options;
  let loopRef: ProductionRunDispatchLoop | undefined;
  const room = new BackgroundRoom({
    nowMs: () => Date.parse(clock.now()),
    peakWindowMs: options.failureWindowMs ?? configuration.deadlines.runMs,
    ...(computerRoom
      ? {
          roomForMore: async (runs: readonly RunAtWork[]) => {
            const lines = await Promise.all(
              runs.map(({ threadId }) => options.projects?.lineOf(threadId)),
            );
            return computerRoom(runs.filter((_run, index) => lines[index] === undefined));
          },
        }
      : {}),
    onChanged: () => loopRef?.wakeup(),
    ...(options.onBackgroundRoomNotice ? { onNotice: options.onBackgroundRoomNotice } : {}),
    ...(options.onBackgroundRoomFailure ? { onFailure: options.onBackgroundRoomFailure } : {}),
  });
  const chatRuntime: PiAgentRuntimeAdapter = new PiAgentRuntimeAdapter({
    egress: options.egress,
    ...observedEvents,
    ...(options.toolRefusalLimits ? { toolRefusalLimits: options.toolRefusalLimits } : {}),
    continuations,
    projection,
    ...(promptBundles ? { promptBundles } : {}),
    account: (runId) => accounts.read(runId),
    ...(options.calls
      ? {
          calls: options.calls,
          asksAhead: {
            admission: ({ runId, threadId }) => {
              const executionLease = leaseOutsideARun("ask-ahead", threadId);
              return {
                executionLease,
                admission: requestOutsideARun({
                  runId,
                  invocationId: ids.next("ask-ahead"),
                  purpose: "ask-ahead",
                  executionLease,
                  authority: { fence, lease },
                  now: () => clock.now(),
                }),
              };
            },
            madeWay,
            ...(options.onAskedAhead ? { onSettled: options.onAskedAhead } : {}),
          } satisfies AsksAhead,
        }
      : {}),
    ...(options.endings ? { endings: options.endings } : {}),
    ...(options.openingWords
      ? {
          openingWords: {
            ...options.openingWords,
            withdrawn: ({ threadId, runId }, { timestamp }) =>
              options.openingLine?.withdraw({ threadId, runId, timestamp }),
          },
        }
      : {}),
    tools: timings.methods(
      options.tools,
      {
        listAuthorized: "tool.list",
        preflight: "tool.preflight",
        execute: "tool.execute",
      },
      (args) => {
        const first = args[0];
        if (typeof first === "string") return first;
        const runId = (first as { readonly runId?: unknown } | undefined)?.runId;
        return typeof runId === "string" ? runId : undefined;
      },
    ),
    models: options.models,
    cwd: options.cwd,
    ...(configuration.runPolicy?.userComputers ? { toolsRunInComputer: true } : {}),
    agentDir: options.agentDir,
    timeZone: options.timeZone,
    admission,
    measure: (runId, name, work) => timings.measure(runId, name, work),
    now: () => clock.now(),
    logicalSlot: (_request, ordinal) => `agent-stream:${ordinal}`,
    ...liveProgress,
    ...(options.answersInTime
      ? {
          answersInTime: {
            ...options.answersInTime,
            applies: async ({ runId, threadId }: RuntimeRequest) =>
              threadId !== null &&
              !isInboxRun(runId) &&
              (await repository.threadRepository().readMain(ownerId, agentId)) === threadId,
            onThoughtTold: ({ runId, threadId }: RuntimeRequest, words: string | null) =>
              options.live?.thought({ threadId, runId, words }),
          },
        }
      : {}),
    ...(options.onModelStreamFailed ? { onModelStreamFailed: options.onModelStreamFailed } : {}),
    ...(options.onAskedAgainWithRecall
      ? { onAskedAgainWithRecall: options.onAskedAgainWithRecall }
      : {}),
    ...(options.onCallWrittenInThought
      ? { onCallWrittenInThought: options.onCallWrittenInThought }
      : {}),
    onWentRoundInCircles: (request, dropped) => {
      const { threadId, runId } = request;
      options.openingLine?.withdraw({ threadId, runId, timestamp: dropped.timestamp });
      options.onWentRoundInCircles?.(request, dropped);
    },
    ...(options.onModelStreamResent ? { onModelStreamResent: options.onModelStreamResent } : {}),
    cacheRetention: async (request: RuntimeRequest) =>
      request.threadId !== null &&
      (await repository.threadRepository().readMain(ownerId, agentId)) === request.threadId
        ? "long"
        : undefined,
    cacheKeepalive: {
      turnStarted: (request) => cacheKeepalive.turnStarted(request),
      keptWarmUntil: (request) => cacheKeepalive.keptWarmUntil(request),
      remember: async (request, snapshot): Promise<void> => {
        if (!(await madeWay(request))) await cacheKeepalive.remember(request, snapshot);
      },
      onFailure: cacheKeepaliveFailure,
    },
    ...(options.summaryFromRecord ? { summaryFromRecord: options.summaryFromRecord } : {}),
    ...(options.onCompactionSummaryRequest
      ? { onCompactionSummaryRequest: options.onCompactionSummaryRequest }
      : {}),
    ...(options.onModelAdmissionFailed
      ? { onModelAdmissionFailed: options.onModelAdmissionFailed }
      : {}),
    onModelResponse: (request, response) => {
      room.modelAnswered(response);
      options.onModelResponse?.(request, response);
    },
    ...(options.modelFallback ? { modelFallback: options.modelFallback } : {}),
    ...(options.modelUsage ? { usage: options.modelUsage } : {}),
  });
  const pace = options.projectPace ?? PROJECT_PACE;
  const workRuntime: AgentRuntimePort = options.projects
    ? options.projects.runtime(
        chatRuntime,
        new RemotePiRuntime({
          ...observedEvents,
          ...liveProgress,
          remote: (request) =>
            (options.projects as NonNullable<typeof options.projects>).remote(request),
          onToolProgress: (request, progress) =>
            (options.projects as NonNullable<typeof options.projects>).toolProgress(
              request,
              progress,
            ),
          onToolResult: (request, result) =>
            (options.projects as NonNullable<typeof options.projects>).toolResult(request, result),
          projection,
          continuations,
          lastModelResponse: (request) => options.projects?.lastModelResponse(request),
          ...(options.tools.subscribeSteer
            ? { subscribeSteer: options.tools.subscribeSteer.bind(options.tools) }
            : {}),
          carriedNotes: async (runId) => (await options.tools.carriedNotes?.(runId)) ?? [],
          wordsHeard: (runId, refs, at) => options.tools.wordsHeard?.(runId, refs, at),
          wordsHeld: (runId, ref) => options.tools.wordsHeld?.(runId, ref),
          ...(options.onProjectPiFailure ? { onFailure: options.onProjectPiFailure } : {}),
          now: () => clock.now(),
          stopGraceMs: PROJECT_PI_STOP_GRACE_MS,
          pace: {
            quietMs: pace.quietMinutes * MINUTE_MS,
            commandMs: pace.commandMinutes * MINUTE_MS,
          },
        }),
      )
    : chatRuntime;
  const runtime = options.recovery?.runtime(workRuntime, options.tools, projection) ?? workRuntime;
  const titles = options.generateTitle
    ? new ProductionThreadTitles({
        threads: repository.threadRepository(),
        payloads,
        protector,
        clock,
        authority: () => authority.authorityFence(),
        assertActive: () => authority.assertActive(),
        externalTag: () => options.egress.externalTag(),
        generate: async (request, prompt, onAdmitted) => {
          const gate = await admission(request);
          if (!gate || !options.generateTitle)
            throw new Error("THREAD_TITLE_ADMISSION_UNAVAILABLE");
          return options.generateTitle(request, prompt, {
            context: gate.context,
            begin: async (input) => {
              const result = await gate.begin({ ...input, budgetAccount: "thread-title" });
              if (result.disposition !== "fresh") return result;
              const { permit } = result;
              return {
                ...result,
                permit: {
                  assertActive: () => permit.assertActive(),
                  releaseReserved: () => permit.releaseReserved(),
                  settle: (usage) => permit.settle(usage),
                  settleRejected: (rejection) => permit.settleRejected(rejection),
                  markUnknown: (reason) => permit.markUnknown(reason),
                  markStarted: async () => {
                    await permit.markStarted();
                    onAdmitted();
                  },
                },
              };
            },
          });
        },
        onFailure: (error) => options.onTitleFailure?.(error),
        mainRounds: { wake: (request) => roundTitleBackground?.wake(request) },
      })
    : undefined;
  const memoryCaptureOptions = options.memoryCapture;
  const memoryBatchStore = repository.memoryChangeBatches();
  const memoryBudget = repository.modelBudgetPort(ownerId, agentId, fence, lease);
  const claimant = () => authority.authorityLease().leaseId;
  const memoryEpisodeOptions = memoryCaptureOptions?.episodes;
  const memoryEpisodes = memoryEpisodeOptions
    ? new ProductionMemoryEpisodes({
        service: memoryEpisodeOptions.service,
        ...(memoryEpisodeOptions.turns ? { turns: memoryEpisodeOptions.turns } : {}),
        threads: repository.threadRepository(),
        payloads,
        protector,
        store: memoryBatchStore,
        clock,
        assertActive: () => authority.assertActive(),
        claimant,
        generate: (request, prompt, purpose, call) =>
          backgroundMemoryGeneration(request, prompt, purpose, call),
        ...(memoryEpisodeOptions.embedWithin
          ? { embedWithin: memoryEpisodeOptions.embedWithin }
          : {}),
        onFailure: memoryEpisodeOptions.onFailure,
      })
    : undefined;
  const dreamOptions = memoryCaptureOptions?.dream;
  const memoryDream =
    memoryCaptureOptions && dreamOptions
      ? new ProductionMemoryDream({
          ...dreamOptions,
          store: memoryBatchStore,
          state: repository.productMemoryState(),
          book: repository.memoryBook(),
          timeZone: memoryCaptureOptions.timeZone,
          payloads,
          protector,
          clock,
          assertActive: () => authority.assertActive(),
          claimant,
          externalTag: () => options.egress.externalTag(),
          generate: (request, prompt, call) =>
            backgroundMemoryGeneration(request, prompt, "memory-consolidation", call),
        })
      : undefined;
  const cascadeOptions = memoryCaptureOptions?.cascade;
  const memoryCascade =
    memoryCaptureOptions && cascadeOptions
      ? new ProductionMemoryCascade({
          ...cascadeOptions,
          store: memoryBatchStore,
          state: repository.productMemoryState(),
          book: repository.memoryBook(),
          timeZone: memoryCaptureOptions.timeZone,
          payloads,
          protector,
          clock,
          assertActive: () => authority.assertActive(),
          claimant,
          externalTag: () => options.egress.externalTag(),
          generate: (request, prompt, call) =>
            backgroundMemoryGeneration(request, prompt, "memory-consolidation", call),
        })
      : undefined;
  const memoryPaused = () =>
    repository
      .memoryBook()
      .readSettings({ ownerId, agentId })
      .then(({ capturePaused }) => capturePaused);
  async function backgroundMemoryGeneration(
    request: MemoryWorkRequest,
    prompt: string,
    purpose: string,
    call: MemoryModelCall,
  ): Promise<string> {
    if (!memoryCaptureOptions) throw new Error("MEMORY_CAPTURE_MODEL_UNAVAILABLE");
    if (!call.batchId) throw new Error("MEMORY_BATCH_REQUIRED");
    const watch = watchModelCharge(
      memoryBatchAdmission(
        {
          ownerId,
          agentId,
          budget: memoryBudget,
          assertActive: () => authority.assertActive(),
          now: () => clock.now(),
        },
        { batchId: call.batchId, claimedBy: claimant() },
      ),
    );
    try {
      return await memoryCaptureOptions.generate(request, prompt, watch.gate, purpose, call);
    } catch (error) {
      if (!watch.charged()) throw new MemoryModelNotChargedError(error);
      throw error;
    }
  }
  const examHold = (job: ModelJob) => {
    const held = memoryCaptureOptions?.held;
    return held ? { held: () => held(job) } : {};
  };
  const memoryWork: MemoryBackgroundWork[] = [
    ...(memoryEpisodes
      ? [
          {
            name: "memory-episode",
            run: (request: MemoryWorkRequest) => memoryEpisodes.runDue(request),
            backlog: (scope: MemoryWorkScope) => memoryEpisodes.backlog(scope),
            stop: () => memoryEpisodes.stop(),
          } satisfies MemoryBackgroundWork,
        ]
      : []),
    ...(memoryDream
      ? [
          {
            name: "memory-dream",
            ...examHold("memory-dream"),
            run: (request: MemoryWorkRequest) => memoryDream.runDue(request),
            backlog: (scope: MemoryWorkScope) => memoryDream.backlog(scope),
            stop: () => memoryDream.stop(),
          } satisfies MemoryBackgroundWork,
        ]
      : []),
    ...(memoryCascade
      ? [
          {
            name: "memory-cascade",
            ...examHold("memory-cascade"),
            run: (request: MemoryWorkRequest) => memoryCascade.runPending(request),
            backlog: async (scope: MemoryWorkScope) => {
              const pending = await memoryBatchStore.cascadeBacklog(scope);
              return { kind: "queue", ...pending, more: false } as const;
            },
            stop: () => memoryCascade.stop(),
          } satisfies MemoryBackgroundWork,
        ]
      : []),
  ];
  const memoryBackground =
    memoryCaptureOptions && memoryWork.length > 0
      ? new ProductionMemoryBackground({
          work: memoryWork,
          settings: () =>
            memoryCaptureOptions.background?.settings() ?? DEFAULT_MEMORY_BACKGROUND_SETTINGS,
          clock,
          paused: memoryPaused,
          context: (latest) => memoryBackgroundContext(latest),
          onFailure: (name, error) => memoryCaptureOptions.onBackgroundFailure?.(name, error),
          onHold: (name, held) => memoryCaptureOptions.onBackgroundHold?.(name, held),
          ...(options.modelOutage ? { model: options.modelOutage } : {}),
          describeFailure: (error) => ({
            code: memoryModelErrorCode(error),
            charged: !(error instanceof MemoryModelNotChargedError),
          }),
        })
      : undefined;
  const memoryBackgroundStatus =
    memoryBackground && memoryCaptureOptions?.background
      ? new MemoryBackgroundMonitor({
          background: memoryBackground,
          scope: { ownerId, agentId },
          store: memoryBatchStore,
          settings: memoryCaptureOptions.background.settings,
          clock,
          paused: memoryPaused,
          bootedAt: clock.now(),
          observe: (health) => memoryCaptureOptions.background?.observe?.(health),
          ...(memoryCaptureOptions.background.announce
            ? { announce: memoryCaptureOptions.background.announce }
            : {}),
          onFailure: (error) => memoryCaptureOptions.background?.onStatusFailure?.(error),
        })
      : undefined;
  const generateTitle = options.generateTitle;
  const generateFileLabels = options.generateFileLabels;
  const roundTitleBackground = generateTitle
    ? new ProductionMemoryBackground<"round-titles" | "file-labels">({
        work: [
          new ProductionRoundTitles({
            threads: repository.threadRepository(),
            rounds: repository.subthreads(),
            payloads,
            protector,
            clock,
            assertActive: () => authority.assertActive(),
            externalTag: () => options.egress.externalTag(),
            generate: (request, prompt, call) =>
              generateTitle(
                {
                  ...request,
                  runId: `round-title:${call.roundRunId}` as MemoryWorkRequest["runId"],
                },
                prompt,
                backgroundModelAdmission(
                  {
                    ownerId,
                    agentId,
                    budget: memoryBudget,
                    assertActive: () => authority.assertActive(),
                    now: () => clock.now(),
                  },
                  { kind: "round-titles", threadId: call.threadId, claimedBy: claimant() },
                  `round-titles:${call.threadId}`,
                  "ROUND_TITLE_MODEL_CALLS_EXHAUSTED",
                ),
              ),
          }),
          ...(generateFileLabels
            ? [
                new ProductionFileLabels({
                  labels: repository.fileLabels(),
                  payloads,
                  protector,
                  clock,
                  assertActive: () => authority.assertActive(),
                  externalTag: () => options.egress.externalTag(),
                  generate: (request, prompt, call) =>
                    generateFileLabels(
                      {
                        ...request,
                        threadId: call.threadId as MemoryWorkRequest["threadId"],
                        runId: `file-labels:${call.runId}` as MemoryWorkRequest["runId"],
                      },
                      prompt,
                      backgroundModelAdmission(
                        {
                          ownerId,
                          agentId,
                          budget: memoryBudget,
                          assertActive: () => authority.assertActive(),
                          now: () => clock.now(),
                        },
                        { kind: "round-titles", threadId: call.threadId, claimedBy: claimant() },
                        `round-titles:${call.threadId}`,
                        "FILE_LABEL_MODEL_CALLS_EXHAUSTED",
                      ),
                      call.files,
                    ),
                }),
              ]
            : []),
        ],
        settings: () => DEFAULT_MEMORY_BACKGROUND_SETTINGS,
        clock,
        paused: async () => false,
        context: (latest) => memoryBackgroundContext(latest),
        onFailure: (_name, error) => options.onTitleFailure?.(error),
        ...(options.modelOutage ? { model: options.modelOutage } : {}),
        describeFailure: (error) => ({ code: memoryModelErrorCode(error), charged: true }),
      })
    : undefined;
  const { generateStepResults } = options;
  const writeStepResults = generateStepResults
    ? async (prompt: string, call: StepResultCall): Promise<string> => {
        const context = await memoryBackgroundContext(undefined);
        if (!context) throw new Error("STEP_RESULTS_MODEL_UNAVAILABLE");
        return generateStepResults(
          {
            ...context,
            threadId: call.threadId as MemoryWorkRequest["threadId"],
            runId: `step-results:${call.runId}` as MemoryWorkRequest["runId"],
          },
          prompt,
          backgroundModelAdmission(
            {
              ownerId,
              agentId,
              budget: memoryBudget,
              assertActive: () => authority.assertActive(),
              now: () => clock.now(),
            },
            { kind: "round-titles", threadId: call.threadId, claimedBy: claimant() },
            `round-titles:${call.threadId}`,
            "STEP_RESULT_MODEL_CALLS_EXHAUSTED",
          ),
          call,
        );
      }
    : undefined;
  async function memoryBackgroundContext(
    latest: MemoryWorkRequest | undefined,
  ): Promise<MemoryWorkRequest | undefined> {
    if (latest) return latest;
    const modelRef = await memoryCaptureOptions?.background?.fallbackModelRef();
    if (!modelRef) return undefined;
    const runId = `memory-background:${lease.leaseId}`;
    return {
      ownerId,
      agentId,
      runId: runId as MemoryWorkRequest["runId"],
      threadId: null,
      modelRef,
      dataClassification: "private",
      correlationId: runId as MemoryWorkRequest["correlationId"],
    };
  }
  const titledRuntime = createProductionTitledRuntime({
    runtime: timings.runtime(runtime, "pi"),
    ...(titles ? { titles } : {}),
    uploads: new ProductionUploadedFiles({
      threads: repository.threadRepository(),
      payloads,
      protector,
      store: repository.threadArtifacts(),
      ids,
      now: () => clock.now(),
    }),
    ...(memoryBackground ? { memoryBackground } : {}),
    beforeCompleted: (request) => recallCitations.recordUsed(request),
  });
  const runLifecycle = repository.runLifecycle(ownerId, agentId, fence);
  const background = options.backgroundCommands
    ? new ProductionBackgroundRuns({
        ownerId,
        agentId,
        commands: options.backgroundCommands,
        ...(options.resumeBackgroundCommands ? { resume: options.resumeBackgroundCommands } : {}),
        dispatch,
        runs: runLifecycle,
        storeNotice: (input) =>
          putPayloadOnce(payloads, input.ref, () =>
            protector.protect({
              ownerId,
              agentId,
              ref: input.ref,
              contentType: "text/plain",
              dataClassification: input.dataClassification,
              plaintext: new TextEncoder().encode(input.text),
              createdAt: clock.now(),
            }),
          ),
        authority: () => authority.authorityLease(),
        assertActive: () => authority.assertActive(),
        clock,
        ...(options.onBackgroundFailure ? { onFailure: options.onBackgroundFailure } : {}),
      })
    : undefined;
  const coordinator = new RunCoordinator({
    clock,
    runs: timings.methods(runLifecycle, {
      readRun: "run.read",
      transitionRun: "run.transition",
      completeRun: "run.complete",
    }),
    checkpoints,
    context,
    words: {
      stopped: (runId) => reportedWords(runId, endingWords.stopped(runId)),
      failed: failedAnswer,
    },
    answerText: async (contentRef) => {
      const payload = await payloads.get(contentRef);
      if (!payload) throw new Error("RUN_ANSWER_MISSING");
      return new TextDecoder("utf-8", { fatal: true }).decode(
        await protector.unprotect({ ownerId, agentId, payload }),
      );
    },
    runtime: timings.runtime(titledRuntime, "runtime"),
    trace,
    ...(options.nextRound ? { nextRound: options.nextRound } : {}),
    ...(background ? { background } : {}),
  });
  const input = new RunExecutionInputService({
    ...(options.projects
      ? {
          runsUntilDone: async (source) =>
            (await options.projects?.lineOf(source.threadId)) !== undefined,
        }
      : {}),
    roundMs: configuration.deadlines.runMs,
    source: repository.runExecutionSource(ownerId, agentId),
    artifacts,
    payloads,
    protector,
    clock,
    ids,
    dispatch,
    policy: options.policy,
    ...(options.searchText ? { searchText: options.searchText } : {}),
    folds: repository.threadRepository(),
  });
  const describeSettledRun = (result: {
    readonly checkpoint: {
      readonly terminalStatus: string | null;
      readonly diagnosticCode: string | null;
    };
  }): RunTimingDiagnostic => ({
    ...(result.checkpoint.terminalStatus
      ? { terminalStatus: result.checkpoint.terminalStatus }
      : {}),
    ...(result.checkpoint.diagnosticCode
      ? { diagnosticCode: result.checkpoint.diagnosticCode }
      : {}),
  });
  const reportTiming = (diagnostic: RunTimingDiagnostic) => options.onRunTiming?.(diagnostic);
  const settledRun = async <
    T extends {
      readonly run: {
        readonly run: { readonly id: RuntimeRequest["runId"]; readonly status: string };
      };
    },
  >(
    runId: string,
    work: Promise<T>,
  ): Promise<T> => {
    const result = await work;
    const status = result.run.run.status;
    if (status === "completed" || status === "failed" || status === "cancelled") {
      options.onRunSettled?.(runId, status);
    }
    if (status === "failed") options.onRunFailed?.(result.run.run.id);
    return result;
  };
  const thenSettleProjects = async <T>(work: Promise<T>): Promise<T> => {
    try {
      return await work;
    } finally {
      options.projects?.runEnded();
    }
  };
  const settleExpired = createProductionRunExpiry({
    repository,
    protector,
    clock,
    ids,
    scope: [ownerId, agentId, fence, lease, options.instanceId],
    executionLeaseDurationMs: 30_000,
    failedAnswer,
  });
  const reconcile = createProductionRunReconciler({
    ownerId,
    agentId,
    runs: repository.runLifecycle(ownerId, agentId, fence),
    recovery: repository.runReconciliation(ownerId, agentId, fence, lease, options.instanceId),
    settleExpired: async (candidate) => {
      const settled = await settleExpired(candidate);
      if (settled) options.onRunFailed?.(candidate.runId);
      return settled;
    },
    clock,
    ...(options.onRunAbandoned ? { onAbandoned: options.onRunAbandoned } : {}),
  });
  const dispatcher = new ProductionRunDispatcher({
    authority,
    dispatch,
    coordinator: {
      execute: (input) =>
        timings.attempt(
          input.runId,
          "execute",
          () => thenSettleProjects(settledRun(input.runId, coordinator.execute(input))),
          reportTiming,
          describeSettledRun,
        ),
      recoverCompleted: (input) =>
        timings.attempt(
          input.runId,
          "recover_completed",
          () => thenSettleProjects(coordinator.recoverCompleted(input)),
          reportTiming,
        ),
      interruptExecution: (input) => coordinator.interruptExecution(input),
    },
    input: (candidate) => input.create(candidate),
    reconcile: (input) => thenSettleProjects(reconcile(input)),
    clock,
    executionLeaseDurationMs: 30_000,
    room,
    recoveryPageSize: configuration.concurrency.totalRuns,
    onCapacityFreed: () => {
      loopRef?.wakeup();
    },
    instanceId: options.instanceId,
    ...(background ? { background } : {}),
    ...(options.isolateFailure ? { isolateFailure: options.isolateFailure } : {}),
  });
  const loop = new ProductionRunDispatchLoop({
    dispatcher: {
      pump: () => dispatcher.fill(),
      drain: (timeoutMs) => dispatcher.drain(timeoutMs),
      recover: (limit) => dispatcher.recover(limit),
    },
    fallbackScanIntervalMs: 1000,
    onFailure: options.onFailure,
  });
  loopRef = loop;
  return Object.freeze({
    input,
    admission,
    projection,
    runtime,
    coordinator,
    dispatcher,
    room,
    loop,
    titles,
    roundTitleBackground,
    writeStepResults,
    memoryBackground,
    memoryBackgroundStatus,
    background,
    cacheKeepalive,
    markToolPlace,
    askAhead: ({ text, words, ...sentence }: CallSentenceAhead & Pick<SentenceAhead, "words">) => {
      const asked = chatRuntime.askAhead({ ...sentence, words });
      if (!asked) return pickAhead?.drop();
      pickAhead?.begin({
        threadId: sentence.threadId,
        runId: sentence.runId,
        said: text,
        threadInContextSince: historyKeptSince(asked.after),
      });
    },
    dropAhead: () => {
      chatRuntime.dropAhead();
      pickAhead?.drop();
    },
  });
}
