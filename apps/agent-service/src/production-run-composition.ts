import type { OwnerTimeZoneReader, ProjectPaceConfiguration } from "@himawari-agent/application";
import {
  type ClockPort,
  type ContextConversationRecallPort,
  type ContextProjectionService,
  type ExecutionLiveFeed,
  type IdGeneratorPort,
  type MemoryPort,
  type MessageEffortPort,
  type ModelEgress,
  type ModelInvocationAdmissionDescriptor,
  type ModelInvocationAdmissionResolver,
  ModelInvocationAdmissionService,
  type NamedSkillPort,
  type OpeningLine,
  type PayloadProtectorPort,
  type ProductConfiguration,
  type RecallPickAheadOptions,
  type RecallPickPort,
  type RunCoordinator,
  type RunEndingReviewPort,
  type RunExecutionPolicy,
  type RunExecutionSource,
  type RunInCallPort,
  type RuntimeRequest,
  type RuntimeToolPort,
  SessionTraceRecorder,
  type ToolRefusalConfiguration,
  type TraceStorePort,
  toolPlaceRecorder,
} from "@himawari-agent/application";
import type { SqliteProductStateRepository } from "@himawari-agent/persistence-sqlite";
import type { TrustedModelAdmissionGate } from "@himawari-agent/platform-node";
import {
  type AnswersInTime,
  type AsksAhead,
  historyKeptSince,
  type PiAgentRuntimeAdapter,
  type PiAgentRuntimeAdapterDependencies,
  type PiModelBindingPort,
  type SentenceAhead,
} from "@himawari-agent/runtime-pi";
import type { ContextExternalContent } from "./context-external-content.js";
import type { MainModel } from "./main-model.js";
import type { MemoryModelCall } from "./memory-model-call.js";
import type { ModelJob } from "./model-jobs.js";
import type { ModelRouteMonitor } from "./model-route-monitor.js";
import type { ProductionAuthorityLifecycle } from "./production-authority-lifecycle.js";
import type { ProductionBackgroundCommands } from "./production-background-commands.js";
import {
  BackgroundRoom,
  type BackgroundRoomNotice,
  type RunAtWork,
} from "./production-background-room.js";
import type { ProductionBackgroundRunsOptions } from "./production-background-runs.js";
import type {
  IdleCompactionObservation,
  ProductionCacheKeepalive,
} from "./production-cache-keepalive.js";
import type { ProductionComputerTools } from "./production-computer-tools.js";
import type { FailureSource } from "./production-failure-isolation.js";
import type {
  MemoryBackgroundSettings,
  MemoryWorkRequest,
} from "./production-memory-background.js";
import type {
  MemoryBackgroundAnnouncement,
  MemoryBackgroundHealth,
} from "./production-memory-background-status.js";
import type { ProductionMemoryCascadeOptions } from "./production-memory-cascade.js";
import type { ProductionMemoryDreamOptions } from "./production-memory-dream.js";
import type { ProductionMemoryEpisodesOptions } from "./production-memory-episodes.js";
import type { ModelUsageRecording } from "./production-model-composition.js";
import type { OpeningWordsVerdicts } from "./production-opening-words.js";
import type { ProductionProjects } from "./production-projects.js";
import {
  type AnsweredWithRecall,
  ProductionRecallCitations,
} from "./production-recall-citations.js";
import {
  ProductionRunDispatchLoop,
  type ProductionRunDispatchLoopFailure,
} from "./production-run-dispatch-loop.js";
import type { RunObservationRecording } from "./production-run-observations.js";
import {
  currentRunId,
  ProductionRunTimings,
  type RunTimingDiagnostic,
} from "./production-run-timing.js";
import type { StepResultCall } from "./production-step-results.js";
import type { ProductionToolRecovery } from "./production-tool-recovery.js";
import type { CallSentenceAhead } from "./production-voice-brain.js";
import type { ModelOutageBreaker } from "./retry-backoff.js";
import { createCacheKeepalive } from "./run-cache-keepalive.js";
import { createChatRuntime } from "./run-chat-runtime.js";
import type { RunContext } from "./run-context.js";
import { createContextFormation } from "./run-context-formation.js";
import { createRunDispatcher } from "./run-dispatcher.js";
import { createRunEndings } from "./run-endings.js";
import { createRunExecution } from "./run-execution.js";
import { createMemoryBackground } from "./run-memory-background.js";
import { createRunObservers } from "./run-observers.js";
import { createRunProjection } from "./run-projection.js";
import { createTitles } from "./run-titles.js";
import { createWorkRuntime } from "./run-work-runtime.js";

