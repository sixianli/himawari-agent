import { createHash } from "node:crypto";
import {
  type Api,
  type AssistantMessage,
  type AssistantMessageEventStream,
  type Context,
  getSupportedThinkingLevels,
  type Model,
  type SimpleStreamOptions,
  type SystemMessage,
  type Tool,
} from "@earendil-works/pi-ai";
import {
  type AgentSession,
  type AgentSessionEvent,
  type CreateAgentSessionOptions,
  type CreateAgentSessionResult,
  convertToLlm,
  createAgentSession,
  createToolSearchExtension,
  DefaultResourceLoader,
  type ExtensionAPI,
  type ModelRuntime,
  type SessionManager,
  type SettingsManager,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import type { RuntimePromptBundle, RuntimeStepEnd } from "@himawari-agent/application/runtime-port";
import {
  type DataClassification,
  failureCause,
  joinedWords,
  localizeUtcInstants,
  type ModelDescriptor,
  type ModelToolLoading,
  PASSED_OVER,
  RESULTS_NOT_TOLD,
  RunAccount,
  type RuntimeApprovalWait,
  type RuntimeEvent,
  type RuntimeHistoryReference,
  type RuntimeModelRefusal,
  type RuntimeProjection,
  type RuntimeRequest,
  type RuntimeSteerNote,
  type RuntimeToolDescriptor,
  type RuntimeToolInvocation,
  type RuntimeToolPort,
  saidInMessage,
} from "@himawari-agent/application/runtime-port";
import {
  CHAT_TOOL_LOOP_REJECTED,
  CHAT_TOOL_PATH_REJECTED,
  TOOL_SEARCH_LOADED_ON_CALL,
} from "@himawari-agent/prompt-catalog";
import { redactMachineSecrets } from "@himawari-agent/sensitive-capture";
import {
  failedPiStream,
  governedModelRuntime,
  MIN_CONTEXT_ANSWER_TOKENS,
  unansweredMessage,
} from "./admitted-model-stream.js";
import type { AskedAhead } from "./ask-ahead.js";
import { noteSaidInCall, saidInCall, withCallRules } from "./call-rules.js";
import {
  approximateTokens,
  compactionTriggerTokens,
  fullSummaryContext,
  keptMessageCount,
  summaryReply,
  toolResultClearingTriggerTokens,
  windowFullTokens,
} from "./compaction-prefix.js";
import { AnswerInHand } from "./cuttable-stream.js";
import { lastSummaryId } from "./history-kept-since.js";
import { type InterruptedDraft, thoughtLeftItsBlock, withDraft } from "./interrupted-draft.js";
import {
  imageBlock,
  picturesSeenBy,
  withoutLivePicture,
  withoutPassingPictures,
} from "./live-picture.js";
import { memorySnapshotAfterCompaction } from "./memory-snapshot-block.js";
import { ModelAsk } from "./model-ask.js";
import type {
  ModelResponse,
  PiModelBinding,
  PiModelFallback,
  PiStreamFunction,
} from "./model-binding.js";
import {
  loggableModelFailure,
  PI_CONTEXT_WINDOW_EXHAUSTED,
  PI_REQUEST_HEAD_DIVERGED,
  withProviderWords,
} from "./model-failures.js";
import {
  fallbackAtStart,
  fittedThinkingLevel,
  withLeastThinking,
  withThinkingInCall,
} from "./model-fallback.js";
import {
  leastThinkingLevel,
  levelHeldByRequestHead,
  oneLevelMoreThought,
} from "./model-presentation.js";
import { OpeningWords } from "./opening-words.js";
import {
  authorizedPaths,
  EMPTY_RESOURCES,
  historyRecovered,
  type KeptRequest,
  type ReadyRound,
  type RunLogPointers,
  runtimeFailure,
  type ShownAnswer,
  wordsAreOver,
  writesWords,
} from "./pi-round-state.js";
import type {
  AnswersInTime,
  AuthorizedPiResources,
  PiAgentRuntimeAdapterDependencies,
} from "./pi-runtime-dependencies.js";
import {
  capturePiToolBatch,
  PI_TOOL_BATCH_VERSION,
  piToolBatchSessionManager,
  type RestoredPiToolBatch,
  restorePiToolBatch,
  type SavedPiToolBatch,
} from "./pi-tool-batch-continuation.js";
import { PiToolProgressGuard, type PiToolProgressState } from "./pi-tool-progress-guard.js";
import { promptCatalogVersion } from "./prompt-catalog-version.js";
import { servedModelFromHeaders } from "./provider-response-observation.js";
import type { FittedHistory } from "./rebuilt-history.js";
import { fitRebuiltHistory } from "./rebuilt-history.js";
import {
  compactionSettings,
  piSessionId,
  prehydrateSession,
  summaryOptions,
} from "./rebuilt-session.js";
import { FIRST_LOOK, RepeatingOutput, SECOND_LOOK } from "./repeating-output.js";
import {
  environmentSending,
  frozenHead,
  frozenToolText,
  himawariRequestContext,
  himawariRequestHead,
  himawariSummaryContext,
  type PiToolDefinitionText,
  productSystemPrompt,
  providerTool,
  turnPrompt,
} from "./request-head.js";
import {
  backgroundCommandMessage,
  beforeLastGoOn,
  callsTool,
  callWrittenInThoughtMessage,
  type EndedByTool,
  endsQuietly,
  followUpMessage,
  goOnMessage,
  OWNER_FOLLOW_UP_MESSAGE_TYPE,
  onlyEndsQuietly,
  quietAnswer,
  REPLIES_AFTER_TOOLS_REFUSED,
  type RecalledBlocks,
  type RunRound,
  roundMessage,
  type SteeredMessage,
  steeredMessageKey,
  steerIntoRound,
  THINKS_AS_LONG_AS_ASKED,
  thinkingStoppedMessage,
  toolLoopStoppedMessage,
  toolPathClosedMessage,
  wentRoundInCirclesMessage,
} from "./round-messages.js";
import { runtimeEnvironmentAfterCompaction } from "./runtime-environment-block.js";
import {
  CALL_LIMITS,
  type CallLimits,
  THINKING_LIMITS,
  type ThinkingLimits,
  ThinkingPace,
} from "./thinking-pace.js";
import { carriesToolActivity, removeToolActivity } from "./tool-activity.js";
import { contentBoundaries } from "./tool-call-progress.js";
import type { ToolChangeSupport } from "./tool-change-support.js";
import {
  isToolChange,
  toolLoadsIn,
  toolsDeclaredSinceCompaction,
  withoutRequestHead,
} from "./tool-loadout.js";
import { toolProgressOutput } from "./tool-outcome.js";
import { TOOL_SEARCH_TOOL_NAME, toolPurpose } from "./tool-residency.js";
import {
  applyContextClearing,
  contextClearing,
  DEFAULT_KEEP_TOOL_USES,
  recordContextClearing,
  sentContextTokens,
} from "./tool-result-clearing.js";
import { capToolResults } from "./tool-result-segments.js";
import {
  offersWaitingTool,
  showsWebPages,
  TOOL_NOT_LOADED_DETAILS,
  withRetiredTools,
} from "./tools-offered.js";
import { recallArrivedMessage, recallToAttach } from "./turn-material.js";
import { textSummary, turnStartSummaryContext } from "./turn-start-compaction.js";
import type { UsualFirstReaction } from "./usual-first-reaction.js";

export interface ToolReconciliation {
  readonly resultCapTokens: number;
  completedResult(toolCallId: string): RestoredPiToolBatch["completedResults"][number] | undefined;
  begin(toolCallId: string, parallel: boolean): void;
  settle(toolCallId: string): void;
  assertKnown(toolCallId: string): void;
  mustTellFirst(): boolean;
  ownerAnswered(): boolean;
  answersWith(toolCallId: string): boolean;
  close(ending: EndedByTool): void;
  checkpoint(invocation: RuntimeToolInvocation): Promise<string | undefined>;
  suspend(invocation: RuntimeToolInvocation, approval: RuntimeApprovalWait): Promise<void>;
  pauseForHandover(invocation: RuntimeToolInvocation): Promise<boolean>;
  unknown(
    invocation: RuntimeToolInvocation,
    result: Awaited<ReturnType<RuntimeToolPort["execute"]>>,
  ): void;
  deferred?: boolean;
  webTools?: ReadonlySet<string>;
  searchTools?(
    toolCallId: string,
    input: { readonly query: string; readonly limit?: number },
    signal: AbortSignal | undefined,
  ): Promise<readonly string[]>;
  purposeOf?(name: string): string;
}

export interface PiRoundHost {
  readonly dependencies: PiAgentRuntimeAdapterDependencies;
  readonly activeSessions: Map<RuntimeRequest["runId"], AgentSession>;
  readonly cancelledRuns: Set<RuntimeRequest["runId"]>;
  readonly handoverRequested: boolean;
  readonly rounds: Map<RuntimeRequest["runId"], RunRound>;
  readonly runsCancelledForGood: Set<RuntimeRequest["runId"]>;
  readonly toolChangeSupport: ToolChangeSupport;
  readonly shownAnswers: Map<RuntimeRequest["runId"], ShownAnswer>;
  readonly historyWrites: Map<
    RuntimeRequest["runId"],
    Promise<RuntimeHistoryReference | undefined>
  >;
  readonly askedAhead: AskedAhead<PiModelBinding, ModelResponse>;
  readonly usualFirstReaction: UsualFirstReaction;
  ready: ReadyRound | undefined;
  readonly rememberKeptRequest: (
    request: RuntimeRequest,
    kept: KeptRequest,
    redactionRuleset: number | undefined,
  ) => Promise<void>;
  readonly continuationHistory: (
    batch: SavedPiToolBatch,
  ) => Promise<readonly unknown[] | undefined>;
  readonly visibleOf: (request: RuntimeRequest) => DataClassification;
  readonly assertModelVisible: (classification: DataClassification) => void;
  readonly continueForSteeredNotices: (
    session: AgentSession,
    canContinue: () => boolean,
    settle: () => Promise<void>,
  ) => Promise<void>;
  readonly toolDefinition: (descriptor: RuntimeToolDescriptor) => PiToolDefinitionText;
  readonly residentToolNames: (
    request: RuntimeRequest,
    model: Model<Api>,
    descriptors: readonly RuntimeToolDescriptor[],
    definitions: readonly PiToolDefinitionText[],
  ) => Promise<Set<string> | undefined>;
  readonly createTool: (
    request: RuntimeRequest,
    descriptor: RuntimeToolDescriptor,
    definition: PiToolDefinitionText,
    reconciliation: ToolReconciliation,
  ) => ToolDefinition;
  readonly reportToolCallProgress: (
    request: RuntimeRequest,
    event: Extract<AgentSessionEvent, { type: "message_update" | "message_end" }>,
    shown: string,
    remember: (shown: string) => void,
  ) => void;
  readonly mapEvent: (
    request: RuntimeRequest,
    event: AgentSessionEvent,
    descriptors: ReadonlyMap<string, RuntimeToolDescriptor>,
    nextTurnIndex: () => number,
    currentTurnIndex: () => number,
    nextMessageSequence: () => number,
    takeServedModel: () => string | undefined,
    answered: ModelResponse | undefined,
    now: string,
    runLog: RunLogPointers,
    historyWrite: Promise<RuntimeHistoryReference | undefined> | undefined,
    notLoaded: boolean,
  ) => Promise<{
    readonly events: readonly RuntimeEvent[];
    readonly settled: boolean;
    readonly failed: boolean;
    readonly aborted: boolean;
  }>;
  readonly measure: <T>(runId: string, name: string, work: () => Promise<T>) => Promise<T>;
  readonly now: () => string;
}

interface RoundChoice {
  readonly resolved: RuntimeProjection;
  readonly binding: PiModelBinding;
  readonly authorizedDefinitions: PiToolDefinitionText[];
  readonly residentNames: Set<string> | undefined;
  readonly authorized: readonly RuntimeToolDescriptor[];
  readonly resources: AuthorizedPiResources;
  readonly fallback: PiModelFallback | undefined;
  readonly startOn:
    | { readonly modelRef: string; readonly refused: RuntimeModelRefusal }
    | undefined;
  readonly chosenModelRef: string;
  readonly chosenModelName: string;
}

interface RoundRequestHead {
  readonly head: SystemMessage;
  readonly descriptors: readonly RuntimeToolDescriptor[];
  readonly frozenDefinitions: PiToolDefinitionText[];
  readonly searchOffered: boolean;
  readonly systemPrompt: string;
  readonly bundle: RuntimePromptBundle | undefined;
  readonly projection: RuntimeProjection;
  readonly fitted: FittedHistory;
  readonly timeZone: string;
  readonly turn: string;
}

interface RoundResuming {
  readonly continuation:
    | {
        identity: string;
        pinnedIdentity?: string;
        versionIndependentIdentity?: string;
        batch: SavedPiToolBatch;
        turnIndex: number;
        messageSequence: number;
        toolProgress?: PiToolProgressState;
        followUps?: readonly SteeredMessage[];
        backgroundTaskRefs?: readonly string[];
      }
    | undefined;
  readonly newMessage: string | undefined;
  readonly identity: string;
  readonly pinnedIdentity: string | undefined;
  readonly versionIndependentIdentity: string | undefined;
}

interface RoundHistoryPlan {
  readonly settingsManager: SettingsManager;
  readonly clearing:
    | {
        keepToolNames: Set<string>;
        cacheKeptWarmUntil?: number;
        triggerTokens: number;
        compactionTokens: number;
        keepToolUses: number;
        model: { provider: string; id: string };
      }
    | undefined;
  readonly resultCapTokens: number;
  readonly stopToCompactTokens: number | undefined;
  readonly activityTools: Set<string>;
  readonly replayedResults: Set<string>;
  readonly descriptorsByName: Map<string, RuntimeToolDescriptor>;
}

interface FollowedEvent {
  readonly event: AgentSessionEvent;
  readonly occurredAt: string;
  readonly historyWrite: ReturnType<PiRound["captureHistory"]> | undefined;
  readonly notLoaded: boolean;
}

interface RoundCalls {
  readonly governedRuntime: ModelRuntime;
}

interface RoundTiming {
  readonly ownSummaryRequests: WeakSet<object>;
  readonly inTime: AnswersInTime | undefined;
  readonly callLimits: CallLimits;
  readonly limits: ThinkingLimits;
}

interface RoundOffer {
  readonly deferredNames: Set<string>;
  readonly purposes: Map<string, string>;
  readonly headNames: Set<string>;
  readonly deferredTools: { name: string; weight: number }[];
}

interface RoundProgress {
  readonly round: RunRound | undefined;
}

interface RoundHistory {
  readonly sessionFactory: (
    options: CreateAgentSessionOptions,
  ) => Promise<CreateAgentSessionResult>;
  readonly sessionManager: SessionManager;
  readonly resumed:
    | { readonly sessionManager: SessionManager; readonly batch: RestoredPiToolBatch }
    | undefined;
  readonly historyBase: RuntimeHistoryReference | undefined;
}

interface RoundExtensions {
  readonly resourceLoader: DefaultResourceLoader;
}

interface RoundOpened {
  readonly session: AgentSession;
}

interface RoundNotes {
  readonly stepEnds: RuntimeStepEnd | undefined;
  readonly unsubscribeSteer: (() => void) | undefined;
  readonly unsubscribeStepEnds: (() => void) | undefined;
}

interface RoundFollowing {
  readonly unsubscribe: () => void;
}

export class PiRound {
  request: RuntimeRequest;
  private shown: ShownAnswer;
  private turnIndex: number = 0;
  private messageSequence: number = 0;
  streamOrdinal: number;
  private suspended:
    | Extract<RuntimeEvent, { type: "runtime.suspended" | "runtime.handover_paused" }>
    | undefined;
  private unknownTool: Extract<RuntimeEvent, { type: "runtime.result_unknown" }> | undefined;
  private failed: boolean = false;
  private aborted: boolean = false;
  private eventChain: Promise<void>;
  private goingOn: { unshownReply?: AssistantMessage } | undefined;
  private finalAssistant: AssistantMessage | undefined;
  private endedByTool: EndedByTool | undefined;
  private stepsAtNote: number | null = null;
  private opening: OpeningWords;
  private lastRequest:
    | {
        readonly context: Context;
        readonly options: SimpleStreamOptions | undefined;
        readonly messageCount: number;
      }
    | undefined;
  private piToolSearch: ToolDefinition | undefined;
  private offeredNames!: ReadonlySet<string>;
  private toolProgress!: PiToolProgressGuard;
  private servedModel: string | undefined;
  private spokenInCall!: boolean;
  private parallelToolsInFlight: Set<string>;
  private abortWhenToolsSettle: boolean = false;
  private heardNotes!: Set<string>;
  private callWrittenInThought: (() => void) | undefined;
  private wentRoundInCircles: ((message: AssistantMessage) => void) | undefined;
  private askedAfterCircles: boolean = false;
  private gaveUpInCircles: boolean = false;
  private pace: ThinkingPace | undefined;
  private roundStartedAt: number;
  servingModelRef!: string;
  private compacting: boolean = false;
  recallOnItsWay: RuntimeProjection["recallOnItsWay"];
  private answerInHand: AnswerInHand | null = null;
  private askedWithoutThinking: boolean = false;
  private answerNow: boolean = false;
  private restored: ReturnType<typeof restorePiToolBatch> | undefined;
  private unsubscribeBackground!: (() => void) | undefined;
  private loopSummaryAttempted: boolean = false;
  private openingOptions: SimpleStreamOptions | undefined;
  workDone: boolean = false;
  startedAfresh: boolean;
  lastModelResponse: ModelResponse | undefined;
  toldNext: readonly string[] = [];
  toldThePrompt: boolean = false;
  keptRequest: KeptRequest | undefined;
  askedOtherRoute: boolean = false;
  private runLog: RunLogPointers;
  private ownerAnswered: boolean = false;
  private undelivered: readonly SteeredMessage[] = [];
  private answerSaid: boolean = false;
  private repeating: RepeatingOutput;
  private shownToolProgress: string = "";
  private settled: boolean = false;
  substitute: PiModelBinding | undefined;
  private savedMessages: readonly unknown[] = [];
  private loopStoppedAppended: boolean = false;
  readonly host: PiRoundHost;
  private readonly deliver: (event: RuntimeEvent) => Promise<void>;
  private readonly readyBefore: ReadyRound | undefined;
  private steeredCount: number = 0;
  private caughtUpOnCarriedNotes: boolean = false;
  private toolCheckpoints!: Map<string, string>;
  choice!: RoundChoice;
  requestHead!: RoundRequestHead;
  private resuming!: RoundResuming;
  private historyPlan!: RoundHistoryPlan;
  private calls!: RoundCalls;
  timing!: RoundTiming;
  private offer!: RoundOffer;
  private progress!: RoundProgress;
  private history!: RoundHistory;
  private extensions!: RoundExtensions;
  private opened!: RoundOpened;
  private notes!: RoundNotes;
  private following!: RoundFollowing;

  constructor(
    host: PiRoundHost,
    request: RuntimeRequest,
    deliver: (event: RuntimeEvent) => Promise<void>,
    readyBefore: ReadyRound | undefined,
  ) {
    this.host = host;
    this.request = request;
    this.deliver = deliver;
    this.readyBefore = readyBefore;
    this.streamOrdinal = this.request.modelCallsBefore ?? 0;
    this.eventChain = Promise.resolve();
    this.startedAfresh = this.request.continuationRef === undefined;
    this.runLog = {
      assistantRef: undefined,
      toolEndedAt: new Map(),
      toolsStarted: new Set(),
    };
    this.roundStartedAt = performance.now();
    this.repeating = new RepeatingOutput();
    this.shown = { request: this.request, account: new RunAccount(), writing: undefined };
    this.host.shownAnswers.set(this.request.runId, this.shown);
    this.opening = new OpeningWords(this.host.dependencies.openingWords, this.request, this.shown);
    this.parallelToolsInFlight = new Set<string>();
  }

  async run(): Promise<void> {
    try {
      this.choice = await this.chooseModel();
      this.requestHead = await this.prepareRequestHead();
      this.offer = this.offerTools();
      this.resuming = await this.findContinuation();
      this.progress = this.followProgress();
      this.historyPlan = await this.planHistory();
      this.extensions = await this.loadExtensions();
      this.history = await this.openHistory();
      this.prepareSteering();
      this.timing = await this.preparePace();
      this.calls = this.prepareModelCalls();
      this.opened = await this.openSession();
      this.notes = await this.listenForNotes();
      this.following = this.followSession();
      await this.drive();
      await this.finish();
    } catch (error) {
      await this.fail(error);
    } finally {
      this.close();
    }
  }

  readonly enqueue = (operation: () => Promise<void> | void): Promise<void> => {
    this.eventChain = this.eventChain.then(operation);
    return this.eventChain;
  };

  readonly emit = (event: RuntimeEvent): Promise<void> =>
    this.deliver(
      event.type === "runtime.failed" && this.streamOrdinal > 0
        ? { ...event, modelCalls: this.streamOrdinal }
        : event,
    );

  private readonly identityOf = (
    offeredTools: { readonly descriptors?: readonly RuntimeToolDescriptor[] },
    model: Partial<ModelDescriptor> | undefined = this.choice.binding.descriptor,
  ) =>
    createHash("sha256")
      .update(
        JSON.stringify({
          model,
          ...offeredTools,
          resources: this.choice.resources,
          systemPrompt: this.requestHead.systemPrompt,
          frozenTools: this.requestHead.bundle?.tools ?? null,
          cwd: this.host.dependencies.cwd,
        }),
      )
      .digest("hex");

  private readonly calledBeforeLoading = (name: string) =>
    this.offer.deferredNames.has(name) && !this.offeredNames.has(name);

  private readonly appendLoopStopped = () => {
    if (!this.loopStoppedAppended)
      this.loopStoppedAppended = this.appendAfterTools(toolLoopStoppedMessage());
  };

  private readonly appendAfterTools = (message: SteeredMessage): boolean => {
    const active = this.host.activeSessions.get(this.request.runId);
    if (!active) return false;
    steerIntoRound(active, message);
    return true;
  };

  private readonly appendRoundNote = () => {
    if (
      this.progress.round?.note &&
      !this.suspended &&
      !this.unknownTool &&
      this.appendAfterTools(roundMessage(this.progress.round.note))
    )
      this.progress.round.note = undefined;
  };

  private readonly reviewEnding = async () => {
    const endings = this.host.dependencies.endings;
    await this.eventChain;
    const unshown = this.goingOn?.unshownReply;
    const last = this.goingOn ? unshown : this.finalAssistant;
    if (
      !endings ||
      !this.stillWorking() ||
      this.progress.round?.refuseTools !== undefined ||
      last === undefined ||
      (this.endedByTool === undefined || this.endedByTool.how === "closed"
        ? last.stopReason !== "stop" || callsTool(last)
        : last.stopReason !== "stop" && last.stopReason !== "toolUse")
    )
      return undefined;
    const verdict = await this.host.measure(this.request.runId, "pi.run_ending", () =>
      endings.review({
        request: this.request,
        reply: joinedWords(this.shown.account.reported),
        steps: this.shown.account.steps,
        tools: this.requestHead.descriptors.map(({ name }) => name),
        stepsAtNote: this.stepsAtNote,
        unshownReply: unshown ? saidInMessage(unshown.content) : null,
        ...(endsQuietly(this.endedByTool) ? { skipped: true as const } : {}),
        ...(this.shown.account.heldStepDropped ? { heldStepDropped: true as const } : {}),
      }),
    );
    if (!this.stillWorking()) return undefined;
    if (unshown) {
      if (verdict.goOn === null && verdict.showReply) {
        this.goingOn = undefined;
        this.show(unshown);
        this.shown.account.observe(unshown);
      }
      return undefined;
    }
    if (verdict.goOn === null) return undefined;
    this.stepsAtNote = this.shown.account.steps.length;
    this.goingOn = {};
    return goOnMessage(verdict.goOn);
  };

  private readonly persistedHistory = (messages: AgentSession["messages"]) =>
    withoutPassingPictures(withoutRequestHead(messages, this.requestHead.head));

  private readonly steer = (session: AgentSession, message: SteeredMessage): boolean => {
    const key = steeredMessageKey(message);
    if (this.heardNotes.has(key)) return true;
    if (!(session.isStreaming || session.agent.state.isStreaming) || this.suspended) return false;
    this.heardNotes.add(key);
    const told = withCallRules(message, [
      ...session.messages,
      ...this.undelivered.map((waiting) => ({ ...waiting, role: "custom" })),
    ]);
    this.spokenInCall ||= noteSaidInCall(message);
    this.undelivered = [...this.undelivered, told];
    this.steeredCount += 1;
    steerIntoRound(session, told);
    return true;
  };

  private readonly subscribeBackground = () =>
    this.host.dependencies.tools.subscribeBackground?.(this.request.runId, (notice) =>
      this.steer(this.opened.session, backgroundCommandMessage(notice)),
    );

  private readonly hearCarriedNotes = async (active: AgentSession | undefined): Promise<void> => {
    if (!active || this.caughtUpOnCarriedNotes) return;
    this.caughtUpOnCarriedNotes = true;
    const notes = (await this.host.dependencies.tools.carriedNotes?.(this.request.runId)) ?? [];
    if (notes.length === 0) return;
    for (const message of active.messages)
      if (message.role === "custom") this.heardNotes.add(steeredMessageKey(message));
    for (const note of notes) this.steer(active, followUpMessage(note));
  };

  readonly toolLoadingOf = (
    messages: readonly { readonly role: string }[],
  ): ModelToolLoading | undefined => {
    if (!this.requestHead.searchOffered) return undefined;
    const appended = this.host.toolChangeSupport.appendable(this.choice.binding.model);
    return {
      opening: [...this.offer.headNames],
      deferred: this.offer.deferredTools,
      appended,
      reloads: appended ? 0 : toolLoadsIn(messages),
    };
  };

  private readonly saveToolCheckpoint = async (invocation: RuntimeToolInvocation) => {
    const key = `${this.streamOrdinal}:${invocation.toolCallId}:${this.steeredCount}`;
    const saved = this.toolCheckpoints.get(key);
    if (saved) return saved;
    const active = this.host.activeSessions.get(this.request.runId);
    const continuations = this.host.dependencies.continuations;
    if (!active || !continuations) throw new Error("RUNTIME_CONTINUATION_STORAGE_UNAVAILABLE");
    const history = await this.host.measure(
      this.request.runId,
      "tool.checkpoint.drain",
      async () => {
        await this.eventChain;
        return this.host.historyWrites.get(this.request.runId);
      },
    );
    if (!history || !("segmentId" in history))
      throw new Error("RUNTIME_CONTINUATION_HISTORY_UNAVAILABLE");
    const backgroundTaskRefs =
      this.host.dependencies.tools.backgroundTaskRefs?.(this.request.runId) ?? [];
    const batch = capturePiToolBatch(
      active,
      invocation.toolCallId,
      this.streamOrdinal,
      history,
      this.persistedHistory(active.messages),
    );
    const ref = await this.host.measure(this.request.runId, "tool.checkpoint.save", () =>
      continuations.save(this.request, {
        identity: this.resuming.identity,
        ...(this.resuming.pinnedIdentity ? { pinnedIdentity: this.resuming.pinnedIdentity } : {}),
        ...(this.resuming.versionIndependentIdentity
          ? { versionIndependentIdentity: this.resuming.versionIndependentIdentity }
          : {}),
        batch,
        turnIndex: this.turnIndex,
        messageSequence: this.messageSequence,
        toolProgress: this.toolProgress.snapshot(),
        ...(this.undelivered.length > 0
          ? { followUps: withoutPassingPictures(this.undelivered) }
          : {}),
        ...(backgroundTaskRefs.length > 0 ? { backgroundTaskRefs } : {}),
      }),
    );
    this.toolCheckpoints.set(key, ref);
    return ref;
  };

  private readonly stopAt = async (
    invocation: RuntimeToolInvocation,
    stopped: (continuationRef: string) => NonNullable<typeof this.suspended>,
    allowed: () => boolean,
  ): Promise<boolean> => {
    for (;;) {
      const steered = this.steeredCount;
      const continuationRef = await this.saveToolCheckpoint(invocation);
      if (steered !== this.steeredCount) continue;
      const active = this.host.activeSessions.get(this.request.runId);
      if (!active || !allowed()) return false;
      this.suspended = stopped(continuationRef);
      if (this.parallelToolsInFlight.size === 0) active.agent.abort();
      else this.abortWhenToolsSettle = true;
      return true;
    }
  };

  private readonly cutIn = (note: RuntimeSteerNote): boolean => {
    const active = this.host.activeSessions.get(this.request.runId);
    if (!active) return false;
    const key = steeredMessageKey(followUpMessage(note));
    if (this.heardNotes.has(key)) return true;
    const cut = this.compacting ? null : (this.answerInHand?.cut() ?? null);
    const told = this.steer(active, followUpMessage(withDraft(note, cut?.draft)));
    cut?.letGo();
    return told;
  };

  private readonly show = (message: AssistantMessage) => {
    const words = { timestamp: message.timestamp, text: saidInMessage(message.content) };
    this.shown.writing = words;
    if (words.text.length === 0) return;
    this.opening.withdrawOnceAnswering();
    try {
      this.host.dependencies.onAssistantText?.(this.request, words);
      this.host.dependencies.onAssistantTextOver?.(this.request, words);
    } catch {}
  };

  private readonly stillWorking = () =>
    !this.suspended &&
    !this.unknownTool &&
    !this.failed &&
    !this.aborted &&
    !this.toolProgress.blocked &&
    !this.host.cancelledRuns.has(this.request.runId);

  private readonly captureHistory = (
    messages: AgentSession["messages"],
  ): Promise<RuntimeHistoryReference | undefined> | undefined => {
    if (!this.host.dependencies.projection.captureHistory) return undefined;
    const kept = structuredClone(this.persistedHistory(messages));
    this.savedMessages = kept;
    const pending = (this.host.historyWrites.get(this.request.runId) ?? Promise.resolve()).then(
      () =>
        this.host.dependencies.projection.captureHistory?.({
          runId: this.request.runId,
          dataClassification: this.host.visibleOf(this.request),
          coveredRunIds: this.requestHead.projection.coveredRunIds ?? [],
          messages: kept,
          ...(this.history.historyBase ? { base: this.history.historyBase } : {}),
        }),
    );
    this.host.historyWrites.set(this.request.runId, pending);
    void pending.catch(() => this.opened.session.abort());
    return pending;
  };

  private async chooseModel(): Promise<RoundChoice> {
    if (this.request.continuationRef && this.host.dependencies.account)
      this.shown.account = await this.host.dependencies.account(this.request.runId);
    const chosenModelRef = this.request.modelRef;
    const fallback = this.host.dependencies.modelFallback;
    const startOn = await fallbackAtStart(fallback, chosenModelRef);
    const scope = this.request;
    const offering = Promise.all([
      this.host.dependencies.models.resolve(startOn?.modelRef ?? chosenModelRef),
      this.host.dependencies.tools.listAuthorized(this.request.runId),
    ]).then(async ([binding, authorized]) => {
      const authorizedDefinitions = authorized.map((descriptor) =>
        this.host.toolDefinition(descriptor),
      );
      return {
        binding,
        authorized,
        authorizedDefinitions,
        residentNames: await this.host.residentToolNames(
          scope,
          binding.model,
          authorized,
          authorizedDefinitions,
        ),
      };
    });
    const [{ binding, authorized, authorizedDefinitions, residentNames }, resolved, resources] =
      await Promise.all([
        offering,
        this.host.dependencies.projection.resolveProjection(
          this.host.askedAhead.has(this.request.runId)
            ? { ...this.request, askedAhead: true }
            : this.request,
        ),
        this.host.dependencies.resources?.resolveAuthorized(this.request.runId) ??
          Promise.resolve(EMPTY_RESOURCES),
      ]);
    const askedLevel =
      startOn === undefined
        ? (this.request.thinkingLevel ?? leastThinkingLevel(binding.model))
        : fittedThinkingLevel(binding.model, this.request.thinkingLevel);
    this.request = {
      ...this.request,
      ...(startOn === undefined ? {} : { modelRef: startOn.modelRef }),
      thinkingLevel: resolved.needsMoreThought
        ? oneLevelMoreThought(binding.model, askedLevel)
        : askedLevel,
    };
    const chosenModelName =
      startOn === undefined
        ? binding.model.name
        : await this.host.dependencies.models.resolve(chosenModelRef).then(
            (chosen) => chosen.model.name,
            () => chosenModelRef,
          );
    if (startOn !== undefined)
      void this.enqueue(() =>
        this.emit({
          type: "runtime.model_substituted",
          runId: this.request.runId,
          chosenModelRef,
          chosenModelName,
          modelRef: startOn.modelRef,
          modelName: binding.model.name,
          provider: startOn.refused.provider,
          reason: startOn.refused.reason,
          httpStatus: startOn.refused.httpStatus,
          thinkingLevel: this.request.thinkingLevel ?? "off",
          occurredAt: this.host.now(),
        }),
      );
    return {
      resolved,
      binding,
      authorizedDefinitions,
      residentNames,
      authorized,
      resources,
      fallback,
      startOn,
      chosenModelRef,
      chosenModelName,
    };
  }

  private async prepareRequestHead(): Promise<RoundRequestHead> {
    const recovered = historyRecovered(this.request, this.choice.resolved, this.host.now());
    if (recovered) this.emit(recovered);
    const fitted = fitRebuiltHistory(this.choice.resolved, this.choice.binding.model.contextWindow);
    const projection = picturesSeenBy(this.choice.binding.model, {
      ...this.choice.resolved,
      history: fitted.history,
    });
    if (projection.prompt.content.trim().length === 0) {
      throw new TypeError("RUNTIME_PROJECTION_EMPTY_PROMPT");
    }
    this.host.assertModelVisible(
      projection.contentClassification ?? this.request.dataClassification,
    );
    const timeZone = this.host.dependencies.timeZone.current();
    const residentDefinitions = this.choice.authorizedDefinitions.filter(({ name }) =>
      this.choice.residentNames === undefined
        ? name !== TOOL_SEARCH_TOOL_NAME
        : this.choice.residentNames.has(name),
    );
    const bundle = await this.host.dependencies.promptBundles?.resolve({
      request: this.request,
      identity: {
        toolNames: this.choice.authorized.map(({ name }) => name),
        modelRef: this.request.modelRef,
        thinkingLevel: levelHeldByRequestHead(
          this.choice.binding.model,
          this.request.thinkingLevel ?? "off",
        ),
        answerLocale: projection.answerLocaleRef ?? null,
        promptCatalogVersion: promptCatalogVersion(),
        compactionId: projection.nativeHistory
          ? lastSummaryId(projection.nativeHistory.messages)
          : (projection.compaction?.firstKeptMessageId ?? null),
      },
      candidate: {
        systemPrompt: productSystemPrompt(
          projection.systemInstruction,
          residentDefinitions,
          this.choice.authorizedDefinitions.filter(
            (definition) =>
              definition.name !== TOOL_SEARCH_TOOL_NAME &&
              !residentDefinitions.includes(definition),
          ),
        ),
        tools: JSON.stringify(residentDefinitions.map(frozenToolText)),
      },
      hasHistory: projection.nativeHistory !== undefined || projection.history.length > 0,
    });
    const searchOffered =
      bundle !== undefined &&
      (JSON.parse(bundle.tools) as { readonly name: string }[]).some(
        ({ name }) => name === TOOL_SEARCH_TOOL_NAME,
      );
    const offered = searchOffered
      ? this.choice.authorized
      : this.choice.authorized.filter(({ definition }) => definition !== "tool-search");
    const descriptors =
      bundle && this.request.continuationRef !== undefined
        ? withRetiredTools(offered, bundle.tools)
        : offered;
    const frozenDefinitions = descriptors.map((descriptor) => this.host.toolDefinition(descriptor));
    const systemPrompt =
      bundle?.systemPrompt ?? productSystemPrompt(projection.systemInstruction, frozenDefinitions);
    const turn = turnPrompt(projection, this.host.dependencies.timeZone, systemPrompt);
    const head = frozenHead(
      systemPrompt,
      bundle
        ? (JSON.parse(bundle.tools) as Tool[]).map(providerTool)
        : frozenDefinitions.map(providerTool),
    );
    return {
      head,
      descriptors,
      frozenDefinitions,
      searchOffered,
      systemPrompt,
      bundle,
      projection,
      fitted,
      timeZone,
      turn,
    };
  }

  private offerTools(): RoundOffer {
    const headNames = new Set((this.requestHead.head.toolsAdded ?? []).map(({ name }) => name));
    const deferredNames = new Set(
      this.requestHead.descriptors.map(({ name }) => name).filter((name) => !headNames.has(name)),
    );
    const purposes = new Map(
      this.requestHead.frozenDefinitions.map((definition) => [
        definition.name,
        toolPurpose(definition),
      ]),
    );
    const deferredTools = this.requestHead.frozenDefinitions
      .filter(({ name }) => deferredNames.has(name))
      .map((definition) => ({
        name: definition.name,
        weight: approximateTokens(JSON.stringify(providerTool(definition))),
      }));
    this.offeredNames = new Set();
    return { deferredNames, purposes, headNames, deferredTools };
  }

  private async findContinuation(): Promise<RoundResuming> {
    const identity = this.identityOf({ descriptors: this.requestHead.descriptors });
    const pinnedIdentity = this.requestHead.bundle ? this.identityOf({}) : undefined;
    const versionIndependentIdentity =
      this.requestHead.bundle && this.choice.binding.descriptor
        ? this.identityOf(
            {},
            {
              ref: this.choice.binding.descriptor.ref,
              provider: this.choice.binding.descriptor.provider,
              model: this.choice.binding.descriptor.model,
              disclosure: this.choice.binding.descriptor.disclosure,
            },
          )
        : undefined;
    const continuation =
      this.request.continuationRef === undefined
        ? undefined
        : ((await this.host.dependencies.continuations?.load(
            this.request,
            this.request.continuationRef,
          )) as
            | {
                identity: string;
                pinnedIdentity?: string;
                versionIndependentIdentity?: string;
                batch: SavedPiToolBatch;
                turnIndex: number;
                messageSequence: number;
                toolProgress?: PiToolProgressState;
                followUps?: readonly SteeredMessage[];
                backgroundTaskRefs?: readonly string[];
              }
            | undefined);
    if (
      this.request.continuationRef &&
      continuation?.identity !== identity &&
      (pinnedIdentity === undefined || continuation?.pinnedIdentity !== pinnedIdentity) &&
      (versionIndependentIdentity === undefined ||
        continuation?.versionIndependentIdentity !== versionIndependentIdentity)
    )
      throw new Error("RUNTIME_CONTINUATION_BINDING_CHANGED");
    if (continuation) {
      if (
        !Number.isSafeInteger(continuation.turnIndex) ||
        continuation.turnIndex < 1 ||
        !Number.isSafeInteger(continuation.messageSequence) ||
        continuation.messageSequence < 1
      )
        throw new Error("RUNTIME_CONTINUATION_COUNTERS_INVALID");
      this.turnIndex = continuation.turnIndex;
      this.messageSequence = continuation.messageSequence;
    }
    const newMessage = continuation
      ? undefined
      : localizeUtcInstants(
          this.requestHead.projection.prompt.content,
          this.host.dependencies.timeZone.current(),
        );
    if (continuation) this.streamOrdinal = continuation.batch.completedStreamOrdinal;
    return { continuation, newMessage, identity, pinnedIdentity, versionIndependentIdentity };
  }

  private followProgress(): RoundProgress {
    this.toolProgress = new PiToolProgressGuard(
      this.resuming.continuation?.toolProgress,
      this.host.dependencies.toolRefusalLimits,
    );
    const round = this.host.rounds.get(this.request.runId);
    return { round };
  }

  private async planHistory(): Promise<RoundHistoryPlan> {
    const replayedResults = new Set<string>();
    const descriptorsByName = new Map(
      this.requestHead.descriptors.map((descriptor) => [descriptor.name, descriptor]),
    );
    if (descriptorsByName.size !== this.requestHead.descriptors.length) {
      throw new TypeError("RUNTIME_DUPLICATE_TOOL_NAME");
    }
    const activityTools = new Set(
      this.requestHead.descriptors
        .filter((descriptor) =>
          carriesToolActivity(this.host.toolDefinition(descriptor).parameters),
        )
        .map(({ name }) => name),
    );
    const clearingTrigger = toolResultClearingTriggerTokens(
      this.choice.binding.model.contextWindow,
    );
    const compactionLine = compactionTriggerTokens(this.choice.binding.model.contextWindow);
    const cacheKeptWarmUntil =
      clearingTrigger === undefined || compactionLine === undefined
        ? undefined
        : await this.host.dependencies.cacheKeepalive?.keptWarmUntil(this.request);
    const clearing =
      clearingTrigger === undefined || compactionLine === undefined
        ? undefined
        : {
            triggerTokens: clearingTrigger,
            compactionTokens: compactionLine,
            keepToolUses: DEFAULT_KEEP_TOOL_USES,
            model: {
              provider: this.choice.binding.model.provider,
              id: this.choice.binding.model.id,
            },
            ...(cacheKeptWarmUntil === undefined ? {} : { cacheKeptWarmUntil }),
            keepToolNames: new Set(
              this.requestHead.descriptors
                .filter(
                  (descriptor) =>
                    "contextRetention" in descriptor && descriptor.contextRetention === "keep",
                )
                .map((descriptor) => descriptor.name),
            ),
          };
    const compactsAhead =
      this.host.dependencies.cacheKeepalive !== undefined &&
      (await this.host.dependencies.cacheRetention?.(this.request)) !== undefined;
    const stopToCompactTokens = compactsAhead
      ? windowFullTokens(this.choice.binding.model.contextWindow)
      : compactionLine;
    const settingsManager = compactionSettings(this.choice.binding.model, compactsAhead);
    const resultCapTokens = settingsManager.getCompactionKeepRecentTokens(
      this.choice.binding.model,
    );
    return {
      settingsManager,
      clearing,
      resultCapTokens,
      stopToCompactTokens,
      activityTools,
      replayedResults,
      descriptorsByName,
    };
  }

  private async loadExtensions(): Promise<RoundExtensions> {
    const resourceLoader = new DefaultResourceLoader({
      cwd: this.host.dependencies.cwd,
      agentDir: this.host.dependencies.agentDir ?? this.host.dependencies.cwd,
      settingsManager: this.historyPlan.settingsManager,
      noExtensions: true,
      noSkills: true,
      noPromptTemplates: true,
      noThemes: true,
      noContextFiles: true,
      systemPrompt: "",
      systemPromptOverride: () => this.requestHead.systemPrompt,
      appendSystemPrompt: [],
      appendSystemPromptOverride: () => [],
      additionalExtensionPaths: authorizedPaths(
        this.choice.resources.extensionPaths,
        "extensionPaths",
      ),
      additionalSkillPaths: authorizedPaths(this.choice.resources.skillPaths, "skillPaths"),
      additionalPromptTemplatePaths: authorizedPaths(
        this.choice.resources.promptTemplatePaths,
        "promptTemplatePaths",
      ),
      extensionFactories: [
        {
          name: "himawari-compaction-prefix",
          hidden: true,
          factory: (pi) => this.summarizeOlderTalk(pi),
        },
        {
          name: "himawari-tool-result-clearing",
          hidden: true,
          factory: (pi) => this.clearOldToolResults(pi),
        },
        {
          name: "himawari-tool-search",
          hidden: true,
          factory: (pi) => this.offerToolSearch(pi),
        },
        {
          name: "himawari-request-head",
          hidden: true,
          factory: (pi) => this.keepRequestHead(pi),
        },
        {
          name: "himawari-tool-outcomes",
          hidden: true,
          factory: (pi) => this.watchToolOutcomes(pi),
        },
        {
          name: "himawari-run-ending",
          hidden: true,
          factory: (pi) => this.reviewBeforeSettling(pi),
        },
        {
          name: "himawari-provider-observer",
          hidden: true,
          factory: (pi) => this.observeProvider(pi),
        },
      ],
    });
    await resourceLoader.reload();
    return { resourceLoader };
  }
  private summarizeOlderTalk(pi: ExtensionAPI): void {
    pi.on("session_before_compact", async (event) => {
      const session = this.host.activeSessions.get(this.request.runId);
      if (event.reason === "threshold" && this.historyPlan.clearing && session) {
        const sent = capToolResults(session.messages, this.historyPlan.resultCapTokens);
        const headTokens =
          approximateTokens(this.lastRequest?.context.systemPrompt ?? "") +
          approximateTokens(JSON.stringify(this.lastRequest?.context.tools ?? []));
        if (
          sentContextTokens(sent ?? session.messages, this.historyPlan.clearing, headTokens) <=
          (this.historyPlan.stopToCompactTokens ?? this.historyPlan.clearing.compactionTokens)
        )
          return { cancel: true };
      }
      const record =
        this.request.threadId === null
          ? undefined
          : await this.host.dependencies.summaryFromRecord?.(this.request.threadId);
      if (record !== undefined)
        return {
          compaction: {
            summary: record,
            firstKeptEntryId: event.preparation.firstKeptEntryId,
            tokensBefore: event.preparation.tokensBefore,
          },
        };
      const failed = (reason: string) => {
        if (!event.signal.aborted)
          this.host.dependencies.onModelStreamFailed?.(this.request, {
            code: "PI_COMPACTION_FAILED",
            message: loggableModelFailure(reason),
          });
        return { cancel: true };
      };
      const fits = {
        contextWindow: this.choice.binding.model.contextWindow,
        maxTokens: this.lastRequest?.options?.maxTokens ?? this.choice.binding.model.maxTokens,
      };
      const wholeConversation = () => {
        if (event.reason === "overflow") return undefined;
        if (!this.lastRequest)
          return turnStartSummaryContext({
            head: this.requestHead.head,
            branchEntries: event.branchEntries,
            firstKeptEntryId: event.preparation.firstKeptEntryId,
            nextMessage: this.resuming.newMessage,
            resultCapTokens: this.historyPlan.resultCapTokens,
            ...fits,
          });
        const since = (session?.messages ?? []).slice(this.lastRequest.messageCount);
        return fullSummaryContext({
          lastRequest: this.lastRequest.context,
          since: convertToLlm(
            capToolResults(since, this.historyPlan.resultCapTokens) ?? since,
          ).filter((message) => message.role !== "system" || isToolChange(message)),
          keptMessages: keptMessageCount(event.branchEntries, event.preparation.firstKeptEntryId),
          ...fits,
        });
      };
      let context: Context | undefined;
      try {
        context = wholeConversation();
      } catch {
        context = undefined;
      }
      if (!context) {
        try {
          return {
            compaction: await textSummary({
              preparation: event.preparation,
              model: this.choice.binding.model,
              nextMessage: this.lastRequest ? undefined : this.resuming.newMessage,
              signal: event.signal,
              thinkingLevel: session?.thinkingLevel,
              stream: (model, requested, options) =>
                this.calls.governedRuntime.streamSimple(model, requested, options),
            }),
          };
        } catch (error) {
          return failed(error instanceof Error ? error.message : "compaction_failed");
        }
      }
      this.timing.ownSummaryRequests.add(context);
      const reply = await this.calls.governedRuntime
        .streamSimple(this.choice.binding.model, context, {
          ...(this.lastRequest
            ? this.lastRequest.options
            : summaryOptions(
                this.request,
                session,
                await this.host.dependencies.cacheRetention?.(this.request),
              )),
          signal: event.signal,
        })
        .result();
      const outcome = summaryReply(reply);
      if ("failure" in outcome) return failed(outcome.failure);
      return {
        compaction: {
          summary: outcome.summary,
          firstKeptEntryId: event.preparation.firstKeptEntryId,
          tokensBefore: event.preparation.tokensBefore,
          usage: reply.usage,
        },
      };
    });
  }

  private clearOldToolResults(pi: ExtensionAPI): void {
    pi.on("context_with_system", (event) => {
      const capped = capToolResults(event.messages, this.historyPlan.resultCapTokens);
      const visible = capped ?? event.messages;
      const decided = this.historyPlan.clearing
        ? contextClearing(visible, this.historyPlan.clearing)
        : undefined;
      const history = this.host.activeSessions.get(this.request.runId)?.messages;
      if (decided && history && decided.newlyCleared.size > 0)
        recordContextClearing(history, visible, decided.newlyCleared, Date.now());
      const messages = decided ? applyContextClearing(visible, decided.cleared) : undefined;
      return messages || capped ? { messages: messages ?? visible } : undefined;
    });
  }

  private offerToolSearch(pi: ExtensionAPI): void {
    if (this.offer.deferredNames.size === 0) return;
    void createToolSearchExtension()(
      new Proxy(pi, {
        get: (target, key) =>
          key === "registerTool"
            ? (definition: ToolDefinition) => {
                this.piToolSearch = definition;
              }
            : Reflect.get(target, key),
      }),
    );
    pi.on("message_end", ({ message }) => {
      if (message.role === "assistant") {
        this.offeredNames = new Set(pi.getActiveTools());
        return;
      }
      if (message.role !== "toolResult" || !message.isError) return;
      if (!this.calledBeforeLoading(message.toolName)) return;
      const active = pi.getActiveTools();
      if (!active.includes(message.toolName)) pi.setActiveTools([...active, message.toolName]);
      return {
        message: {
          ...message,
          content: [{ type: "text", text: TOOL_SEARCH_LOADED_ON_CALL.text }],
          details: TOOL_NOT_LOADED_DETAILS,
        },
      };
    });
  }

  private keepRequestHead(pi: ExtensionAPI): void {
    pi.on("context_with_system", (event) => {
      const messages = himawariRequestHead(event.messages, this.requestHead.head);
      return messages ? { messages } : undefined;
    });
  }

  private watchToolOutcomes(pi: ExtensionAPI): void {
    pi.on("tool_call", (event) => {
      if (this.historyPlan.activityTools.has(event.toolName)) removeToolActivity(event.input);
      if (this.toolProgress.blocked) return { block: true, reason: CHAT_TOOL_LOOP_REJECTED.text };
      if (this.toolProgress.refuses(event.toolName, event.input)) {
        if (this.toolProgress.blocked) this.appendLoopStopped();
        return { block: true, reason: CHAT_TOOL_PATH_REJECTED.text };
      }
      if (this.progress.round?.refuseTools !== undefined)
        return { block: true, reason: this.progress.round.refuseTools };
    });
    pi.on("tool_result", (event) => {
      const details = event.details as
        | { productOutcome?: unknown; errorCode?: unknown; refused?: unknown }
        | undefined;
      if (
        !this.suspended &&
        !this.unknownTool &&
        !this.historyPlan.replayedResults.delete(event.toolCallId) &&
        details?.errorCode !== RESULTS_NOT_TOLD
      )
        this.toolProgress.observe(
          event.toolName,
          event.input,
          toolProgressOutput(this.historyPlan.descriptorsByName.get(event.toolName), event.content),
          event.isError || details?.productOutcome === "failed",
          this.historyPlan.descriptorsByName.get(event.toolName)?.definition === "builtin-coding" &&
            typeof details?.errorCode === "string"
            ? details.errorCode
            : undefined,
          details?.refused === true,
        );
      if (this.toolProgress.blocked) this.appendLoopStopped();
      else {
        if (this.toolProgress.takeDetour()) this.appendAfterTools(toolPathClosedMessage());
        this.appendRoundNote();
      }
      if (details?.productOutcome === "failed" || details?.productOutcome === "result_unknown")
        return { isError: true };
    });
  }

  private reviewBeforeSettling(pi: ExtensionAPI): void {
    if (!this.host.dependencies.endings) return;
    pi.on("agent_before_settle", async (event) => {
      const note = await this.reviewEnding();
      return note
        ? {
            entries: [...event.entries, { type: "custom_message" as const, ...note }],
            continue: true,
          }
        : undefined;
    });
  }

  private observeProvider(pi: ExtensionAPI): void {
    pi.on("before_provider_request", async (event) => {
      await this.enqueue(() => {
        this.emit({
          type: "runtime.provider_observation",
          runId: this.request.runId,
          phase: "request",
          occurredAt: this.host.now(),
        });
      });
      return event.payload;
    });
    pi.on("after_provider_response", async (event) => {
      this.servedModel = servedModelFromHeaders(event.headers);
      await this.enqueue(() => {
        this.emit({
          type: "runtime.provider_observation",
          runId: this.request.runId,
          phase: "response",
          status: event.status,
          occurredAt: this.host.now(),
        });
      });
    });
  }

  private async openHistory(): Promise<RoundHistory> {
    const resumed = this.resuming.continuation
      ? piToolBatchSessionManager(
          this.resuming.continuation.batch,
          await this.host.continuationHistory(this.resuming.continuation.batch),
          this.host.dependencies.cwd,
          { id: piSessionId(this.request) },
          this.requestHead.head,
        )
      : undefined;
    if (resumed && !offersWaitingTool(this.requestHead.descriptors, resumed.batch))
      throw new Error("RUNTIME_CONTINUATION_BINDING_CHANGED");
    const historyBase =
      this.resuming.continuation?.batch.version === PI_TOOL_BATCH_VERSION
        ? this.resuming.continuation.batch.history
        : this.requestHead.projection.nativeHistory?.reference;
    const sessionManager =
      resumed?.sessionManager ??
      prehydrateSession(
        this.request,
        this.requestHead.projection,
        this.choice.binding.model,
        this.host.dependencies.cwd,
        this.requestHead.head,
        this.requestHead.fitted.earlierLeftOut,
      );
    const sessionFactory = this.host.dependencies.createSession ?? createAgentSession;
    if (
      !getSupportedThinkingLevels(this.choice.binding.model).includes(
        this.request.thinkingLevel ?? "off",
      )
    )
      throw new Error("PI_THINKING_LEVEL_UNSUPPORTED");
    this.spokenInCall =
      this.requestHead.projection.prompt.from !== "outside" &&
      saidInCall(this.requestHead.projection.prompt.content);
    return { sessionFactory, sessionManager, resumed, historyBase };
  }

  private prepareSteering(): void {
    this.toolCheckpoints = new Map<string, string>();
    this.heardNotes = new Set<string>();
  }

  private async preparePace(): Promise<RoundTiming> {
    const ownSummaryRequests = new WeakSet<object>();
    if (this.spokenInCall && this.request.modelCallsBefore !== undefined)
      this.host.dependencies.calls?.tryingAgain(this.request.runId);
    const { answersInTime } = this.host.dependencies;
    const inTime =
      answersInTime !== undefined && (await answersInTime.applies(this.request))
        ? answersInTime
        : undefined;
    const callLimits = inTime?.inCalls?.limits ?? CALL_LIMITS;
    const limits = this.spokenInCall ? callLimits : (inTime?.limits ?? THINKING_LIMITS);
    const goOnWithoutThinking = (
      note: (draft: InterruptedDraft) => SteeredMessage,
      leaves: "words" | "nothing" = "words",
    ): boolean => {
      const active = this.host.activeSessions.get(this.request.runId);
      if (!active || this.compacting || this.suspended || this.unknownTool) return false;
      const cut = this.answerInHand?.cut(leaves);
      if (!cut) return false;
      this.answerNow = this.steer(active, note(cut.draft));
      cut.letGo();
      return true;
    };
    const stopThinking = () => {
      if (goOnWithoutThinking(thinkingStoppedMessage)) inTime?.onThinkingStopped?.(this.request);
    };
    this.callWrittenInThought = () => {
      if (this.askedWithoutThinking || !goOnWithoutThinking(callWrittenInThoughtMessage)) return;
      this.host.dependencies.onCallWrittenInThought?.(this.request);
    };
    this.wentRoundInCircles = ({ content, timestamp }) => {
      const again = this.askedAfterCircles;
      if (again) {
        const cut = this.answerInHand?.cut("unfinished");
        if (!cut) return;
        this.gaveUpInCircles = true;
        cut.letGo();
      } else if (!goOnWithoutThinking(wentRoundInCirclesMessage, "nothing")) return;
      this.askedAfterCircles = true;
      const characters = content.reduce(
        (sum, part) => sum + (part.type === "text" ? part.text.length : 0),
        0,
      );
      this.host.dependencies.onWentRoundInCircles?.(this.request, { timestamp, characters, again });
    };
    const tellThought = inTime?.tellThought;
    if (inTime)
      this.pace = new ThinkingPace({
        limits,
        startedAt: this.roundStartedAt,
        ...(this.choice.resolved.needsMoreThought ||
        THINKS_AS_LONG_AS_ASKED.has(this.request.thinkingLevel)
          ? {}
          : { stop: stopThinking }),
        ...(tellThought
          ? {
              tell: (thought, signal) =>
                tellThought(
                  {
                    question: this.requestHead.projection.prompt.content,
                    thought,
                    modelRef: this.servingModelRef,
                  },
                  signal,
                ),
            }
          : {}),
        show: (words) => inTime.onThoughtTold?.(this.request, words),
      });
    return { ownSummaryRequests, inTime, callLimits, limits };
  }

  private prepareModelCalls(): RoundCalls {
    this.recallOnItsWay = this.resuming.continuation
      ? undefined
      : this.requestHead.projection.recallOnItsWay;
    this.servingModelRef = this.request.modelRef;
    return {
      governedRuntime: governedModelRuntime(
        this.choice.binding.modelRuntime,
        (model, requested, options, forward) => this.askModel(model, requested, options, forward),
      ),
    };
  }

  standsWith(inHand: AnswerInHand, blocks: RecalledBlocks): boolean {
    if (inHand.hungUp) return false;
    this.recallOnItsWay = undefined;
    const active = this.host.activeSessions.get(this.request.runId);
    const material = recallToAttach(
      blocks,
      this.requestHead.projection.nativeHistory?.messages ?? [],
      this.requestHead.timeZone,
    );
    if (!active || material.length === 0) return true;
    const cut = inHand.cut();
    if (!cut) return false;
    steerIntoRound(active, recallArrivedMessage(material));
    this.host.dependencies.onAskedAgainWithRecall?.(this.request);
    cut.letGo();
    return false;
  }

  private async askModel(
    model: Model<Api>,
    requested: Parameters<PiStreamFunction>[1],
    options: SimpleStreamOptions | undefined,
    forward: PiStreamFunction,
  ): Promise<AssistantMessageEventStream> {
    const shared = this.timing.ownSummaryRequests.has(requested)
      ? (requested as Context)
      : undefined;
    const summaryContext =
      shared ?? (this.compacting ? himawariSummaryContext(requested) : undefined);
    const context = summaryContext ?? himawariRequestContext(requested, this.requestHead.head);
    const inHand = summaryContext ? null : new AnswerInHand(() => unansweredMessage(model));
    if (inHand) {
      this.answerInHand = inHand;
      options = { ...options, signal: inHand.signalWith(options?.signal) };
    }
    let keepWarm = false;
    if (!summaryContext) {
      this.askedWithoutThinking = this.answerNow;
      if (this.answerNow) options = withLeastThinking(model, options);
      this.answerNow = false;
    }
    if (!summaryContext) {
      const retention = await this.host.dependencies.cacheRetention?.(this.request);
      if (retention !== undefined) {
        options = { ...options, cacheRetention: retention };
        keepWarm = this.host.dependencies.cacheKeepalive !== undefined;
      }
    }
    const inCall =
      inHand !== null &&
      this.spokenInCall &&
      (await this.host.dependencies.calls?.spokenInCall(this.request.runId)) === true;
    if (inCall && !this.askedWithoutThinking) options = withThinkingInCall(model, options);
    await this.host.historyWrites.get(this.request.runId);
    const replay = this.restored?.takeReplay();
    if (replay) {
      const active = this.host.activeSessions.get(this.request.runId);
      for (const message of this.resuming.continuation?.followUps ?? [])
        if (active) this.steer(active, message);
      this.unsubscribeBackground ??= this.subscribeBackground();
      await this.hearCarriedNotes(active);
      return replay;
    }
    await this.hearCarriedNotes(this.host.activeSessions.get(this.request.runId));
    if (!context) return failedPiStream(model, PI_REQUEST_HEAD_DIVERGED);
    if (this.suspended || this.unknownTool)
      return failedPiStream(model, "Runtime tool reconciliation is required");
    if (this.toolProgress.blocked) {
      if (this.loopSummaryAttempted) return failedPiStream(model, "PI_TOOL_LOOP_DETECTED");
      this.loopSummaryAttempted = true;
    }
    if (
      this.progress.round?.refuseTools !== undefined &&
      this.progress.round.repliesAfterRefusal++ >= REPLIES_AFTER_TOOLS_REFUSED
    )
      return failedPiStream(model, "PI_TOOL_LOOP_DETECTED");
    if (!summaryContext) {
      this.openingOptions ??= options ?? {};
      this.lastRequest = {
        context,
        options,
        messageCount: this.host.activeSessions.get(this.request.runId)?.messages?.length ?? 0,
      };
    } else
      this.host.dependencies.onCompactionSummaryRequest?.(this.request, {
        sharedHead: shared !== undefined,
      });
    return new ModelAsk(this, {
      model,
      context,
      options,
      forward,
      inHand,
      summarizing: summaryContext !== undefined,
      keepWarm,
      inCall,
    }).answer();
  }

  private async openSession(): Promise<RoundOpened> {
    const webTools = new Set(
      this.requestHead.descriptors.filter(showsWebPages).map(({ name }) => name),
    );
    const created = await this.history.sessionFactory({
      cwd: this.host.dependencies.cwd,
      ...(this.host.dependencies.agentDir ? { agentDir: this.host.dependencies.agentDir } : {}),
      model: this.choice.binding.model,
      modelRuntime: this.calls.governedRuntime,
      thinkingLevel: this.request.thinkingLevel ?? "off",
      noTools: "all",
      tools: this.requestHead.descriptors.map(({ name }) => name),
      customTools: this.requestHead.descriptors.map((descriptor) =>
        this.host.createTool(this.request, descriptor, this.host.toolDefinition(descriptor), {
          resultCapTokens: this.historyPlan.resultCapTokens,
          deferred: this.offer.deferredNames.has(descriptor.name),
          ...(showsWebPages(descriptor) ? { webTools } : {}),
          searchTools: async (toolCallId, input, signal) => {
            if (!this.piToolSearch) return [];
            const result = await this.piToolSearch.execute(
              toolCallId,
              input.limit === undefined ? { query: input.query } : input,
              signal,
              undefined,
              undefined as never,
            );
            const loaded = (result.details as { readonly loaded?: unknown } | undefined)?.loaded;
            return Array.isArray(loaded)
              ? loaded.filter((name): name is string => this.offer.deferredNames.has(String(name)))
              : [];
          },
          purposeOf: (name) => this.offer.purposes.get(name) ?? "",
          completedResult: (toolCallId) => {
            const result = this.restored?.completedResult(toolCallId, descriptor.name);
            if (result) this.historyPlan.replayedResults.add(toolCallId);
            return result;
          },
          begin: (toolCallId, parallel) => {
            this.runLog.toolsStarted.add(toolCallId);
            if (parallel && !this.suspended && !this.unknownTool)
              this.parallelToolsInFlight.add(toolCallId);
          },
          settle: (toolCallId) => {
            this.parallelToolsInFlight.delete(toolCallId);
            if (this.abortWhenToolsSettle && this.parallelToolsInFlight.size === 0)
              this.host.activeSessions.get(this.request.runId)?.agent.abort();
          },
          assertKnown: (toolCallId) => {
            if (
              this.compacting ||
              this.unknownTool ||
              (this.suspended && !this.parallelToolsInFlight.has(toolCallId))
            )
              throw new Error("RUNTIME_TOOL_EXECUTION_STOPPED");
          },
          mustTellFirst: () => this.shown.account.mustTellFirst,
          ownerAnswered: () => this.ownerAnswered,
          answersWith: (toolCallId) => {
            const asking = session.messages.findLast(
              (message) =>
                message.role === "assistant" &&
                message.content.some((part) => part.type === "toolCall" && part.id === toolCallId),
            );
            return asking?.role === "assistant" && saidInMessage(asking.content).trim() !== "";
          },
          close: (ending) => {
            this.endedByTool = ending;
            if (!endsQuietly(ending)) this.ownerAnswered = true;
          },
          checkpoint: (invocation) =>
            this.host.dependencies.continuations
              ? this.saveToolCheckpoint(invocation)
              : Promise.resolve(undefined),
          suspend: async (invocation, approval) => {
            const stopped = await this.stopAt(
              invocation,
              (continuationRef) => ({
                type: "runtime.suspended",
                runId: this.request.runId,
                continuationRef,
                approval,
                occurredAt: this.host.now(),
              }),
              () => true,
            );
            if (!stopped) throw new Error("RUNTIME_CONTINUATION_STORAGE_UNAVAILABLE");
          },
          pauseForHandover: async (invocation) => {
            const allowed = () =>
              this.host.handoverRequested && !this.suspended && !this.unknownTool;
            if (!allowed()) return false;
            return this.stopAt(
              invocation,
              (continuationRef) => ({
                type: "runtime.handover_paused",
                runId: this.request.runId,
                continuationRef,
                toolCallId: invocation.toolCallId,
                occurredAt: this.host.now(),
              }),
              allowed,
            );
          },
          unknown: (invocation, result) => {
            this.unknownTool ??= {
              type: "runtime.result_unknown",
              runId: this.request.runId,
              toolCallId: invocation.toolCallId,
              capabilityRef: invocation.capabilityRef,
              externalActionId: result.externalActionId,
              occurredAt: this.host.now(),
            };
            this.host.activeSessions.get(this.request.runId)?.agent.abort();
          },
        }),
      ),
      resourceLoader: this.extensions.resourceLoader,
      sessionManager: this.history.sessionManager,
      settingsManager: this.historyPlan.settingsManager,
    });
    const session = created.session;
    const activeNames = new Set([
      ...(this.requestHead.head.toolsAdded ?? []).map(({ name }) => name),
      ...toolsDeclaredSinceCompaction(
        this.history.sessionManager
          .getBranch()
          .flatMap((entry) => (entry.type === "message" ? [entry.message] : [])),
      ),
    ]);
    this.offeredNames = activeNames;
    if (this.requestHead.descriptors.some(({ name }) => !activeNames.has(name)))
      session.setActiveToolsByName([...activeNames]);
    this.restored = this.history.resumed
      ? restorePiToolBatch(session, this.history.resumed.batch)
      : undefined;
    return { session };
  }

  private async listenForNotes(): Promise<RoundNotes> {
    this.host.activeSessions.set(this.request.runId, this.opened.session);
    if (this.resuming.continuation?.backgroundTaskRefs?.length)
      await this.host.dependencies.tools.resumeBackground?.(
        this.request.runId,
        this.resuming.continuation.backgroundTaskRefs,
      );
    this.unsubscribeBackground = this.restored ? undefined : this.subscribeBackground();
    const steerNote = (note: RuntimeSteerNote): boolean =>
      note.cutsIn ? this.cutIn(note) : this.steer(this.opened.session, followUpMessage(note));
    const unsubscribeSteer = this.host.dependencies.tools.subscribeSteer?.(
      this.request.runId,
      steerNote,
    );
    const stepEnds = this.host.dependencies.tools.followStepEnds?.(this.request.runId);
    const unsubscribeStepEnds = stepEnds
      ? this.opened.session.agent.subscribe(async (event) => {
          if (event.type === "message_update" && event.message.role === "assistant") {
            const kind = event.assistantMessageEvent.type;
            if (kind === "text_delta") stepEnds.answering(true);
            else if (kind === "toolcall_start") stepEnds.answering(false);
          }
          if (event.type === "message_end") stepEnds.answering(false);
          if (
            event.type !== "turn_end" ||
            event.message.role !== "assistant" ||
            event.message.stopReason === "error" ||
            event.message.stopReason === "aborted" ||
            this.suspended ||
            this.unknownTool ||
            this.toolProgress.blocked ||
            this.host.cancelledRuns.has(this.request.runId)
          )
            return;
          for (const note of await stepEnds.take()) steerNote(note);
        })
      : undefined;
    return { stepEnds, unsubscribeSteer, unsubscribeStepEnds };
  }

  private followSession(): RoundFollowing {
    return { unsubscribe: this.opened.session.subscribe((event) => this.follow(event)) };
  }

  private follow(event: AgentSessionEvent): void {
    this.heardFromPi(event);
    const historyWrite =
      !this.suspended && (event.type === "message_end" || event.type === "compaction_end")
        ? this.captureHistory(this.opened.session.messages)
        : undefined;

    this.giveMaterialAgain(event);
    this.noteOwnerAnswered(event);
    const unshown =
      this.goingOn !== undefined &&
      (event.type === "message_start" ||
        event.type === "message_update" ||
        event.type === "message_end") &&
      event.message.role === "assistant";

    this.showProgress(event, unshown);
    if (event.type === "message_update" || event.type === "message_end")
      this.host.reportToolCallProgress(this.request, event, this.shownToolProgress, (shown) => {
        this.shownToolProgress = shown;
      });
    if (
      event.type === "message_update" &&
      !Object.hasOwn(contentBoundaries, event.assistantMessageEvent?.type ?? "")
    )
      return;
    const observed = {
      event:
        event.type === "message_start" ||
        event.type === "message_update" ||
        event.type === "message_end"
          ? structuredClone(event)
          : event,
      occurredAt: this.host.now(),
      historyWrite,
      notLoaded: event.type === "tool_execution_end" && this.calledBeforeLoading(event.toolName),
    };
    void this.enqueue(() => this.recordFollowed(observed, unshown));
  }

  private heardFromPi(event: AgentSessionEvent): void {
    if (this.progress.round) this.progress.round.activeAt = performance.now();
    if (event.type === "message_end" && event.message.role === "custom") {
      const delivered = steeredMessageKey(event.message);
      this.undelivered = this.undelivered.filter(
        (message) => steeredMessageKey(message) !== delivered,
      );
      const { customType, details } = event.message;
      if (customType === OWNER_FOLLOW_UP_MESSAGE_TYPE)
        this.toldNext = [...this.toldNext, (details as { readonly ref: string }).ref];
    }
    if (event.type === "tool_execution_start") this.workDone = true;
    if (event.type === "message_update" && event.message.role === "assistant")
      if (event.assistantMessageEvent) {
        this.pace?.heard(event.assistantMessageEvent);
        if (thoughtLeftItsBlock(event.message.content, event.assistantMessageEvent))
          this.callWrittenInThought?.();
      }
    if (event.type === "message_end" && event.message.role === "assistant")
      this.pace?.messageEnded();
    if (event.type === "message_start") this.answerSaid = false;
    if (event.type === "message_end" && event.message.role === "assistant")
      this.answerSaid =
        event.message.stopReason === "stop" &&
        !event.message.content.some(({ type }) => type === "toolCall");
    if (event.type === "compaction_start") {
      this.compacting = true;
      if (this.answerSaid)
        this.notes.stepEnds?.tidying(() => this.opened.session.abortCompaction());
    }
    if (event.type === "compaction_end") {
      this.compacting = false;
      if (this.answerSaid) this.notes.stepEnds?.tidying(null);
      if (event.result === undefined && !event.aborted && event.errorMessage)
        this.host.dependencies.onModelStreamFailed?.(this.request, {
          code: "PI_COMPACTION_FAILED",
          message: loggableModelFailure(event.errorMessage),
        });
    }
  }

  private giveMaterialAgain(event: AgentSessionEvent): void {
    if (
      event.type === "compaction_end" &&
      event.willRetry &&
      !event.aborted &&
      event.result !== undefined
    ) {
      const snapshot = memorySnapshotAfterCompaction(
        this.opened.session.messages,
        this.requestHead.projection,
      );
      if (snapshot)
        void this.opened.session
          .sendCustomMessage(snapshot, { deliverAs: "steer" })
          .catch(() => this.opened.session.abort());
      const environment = runtimeEnvironmentAfterCompaction(
        this.opened.session.messages,
        this.requestHead.projection,
        environmentSending(this.requestHead.systemPrompt, this.requestHead.timeZone),
      );
      if (environment)
        void this.opened.session
          .sendCustomMessage(environment, { deliverAs: "steer" })
          .catch(() => this.opened.session.abort());
    }
  }

  private noteOwnerAnswered(event: AgentSessionEvent): void {
    if (
      event.type === "message_end" &&
      event.message.role === "custom" &&
      event.message.customType === OWNER_FOLLOW_UP_MESSAGE_TYPE
    ) {
      this.goingOn = undefined;
      this.stepsAtNote = null;
      if ((event.message.details as { readonly fromSystem?: true }).fromSystem !== true)
        this.ownerAnswered = false;
    }
    if (
      event.type === "message_end" &&
      event.message.role === "assistant" &&
      event.message.stopReason === "stop" &&
      !callsTool(event.message) &&
      saidInMessage(event.message.content).trim() !== ""
    )
      this.ownerAnswered = true;
    if (
      this.goingOn &&
      (event.type === "message_update" || event.type === "message_end") &&
      event.message.role === "assistant"
    ) {
      if (callsTool(event.message) && !onlyEndsQuietly(event.message)) {
        this.goingOn = undefined;
        this.show(event.message);
      } else if (event.type === "message_end") this.goingOn.unshownReply = event.message;
    }
  }

  private showProgress(event: AgentSessionEvent, unshown: boolean): void {
    if (
      !unshown &&
      (event.type === "message_update" || event.type === "message_end") &&
      event.message.role === "assistant"
    )
      this.shown.writing = {
        timestamp: event.message.timestamp,
        text: saidInMessage(event.message.content),
      };
    if (event.type === "message_end" && event.message.role === "assistant" && !unshown)
      this.endedByTool = undefined;
    if (event.type === "message_end" && !this.suspended && !unshown) {
      this.shown.account.observe(event.message);
      this.opening.judge();
    }
    this.opening.withdrawOnceAnswering();

    if (
      this.host.dependencies.onAssistantText &&
      !unshown &&
      event.type === "message_update" &&
      event.message.role === "assistant" &&
      writesWords(event.message.content, event.assistantMessageEvent)
    ) {
      try {
        this.host.dependencies.onAssistantText(this.request, {
          timestamp: event.message.timestamp,
          text: saidInMessage(event.message.content),
        });
      } catch {}
    }

    if (
      !unshown &&
      (event.type === "message_update" || event.type === "message_end") &&
      event.message.role === "assistant" &&
      wordsAreOver(event.message, event)
    ) {
      try {
        this.host.dependencies.onAssistantTextOver?.(this.request, event.message);
      } catch {}
    }

    if (
      event.type === "message_update" &&
      event.message.role === "assistant" &&
      event.assistantMessageEvent &&
      this.repeating.heard(
        event.message,
        event.assistantMessageEvent,
        this.askedAfterCircles ? SECOND_LOOK : FIRST_LOOK,
      )
    )
      this.wentRoundInCircles?.(event.message);
  }

  private async recordFollowed(observed: FollowedEvent, unshown: boolean): Promise<void> {
    const event = observed.event;
    if (this.suspended) return;
    if (this.restored && event.type === "agent_end") this.settled = true;
    if (event.type === "message_end" && event.message.role === "assistant" && !unshown) {
      this.finalAssistant = event.message;
    }
    const mapped = await this.host.mapEvent(
      this.request,
      event,
      this.historyPlan.descriptorsByName,
      () => ++this.turnIndex,
      () => this.turnIndex,
      () => ++this.messageSequence,
      () => {
        const answered = this.servedModel;
        this.servedModel = undefined;
        return answered;
      },
      this.lastModelResponse,
      observed.occurredAt,
      this.runLog,
      observed.historyWrite,
      observed.notLoaded,
    );
    for (const mappedEvent of mapped.events) {
      if ((this.toolProgress.blocked || unshown) && mappedEvent.type === "runtime.failed") continue;
      if (
        this.unknownTool &&
        (mappedEvent.type === "runtime.failed" || mappedEvent.type === "runtime.cancelled")
      )
        continue;
      await this.emit(
        unshown && mappedEvent.type === "runtime.message"
          ? { ...mappedEvent, unshown: true }
          : await withProviderWords(
              mappedEvent,
              this.choice.fallback,
              this.choice.chosenModelRef,
              this.servingModelRef,
            ),
      );
    }
    this.settled ||= mapped.settled;
    this.failed ||= mapped.failed && !unshown;
    this.aborted ||= mapped.aborted;
  }

  private async drive(): Promise<void> {
    try {
      const { images = [], livePicture } = this.requestHead.projection.prompt;
      const pictures = [...images, ...(livePicture ? [livePicture] : [])].map(imageBlock);
      if (this.restored) await this.opened.session.agent.continue();
      else
        await this.opened.session.prompt(this.requestHead.turn, {
          expandPromptTemplates: false,
          source: "extension",
          ...(pictures.length > 0 ? { images: pictures } : {}),
        });
      await this.opened.session.waitForIdle();
      await this.eventChain;
      const goOnIfNeeded = async () => {
        const note = await this.reviewEnding();
        if (!note) return;
        await this.opened.session.sendCustomMessage(note, { triggerTurn: true });
        await this.opened.session.waitForIdle();
        await this.eventChain;
      };
      if (this.restored && !this.opened.session.agent.hasQueuedMessages()) await goOnIfNeeded();
      await this.host.continueForSteeredNotices(
        this.opened.session,
        this.stillWorking,
        goOnIfNeeded,
      );
      await this.eventChain;
      if (this.goingOn && this.stillWorking())
        await this.captureHistory(beforeLastGoOn(this.opened.session.messages));
      await this.host.historyWrites.get(this.request.runId);
    } finally {
      this.pace?.end();
      this.notes.unsubscribeSteer?.();
      this.notes.unsubscribeStepEnds?.();
      this.notes.stepEnds?.close();
      this.unsubscribeBackground?.();
      this.following.unsubscribe();
      this.opened.session.dispose();
      this.host.activeSessions.delete(this.request.runId);
      this.host.historyWrites.delete(this.request.runId);
    }
  }

  private async finish(): Promise<void> {
    if (this.keptRequest !== undefined)
      await this.host.rememberKeptRequest(
        this.request,
        this.keptRequest,
        this.requestHead.bundle?.redactionRuleset,
      );
    if (this.suspended && !this.host.cancelledRuns.has(this.request.runId)) {
      this.emit(this.suspended);
    } else if (this.unknownTool) {
      this.emit(this.unknownTool);
    } else if (this.host.cancelledRuns.has(this.request.runId) || this.aborted) {
      this.emit({
        type: "runtime.cancelled",
        runId: this.request.runId,
        reasonCode: "PI_ABORTED",
        occurredAt: this.host.now(),
      });
    } else if (this.toolProgress.blocked) {
      this.emit({
        type: "runtime.failed",
        runId: this.request.runId,
        errorCode: "PI_TOOL_LOOP_DETECTED",
        occurredAt: this.host.now(),
      });
    } else if (!this.failed && this.settled) {
      if (
        this.endedByTool === undefined &&
        this.finalAssistant &&
        (this.finalAssistant.content.some((part) => part.type === "toolCall") ||
          (this.finalAssistant.stopReason !== "stop" &&
            this.finalAssistant.stopReason !== "toolUse"))
      ) {
        this.emit(
          runtimeFailure(
            this.request,
            this.host.now(),
            !this.gaveUpInCircles &&
              this.finalAssistant.stopReason === "length" &&
              (this.finalAssistant.usage?.output ?? MIN_CONTEXT_ANSWER_TOKENS) <
                MIN_CONTEXT_ANSWER_TOKENS
              ? PI_CONTEXT_WINDOW_EXHAUSTED
              : "PI_FINAL_ANSWER_INCOMPLETE",
          ),
        );
        return;
      }
      await this.opening.settled();
      const answered = joinedWords(this.shown.account.answered);
      const text =
        this.endedByTool?.how === "closed"
          ? this.endedByTool.words
          : endsQuietly(this.endedByTool) && this.request.threadId !== null && !answered.trim()
            ? quietAnswer(this.endedByTool.how, this.shown.account.steps.length > 0)
            : answered;
      if (await this.host.dependencies.asksAhead?.madeWay?.(this.request)) {
        if (this.host.ready?.threadId === this.request.threadId) this.host.ready = undefined;
      } else if (
        this.request.threadId !== null &&
        this.timing.inTime &&
        this.choice.startOn === undefined &&
        !this.substitute
      )
        this.host.ready =
          text === PASSED_OVER
            ? this.readyBefore
            : {
                threadId: this.request.threadId,
                request: this.request,
                modelRef: this.request.modelRef,
                projection: withoutLivePicture(this.requestHead.projection),
                systemPrompt: this.requestHead.systemPrompt,
                tools: this.requestHead.head.toolsAdded,
                options: this.openingOptions,
                messages: this.savedMessages,
                resultCapTokens: this.historyPlan.resultCapTokens,
                redactionRuleset: this.requestHead.bundle?.redactionRuleset,
              };
      if (!text.trim()) {
        this.emit(
          this.request.threadId !== null
            ? runtimeFailure(this.request, this.host.now(), "PI_FINAL_ANSWER_EMPTY")
            : {
                type: "runtime.completed",
                runId: this.request.runId,
                output: { kind: "no-answer" },
                occurredAt: this.host.now(),
              },
        );
        return;
      }
      const contentRef = await this.host.dependencies.projection.captureFinalAnswer({
        runId: this.request.runId,
        text: redactMachineSecrets(text),
        dataClassification: this.host.visibleOf(this.request),
      });
      if (this.host.cancelledRuns.has(this.request.runId)) {
        this.emit({
          type: "runtime.cancelled",
          runId: this.request.runId,
          reasonCode: "PI_ABORTED",
          occurredAt: this.host.now(),
        });
        return;
      }
      this.emit({
        type: "runtime.completed",
        runId: this.request.runId,
        output: { kind: "assistant-answer", contentRef },
        occurredAt: this.host.now(),
      });
    } else if (!this.failed) {
      this.emit(runtimeFailure(this.request, this.host.now(), "PI_RUNTIME_DID_NOT_SETTLE"));
    }
  }

  private async fail(error: unknown): Promise<void> {
    await this.eventChain.catch(() => undefined);
    const code =
      error instanceof Error && error.message.startsWith("PI_UNKNOWN_EVENT_TYPE:")
        ? "PI_UNKNOWN_EVENT_TYPE"
        : "PI_RUNTIME_ERROR";
    this.emit(
      this.unknownTool ?? {
        type: "runtime.failed",
        runId: this.request.runId,
        errorCode: code,
        causeCode: failureCause(error),
        occurredAt: this.host.now(),
      },
    );
    this.host.activeSessions.delete(this.request.runId);
  }

  private close(): void {
    this.host.shownAnswers.delete(this.request.runId);
  }
}