export const PROJECT_PI_STOP_GRACE_MS = 15_000;
export const MINUTE_MS = 60_000;
export const PROJECT_PACE: ProjectPaceConfiguration = { quietMinutes: 15, commandMinutes: 60 };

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
  readonly generateAppToolWords?: (
    request: MemoryWorkRequest,
    prompt: string,
    admission: TrustedModelAdmissionGate,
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
  const running: RunContext = {
    options,
    configuration,
    repository,
    authority,
    clock,
    ids,
    protector,
    ownerId,
    agentId,
    fence,
    lease,
    timings,
    payloads,
  };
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
  const { recallOnItsWay, history, externalContent, context, pickAhead } = createContextFormation(
    running,
    { artifacts, recallCitations, trace },
  );
  const {
    contentProjection,
    resolvedProjection,
    projection,
  }: {
    contentProjection: ContextProjectionService;
    resolvedProjection: ContextProjectionService;
    projection: ContextProjectionService;
  } = createRunProjection(running, {
    recallOnItsWay,
    history,
    checkpoints,
    artifacts,
    recallCitations,
    externalContent,
  });
  const { continuations, promptBundles, accounts, reportedWords, endingWords, failedAnswer } =
    createRunEndings(running, { contentProjection, artifacts, checkpoints, dispatch, trace });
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
  const chat = (): PiAgentRuntimeAdapter => chatRuntime;
  const cacheKeepaliveFailure = (error: unknown) => options.onCacheKeepaliveFailure?.(error);
  const cacheKeepalive: ProductionCacheKeepalive = createCacheKeepalive(running, {
    leaseOutsideARun,
    chat,
    resolvedProjection,
    cacheKeepaliveFailure,
  });
  const { observedEvents, liveProgress } = createRunObservers(running, { recallCitations });
  let loopRef: ProductionRunDispatchLoop | undefined;
  const { computerRoom } = options;
  const wakeLoop = () => loopRef?.wakeup();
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
    onChanged: wakeLoop,
    ...(options.onBackgroundRoomNotice ? { onNotice: options.onBackgroundRoomNotice } : {}),
    ...(options.onBackgroundRoomFailure ? { onFailure: options.onBackgroundRoomFailure } : {}),
  });
  const chatRuntime: PiAgentRuntimeAdapter = createChatRuntime(running, {
    observedEvents,
    continuations,
    projection,
    promptBundles,
    accounts,
    leaseOutsideARun,
    madeWay,
    admission,
    liveProgress,
    cacheKeepalive,
    cacheKeepaliveFailure,
    room,
  });
  const runtime = createWorkRuntime(running, {
    chatRuntime,
    observedEvents,
    liveProgress,
    projection,
    continuations,
  });
  const memoryCaptureOptions = options.memoryCapture;
  const memoryBudget = repository.modelBudgetPort(ownerId, agentId, fence, lease);
  const claimant = () => authority.authorityLease().leaseId;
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
  const { memoryBackground, memoryBackgroundStatus } = createMemoryBackground(running, {
    memoryBudget,
    claimant,
    memoryBackgroundContext,
  });
  const titleWork = createTitles(running, {
    memoryBudget,
    claimant,
    memoryBackgroundContext,
    admission,
  });
  const { coordinator, input, background } = createRunExecution(running, {
    runtime,
    titles: titleWork.titles,
    memoryBackground,
    recallCitations,
    dispatch,
    checkpoints,
    context,
    reportedWords,
    endingWords,
    failedAnswer,
    trace,
    artifacts,
  });
  const dispatcher = createRunDispatcher(running, {
    failedAnswer,
    dispatch,
    coordinator,
    input,
    room,
    wakeLoop,
    background,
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
    ...titleWork,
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
