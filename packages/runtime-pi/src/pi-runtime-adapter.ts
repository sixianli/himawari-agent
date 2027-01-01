import type { Api, AssistantMessage, Context, Model } from "@earendil-works/pi-ai";
import type {
  AgentSession,
  AgentSessionEvent,
  ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import {
  type AgentRuntimePort,
  type DataClassification,
  END_CALL_TOOL_NAME,
  isModelVisible,
  joinedWords,
  modelVisibleCeiling,
  OWNER_TELL_TOOL_NAME,
  type PayloadRef,
  REPLY_SKIP_TOOL_NAME,
  type RuntimeCancelReason,
  type RuntimeEvent,
  type RuntimeHistoryReference,
  type RuntimeProjection,
  type RuntimeRequest,
  type RuntimeRoundNote,
  type RuntimeToolDescriptor,
  type RuntimeToolInvocation,
  type RuntimeToolPort,
  storedClassification,
  TOOL_USAGE_WINDOW_DAYS,
  type ToolFailureCode,
  toolResultOutcome,
} from "@himawari-agent/application/runtime-port";
import {
  END_CALL,
  OWNER_TELL,
  OWNER_TELL_WORDS,
  REPLY_SKIP,
  TOOL_RESULT_RECALL,
  TOOL_SEARCH,
  TOOL_SEARCH_LIMIT,
  TOOL_SEARCH_LOADED,
  TOOL_SEARCH_NONE,
  TOOL_SEARCH_QUERY,
} from "@himawari-agent/prompt-catalog";
import { redactMachineSecrets } from "@himawari-agent/sensitive-capture";
import { type AdmittedRequest, admitPiStream } from "./admitted-model-stream.js";
import { AskedAhead, type RoundRequest, type SentenceAhead } from "./ask-ahead.js";
import {
  CACHE_KEEPALIVE_REQUEST_VERSION,
  type CacheKeepaliveRequest,
  type CacheKeepaliveSnapshot,
  cacheKeepaliveDelayMs,
  cacheKeepaliveModelIdentity,
  cacheKeepaliveReplayable,
  cacheKeepaliveSpentMicros,
  cacheRetentionFromReceipt,
  cacheRewriteCostMicros,
  parseCacheKeepaliveRequest,
  RETENTION_WHEN_UNSTATED_MS,
  replayableOptions,
  sameCacheKeepaliveModel,
} from "./cache-keepalive.js";
import {
  aheadCompactionTokens,
  approximateTokens,
  idleCompactionTokens,
  summaryReply,
} from "./compaction-prefix.js";
import { createGovernedPiCodingTools } from "./governed-coding-tools.js";
import { createPiOperationsFromGovernedHostPort } from "./governed-host-operations.js";
import { planIdleCompaction, sentMessages } from "./idle-compaction.js";
import { imageBlock, withoutPassingPictures, withPictureNotes } from "./live-picture.js";
import type { ModelResponse, PiModelBinding } from "./model-binding.js";
import { loggableModelFailure, modelFailureCause, modelFailureCode } from "./model-failures.js";
import { fittedStreamOptions, forwardThrough, withThinkingInCall } from "./model-fallback.js";
import { himawariBuiltinToolText } from "./pi-builtin-tool-text.js";
import { nativeHistoryMessages } from "./pi-native-history.js";
import { PiRound, type PiRoundHost, type ToolReconciliation } from "./pi-round.js";
import {
  type KeptRequest,
  KNOWN_IGNORED_EVENTS,
  type ReadyRound,
  type RunLogPointers,
  type RuntimeTurnId,
  runtimeFailure,
  type ShownAnswer,
} from "./pi-round-state.js";
import type {
  CacheWarmInput,
  CacheWarmOutcome,
  IdleCompactionInput,
  IdleCompactionOutcome,
  PiAgentRuntimeAdapterDependencies,
} from "./pi-runtime-dependencies.js";
import { PI_TOOL_BATCH_VERSION, type SavedPiToolBatch } from "./pi-tool-batch-continuation.js";
import { quotedToolResults } from "./quoted-tool-results.js";
import { compactionSettings, NOTHING_USED } from "./rebuilt-session.js";
import {
  frozenToolText,
  type PiToolDefinitionText,
  requestWithHistory,
  turnPrompt,
} from "./request-head.js";
import { type EndedByTool, type RunRound, SAID_OR_QUIET_DONE } from "./round-messages.js";
import { RuntimeEventQueue } from "./runtime-event-queue.js";
import { withToolActivityParameters } from "./tool-activity.js";
import {
  messageProgress,
  type RuntimeToolCallProgress,
  toolCallProgress,
} from "./tool-call-progress.js";
import { ToolChangeSupport } from "./tool-change-support.js";
import {
  policyBlockedText,
  rejectedBeforeRun,
  safeArguments,
  toolBatchRef,
} from "./tool-outcome.js";
import { residentToolNames, TOOL_SEARCH_TOOL_NAME } from "./tool-residency.js";
import { recallToolResult, TOOL_RESULT_RECALL_TOOL_NAME } from "./tool-result-clearing.js";
import {
  RETIRED_TOOL_CAPABILITY_REF,
  RETIRED_TOOL_REASON,
  TOOL_NOT_LOADED_DETAILS,
} from "./tools-offered.js";
import { UsualFirstReaction } from "./usual-first-reaction.js";
import { webHistoryOf } from "./web-history.js";

export class PiAgentRuntimeAdapter implements AgentRuntimePort {
  readonly #dependencies: PiAgentRuntimeAdapterDependencies;
  readonly #activeSessions = new Map<RuntimeRequest["runId"], AgentSession>();
  readonly #cancelledRuns = new Set<RuntimeRequest["runId"]>();
  #handoverRequested = false;
  readonly #rounds = new Map<RuntimeRequest["runId"], RunRound>();
  readonly #runsCancelledForGood = new Set<RuntimeRequest["runId"]>();
  readonly #toolChangeSupport = new ToolChangeSupport();
  readonly #shownAnswers = new Map<RuntimeRequest["runId"], ShownAnswer>();
  readonly #historyWrites = new Map<
    RuntimeRequest["runId"],
    Promise<RuntimeHistoryReference | undefined>
  >();

  readonly #keptRetention = new Map<string, number>();
  readonly #threadsAtWork = new Map<string, number>();
  readonly #askedAhead: AskedAhead<PiModelBinding, ModelResponse>;
  readonly #usualFirstReaction = new UsualFirstReaction();
  #ready: ReadyRound | undefined;

  constructor(dependencies: PiAgentRuntimeAdapterDependencies) {
    this.#dependencies = dependencies;
    this.#askedAhead = new AskedAhead({
      now: () => performance.now(),
      settled: (runId, outcome) => dependencies.asksAhead?.onSettled?.(runId, outcome),
    });
  }

  askAhead(sentence: SentenceAhead): { readonly after: readonly unknown[] } | undefined {
    this.#askedAhead.drop();
    const ready = this.#ready;
    if (
      !this.#dependencies.asksAhead ||
      ready?.threadId !== sentence.threadId ||
      this.#threadsAtWork.has(sentence.threadId)
    )
      return undefined;
    this.#askedAhead.begin(sentence.runId, (signal) =>
      this.#askBeforeTheRun(ready, sentence, signal),
    );
    return { after: ready.messages };
  }

  dropAhead(): void {
    this.#askedAhead.drop();
  }

  async #askBeforeTheRun(ready: ReadyRound, sentence: SentenceAhead, signal: AbortSignal) {
    const { asksAhead, answersInTime, modelFallback, models } = this.#dependencies;
    if (!asksAhead) return undefined;
    const fastRef = answersInTime?.inCalls?.firstRoute(ready.modelRef);
    const [chosen, target] = await Promise.all([
      models.resolve(ready.modelRef),
      models.resolve(fastRef ?? ready.modelRef),
    ]);
    if ((await modelFallback?.unavailable(target.descriptor?.ref ?? ready.modelRef)) !== undefined)
      return undefined;
    const saved = nativeHistoryMessages(ready.messages);
    const { images: _images, ...prompt } = ready.projection.prompt;
    const livePicture =
      sentence.livePicture && chosen.model.input.includes("image")
        ? sentence.livePicture
        : undefined;
    const { nativeHistory } = ready.projection;
    const turn = turnPrompt(
      {
        ...ready.projection,
        nativeHistory: { ...nativeHistory, messages: ready.messages } as NonNullable<
          RuntimeProjection["nativeHistory"]
        >,
        prompt: {
          ...prompt,
          id: sentence.messageId,
          content: sentence.words,
          occurredAt: sentence.occurredAt,
          ...(livePicture ? { livePicture } : {}),
        },
      },
      this.#dependencies.timeZone,
      ready.systemPrompt,
    );
    const request: RoundRequest = {
      modelRef: ready.modelRef,
      context: {
        systemPrompt: ready.systemPrompt,
        ...(ready.tools ? { tools: ready.tools } : {}),
        messages: [
          ...sentMessages(saved, ready.resultCapTokens),
          {
            role: "user",
            content: [
              { type: "text", text: turn },
              ...(livePicture ? [imageBlock(livePicture)] : []),
            ],
            timestamp: Date.parse(sentence.occurredAt),
          },
        ],
      },
      options: withThinkingInCall(chosen.model, ready.options),
      redactionRuleset: ready.redactionRuleset,
    };
    const runId = sentence.runId as RuntimeRequest["runId"];
    const { ownerId, agentId, threadId } = ready.request;
    const { executionLease, admission } = asksAhead.admission({
      ownerId,
      agentId,
      runId,
      threadId,
    });
    const asked: RuntimeRequest = {
      ...ready.request,
      runId,
      executionLease,
      dataClassification: this.#visibleOf(ready.request),
    };
    let response: ModelResponse | undefined;
    const stream = await admitPiStream(
      asked,
      target,
      admission,
      target.model,
      request.context,
      { ...fittedStreamOptions(target.model, request.options), signal },
      1,
      this.#toolChangeSupport.forward(forwardThrough(target)),
      () => "asked-ahead:1",
      this.#dependencies.egress,
      this.#dependencies.onModelAdmissionFailed,
      this.#dependencies.usage,
      ready.redactionRuleset,
      "chat",
      (answered, heard) => {
        response = heard;
        this.#dependencies.onModelResponse?.(answered, heard);
      },
      () => signal.aborted,
      "settle_estimate",
      () => undefined,
    );
    return { request, target, stream, response: () => response };
  }

  #threadAtWork(threadId: RuntimeRequest["threadId"]): () => void {
    if (threadId === null) return () => undefined;
    const working = this.#threadsAtWork;
    working.set(threadId, (working.get(threadId) ?? 0) + 1);
    return () => {
      const left = (working.get(threadId) ?? 1) - 1;
      if (left > 0) working.set(threadId, left);
      else working.delete(threadId);
    };
  }

  #keptSnapshot(
    threadId: string,
    kept: KeptRequest,
    redactionRuleset: number | null,
  ): CacheKeepaliveSnapshot | undefined {
    const { binding } = kept;
    if (binding.descriptor === undefined) return undefined;
    const stated = cacheRetentionFromReceipt(kept.usage, this.#keptRetention.get(threadId));
    if (stated !== undefined) this.#keptRetention.set(threadId, stated);
    const retentionMs = stated ?? RETENTION_WHEN_UNSTATED_MS;
    const keepWarm = stated !== undefined && cacheKeepaliveReplayable(binding.model, kept.options);
    const delayMs = cacheKeepaliveDelayMs(retentionMs);
    const promptTokens = kept.usage.input + kept.usage.cacheRead + kept.usage.cacheWrite;
    if (delayMs === undefined || promptTokens < 1) return undefined;
    return {
      modelRef: binding.descriptor.ref,
      provider: binding.descriptor.provider,
      model: binding.descriptor.model,
      retentionMs,
      promptTokens,
      sentAt: kept.sentAt,
      nextAt: new Date(Date.parse(kept.sentAt) + delayMs).toISOString(),
      rewriteCostMicros: cacheRewriteCostMicros(binding.model, promptTokens, retentionMs),
      compactAhead:
        promptTokens >= (aheadCompactionTokens(binding.model.contextWindow) ?? Infinity),
      request: {
        version: CACHE_KEEPALIVE_REQUEST_VERSION,
        model: cacheKeepaliveModelIdentity(binding.model),
        context: JSON.parse(
          JSON.stringify({
            ...kept.context,
            messages: withoutPassingPictures(kept.context.messages),
          }),
        ) as Context,
        options: replayableOptions(kept.options),
        redactionRuleset,
        keepWarm,
      },
    };
  }

  async #rememberKeptRequest(
    request: RuntimeRequest,
    kept: KeptRequest,
    redactionRuleset: number | undefined,
  ): Promise<void> {
    const keepalive = this.#dependencies.cacheKeepalive;
    if (keepalive === undefined || request.threadId === null) return;
    const snapshot = this.#keptSnapshot(request.threadId, kept, redactionRuleset ?? null);
    if (snapshot === undefined) return;
    try {
      await keepalive.remember(request, snapshot);
    } catch (error) {
      keepalive.onFailure(error);
    }
  }

  async #keptBinding(
    input: CacheWarmInput,
    request: CacheKeepaliveRequest,
  ): Promise<PiModelBinding | undefined> {
    const binding = await this.#dependencies.models.resolve(input.modelRef);
    return binding.descriptor?.ref === input.modelRef &&
      sameCacheKeepaliveModel(request.model, binding.model)
      ? binding
      : undefined;
  }

  async #sendWhileIdle(
    input: CacheWarmInput,
    binding: PiModelBinding,
    request: CacheKeepaliveRequest,
    purpose: "compaction" | "cache-keepalive",
  ): Promise<AssistantMessage> {
    const admitted: AdmittedRequest = {
      ownerId: input.ownerId,
      agentId: input.agentId,
      runId: input.runId,
      executionLease: input.executionLease,
      threadId: input.threadId,
      dataClassification: input.dataClassification,
    };
    const stream = await admitPiStream(
      admitted,
      binding,
      input.admission,
      binding.model,
      request.context,
      {
        ...request.options,
        ...(purpose === "cache-keepalive" ? { maxTokens: 1 } : {}),
        ...(input.signal ? { signal: input.signal } : {}),
      },
      1,
      this.#toolChangeSupport.forward((model, context, options) =>
        binding.modelRuntime.streamSimple(model, context, options),
      ),
      () => `${purpose}:1`,
      this.#dependencies.egress,
      undefined,
      this.#dependencies.usage,
      request.redactionRuleset ?? undefined,
      purpose,
      this.#dependencies.onModelResponse,
      () => input.signal?.aborted ?? false,
      "leave_unknown",
      () => undefined,
    );
    return stream.result();
  }

  async warmCache(input: CacheWarmInput): Promise<CacheWarmOutcome> {
    const request = parseCacheKeepaliveRequest(input.request);
    const binding = await this.#keptBinding(input, request);
    if (binding === undefined) return { outcome: "stop", reason: "model_changed" };
    if (!cacheKeepaliveReplayable(binding.model, request.options))
      return { outcome: "stop", reason: "cannot_replay" };
    const message = await this.#sendWhileIdle(input, binding, request, "cache-keepalive");
    if (message.stopReason === "error" || message.stopReason === "aborted")
      return { outcome: "stop", reason: "failed" };
    const costMicros = cacheKeepaliveSpentMicros(binding.model, message.usage);
    if (message.usage.cacheRead < 1 || message.usage.cacheWrite > 0)
      return { outcome: "stop", reason: "not_read_from_cache", costMicros };
    return { outcome: "warmed", costMicros };
  }

  async compactWhileIdle(input: IdleCompactionInput): Promise<IdleCompactionOutcome> {
    const request = parseCacheKeepaliveRequest(input.request);
    const binding = await this.#keptBinding(input, request);
    if (binding === undefined) return { outcome: "not_needed" };
    const plan = planIdleCompaction({
      ahead: input.ahead ?? false,
      lastRequest: request.context,
      history: input.history,
      promptTokens: input.promptTokens,
      keepRecentTokens: compactionSettings(binding.model).getCompactionKeepRecentTokens(
        binding.model,
      ),
      contextWindow: binding.model.contextWindow,
      maxTokens: request.options.maxTokens ?? binding.model.maxTokens,
      cwd: this.#dependencies.cwd,
    });
    if (plan === undefined) return { outcome: "not_needed" };
    const compacted = (
      summary: string,
      usage: AssistantMessage["usage"],
    ): IdleCompactionOutcome => ({
      outcome: "compacted",
      messages: plan.compacted(summary, usage),
      messagesLater: (history) => plan.compactedLater(summary, usage, history),
    });
    const record = await this.#dependencies.summaryFromRecord?.(input.threadId);
    if (record !== undefined) return compacted(record, NOTHING_USED);
    const reply = await this.#sendWhileIdle(
      input,
      binding,
      { ...request, context: plan.summaryRequest },
      "compaction",
    );
    if (input.signal?.aborted) return { outcome: "abandoned" };
    const outcome = summaryReply(reply);
    if ("failure" in outcome)
      return { outcome: "failed", reason: loggableModelFailure(outcome.failure) };
    if (this.#ready?.threadId === input.threadId) this.#ready = undefined;
    return compacted(outcome.summary, reply.usage);
  }

  async cacheAfterCompaction(
    input: CacheWarmInput & { readonly history: readonly unknown[] },
  ): Promise<CacheKeepaliveSnapshot | undefined> {
    const request = parseCacheKeepaliveRequest(input.request);
    const binding = await this.#keptBinding(input, request);
    if (binding === undefined) return undefined;
    const context = requestWithHistory(binding.model, request.context, input.history);
    const sentAt = this.now();
    const message = await this.#sendWhileIdle(
      input,
      binding,
      { ...request, context },
      "cache-keepalive",
    );
    if (message.stopReason === "error" || message.stopReason === "aborted") return undefined;
    return this.#keptSnapshot(
      input.threadId,
      { binding, context, options: request.options, usage: message.usage, sentAt },
      request.redactionRuleset,
    );
  }

  async *run(request: RuntimeRequest): AsyncIterable<RuntimeEvent> {
    const turnEnded = this.#dependencies.cacheKeepalive?.turnStarted(request);
    const threadLeft = this.#threadAtWork(request.threadId);
    const queue = new RuntimeEventQueue();
    this.#rounds.set(request.runId, { activeAt: performance.now(), repliesAfterRefusal: 0 });
    const producer = this.produce(request, (event) => queue.push(event)).finally(() =>
      queue.close(),
    );
    try {
      for await (const event of queue) {
        await this.#dependencies.onRunEvent?.(event);
        yield event;
      }
      await producer;
    } finally {
      queue.close();
      if (this.#activeSessions.has(request.runId))
        await this.cancel(request.runId, "execution_interrupted");
      await producer.catch(() => undefined);
      this.#cancelledRuns.delete(request.runId);
      this.#runsCancelledForGood.delete(request.runId);
      this.#rounds.delete(request.runId);
      if (this.#askedAhead.has(request.runId)) this.#askedAhead.drop();
      threadLeft();
      turnEnded?.();
    }
  }

  async #continuationHistory(batch: SavedPiToolBatch): Promise<readonly unknown[] | undefined> {
    if (batch?.version !== PI_TOOL_BATCH_VERSION) return undefined;
    const loadHistory = this.#dependencies.projection.loadHistory;
    if (!loadHistory) throw new Error("RUNTIME_CONTINUATION_STORAGE_UNAVAILABLE");
    const state = await loadHistory.call(
      this.#dependencies.projection,
      batch.history,
      modelVisibleCeiling(),
    );
    this.#assertModelVisible(batch.history.dataClassification);
    return state.messages;
  }

  #visibleOf(request: RuntimeRequest): DataClassification {
    return storedClassification(request.dataClassification);
  }

  #assertModelVisible(classification: DataClassification): void {
    if (!isModelVisible(classification)) throw new TypeError("RUNTIME_CONTENT_NOT_MODEL_VISIBLE");
  }

  pauseForHandover(): void {
    this.#handoverRequested = true;
  }

  idleMs(runId: RuntimeRequest["runId"]): number | undefined {
    const round = this.#rounds.get(runId);
    return round && performance.now() - round.activeAt;
  }

  noteRound(runId: RuntimeRequest["runId"], note: RuntimeRoundNote): void {
    const round = this.#rounds.get(runId);
    if (!round) return;
    round.note = note;
    if (note.refuseTools !== undefined) round.refuseTools ??= note.refuseTools;
  }

  async captureStoppedAnswer(runId: RuntimeRequest["runId"]): Promise<PayloadRef | null> {
    const shown = this.#shownAnswers.get(runId);
    const capture = this.#dependencies.projection.captureStoppedAnswer;
    if (!shown || !capture) return null;
    const { said } = shown.account;
    const { writing } = shown;
    const text = joinedWords(
      writing?.text.trim() && !said.some(({ timestamp }) => timestamp === writing.timestamp)
        ? [...said, writing]
        : said,
    );
    if (!text.trim()) return null;
    return capture.call(this.#dependencies.projection, {
      runId,
      text: redactMachineSecrets(text),
      dataClassification: this.#visibleOf(shown.request),
    });
  }

  async cancel(runId: RuntimeRequest["runId"], reason: RuntimeCancelReason): Promise<void> {
    this.#cancelledRuns.add(runId);
    if (reason === "run_cancelled") this.#runsCancelledForGood.add(runId);
    const session = this.#activeSessions.get(runId);
    if (session) await session.abort();
    await this.#historyWrites.get(runId);
  }

  async #continueForSteeredNotices(
    session: AgentSession,
    canContinue: () => boolean,
    settle: () => Promise<void>,
  ): Promise<void> {
    const { tools } = this.#dependencies;
    if (!tools.subscribeBackground && !tools.subscribeSteer && !tools.followStepEnds) return;
    while (canContinue() && session.agent.hasQueuedMessages()) {
      await session.agent.continue();
      await session.waitForIdle();
      if (!session.agent.hasQueuedMessages()) await settle();
    }
  }

  #roundHost(): PiRoundHost {
    const adapter = this;
    return {
      dependencies: this.#dependencies,
      activeSessions: this.#activeSessions,
      cancelledRuns: this.#cancelledRuns,
      get handoverRequested() {
        return adapter.#handoverRequested;
      },
      rounds: this.#rounds,
      runsCancelledForGood: this.#runsCancelledForGood,
      toolChangeSupport: this.#toolChangeSupport,
      shownAnswers: this.#shownAnswers,
      historyWrites: this.#historyWrites,
      askedAhead: this.#askedAhead,
      usualFirstReaction: this.#usualFirstReaction,
      get ready() {
        return adapter.#ready;
      },
      set ready(value) {
        adapter.#ready = value;
      },
      rememberKeptRequest: (request, kept, redactionRuleset) =>
        this.#rememberKeptRequest(request, kept, redactionRuleset),
      continuationHistory: (batch) => this.#continuationHistory(batch),
      visibleOf: (request) => this.#visibleOf(request),
      assertModelVisible: (classification) => this.#assertModelVisible(classification),
      continueForSteeredNotices: (session, canContinue, settle) =>
        this.#continueForSteeredNotices(session, canContinue, settle),
      toolDefinition: (descriptor) => this.toolDefinition(descriptor),
      residentToolNames: (request, model, descriptors, definitions) =>
        this.#residentToolNames(request, model, descriptors, definitions),
      createTool: (request, descriptor, definition, reconciliation) =>
        this.createTool(request, descriptor, definition, reconciliation),
      reportToolCallProgress: (request, event, shown, remember) =>
        this.#reportToolCallProgress(request, event, shown, remember),
      mapEvent: (
        request,
        event,
        descriptors,
        nextTurnIndex,
        currentTurnIndex,
        nextMessageSequence,
        takeServedModel,
        answered,
        now,
        runLog,
        historyWrite,
        notLoaded,
      ) =>
        this.mapEvent(
          request,
          event,
          descriptors,
          nextTurnIndex,
          currentTurnIndex,
          nextMessageSequence,
          takeServedModel,
          answered,
          now,
          runLog,
          historyWrite,
          notLoaded,
        ),
      measure: (runId, name, work) => this.#measure(runId, name, work),
      now: () => this.now(),
    };
  }

  private async produce(
    request: RuntimeRequest,
    deliver: (event: RuntimeEvent) => Promise<void>,
  ): Promise<void> {
    const readyBefore = this.#ready?.threadId === request.threadId ? this.#ready : undefined;
    if (readyBefore) this.#ready = undefined;
    if (this.#cancelledRuns.has(request.runId)) {
      deliver({
        type: "runtime.cancelled",
        runId: request.runId,
        reasonCode: "RUNTIME_CANCELLED",
        occurredAt: this.now(),
      });
      return;
    }
    await new PiRound(this.#roundHost(), request, deliver, readyBefore).run();
  }

  private toolDefinition(descriptor: RuntimeToolDescriptor): PiToolDefinitionText {
    const unavailable = async (): Promise<never> => {
      throw new Error("PI_AGENT_SERVICE_FILE_IO_FORBIDDEN");
    };
    if (descriptor.definition === "builtin-read" || descriptor.definition === "builtin-coding") {
      const [builtin] = createGovernedPiCodingTools({
        cwd: this.#dependencies.cwd,
        enabled: [descriptor.name],
        operations: {
          ...createPiOperationsFromGovernedHostPort({
            access: unavailable,
            readFile: unavailable,
            writeFile: unavailable,
            makeDirectory: unavailable,
            executeCommand: unavailable,
          }),
          find: { exists: unavailable, glob: unavailable },
          grep: { isDirectory: unavailable, readFile: unavailable },
          ls: { exists: unavailable, stat: unavailable, readdir: unavailable },
        },
      });
      if (!builtin) throw new Error("PI_READ_DEFINITION_MISSING");
      const text = himawariBuiltinToolText(builtin, {
        toolsRunInComputer: this.#dependencies.toolsRunInComputer === true,
      });
      return {
        name: builtin.name,
        label: builtin.label,
        description: text.description,
        parameters: withToolActivityParameters(text.parameters),
        ...(builtin.promptSnippet === undefined ? {} : { promptSnippet: builtin.promptSnippet }),
        ...(text.promptGuidelines === undefined
          ? {}
          : { promptGuidelines: [...text.promptGuidelines] }),
        ...(builtin.constrainedSampling === undefined
          ? {}
          : { constrainedSampling: builtin.constrainedSampling }),
      };
    }
    if (descriptor.definition === "tool-search")
      return {
        name: TOOL_SEARCH_TOOL_NAME,
        label: TOOL_SEARCH_TOOL_NAME,
        description: TOOL_SEARCH.text,
        parameters: {
          type: "object",
          properties: {
            query: {
              type: "string",
              minLength: 1,
              maxLength: 200,
              description: TOOL_SEARCH_QUERY.text,
            },
            limit: {
              type: "integer",
              minimum: 1,
              maximum: 20,
              description: TOOL_SEARCH_LIMIT.text,
            },
          },
          required: ["query"],
          additionalProperties: false,
        } as unknown as ToolDefinition["parameters"],
      };
    if (descriptor.definition === "owner-tell")
      return {
        name: OWNER_TELL_TOOL_NAME,
        label: OWNER_TELL_TOOL_NAME,
        description: OWNER_TELL.text,
        parameters: {
          type: "object",
          properties: {
            text: { type: "string", minLength: 1, description: OWNER_TELL_WORDS.text },
          },
          required: ["text"],
          additionalProperties: false,
        } as unknown as ToolDefinition["parameters"],
      };
    if (descriptor.definition === "reply-skip" || descriptor.definition === "end-call")
      return {
        name: descriptor.name,
        label: descriptor.name,
        description: descriptor.definition === "end-call" ? END_CALL.text : REPLY_SKIP.text,
        parameters: {
          type: "object",
          properties: {},
          additionalProperties: false,
        } as unknown as ToolDefinition["parameters"],
      };
    if (descriptor.definition === "tool-result-recall")
      return {
        name: TOOL_RESULT_RECALL_TOOL_NAME,
        label: TOOL_RESULT_RECALL_TOOL_NAME,
        description: TOOL_RESULT_RECALL.text,
        parameters: withToolActivityParameters({
          type: "object",
          properties: {
            toolCallId: { type: "string", minLength: 1, maxLength: 256 },
            segment: { type: "integer", minimum: 1 },
          },
          required: ["toolCallId"],
          additionalProperties: false,
        } as unknown as ToolDefinition["parameters"]),
      };
    return {
      name: descriptor.name,
      label: descriptor.name,
      description: "description" in descriptor ? descriptor.description : "",
      ...("promptGuidelines" in descriptor && descriptor.promptGuidelines
        ? { promptGuidelines: [...descriptor.promptGuidelines] }
        : {}),
      parameters: withToolActivityParameters(descriptor.parameters as ToolDefinition["parameters"]),
    };
  }

  async #residentToolNames(
    request: RuntimeRequest,
    model: Model<Api>,
    descriptors: readonly RuntimeToolDescriptor[],
    definitions: readonly PiToolDefinitionText[],
  ): Promise<Set<string> | undefined> {
    const store = this.#dependencies.usage?.store;
    if (
      !store?.toolUsageStats ||
      !descriptors.some(({ definition }) => definition === "tool-search")
    )
      return undefined;
    const since = new Date(
      Date.parse(this.now()) - TOOL_USAGE_WINDOW_DAYS * 24 * 60 * 60 * 1000,
    ).toISOString();
    const [usage, appendOutcomes, calledRecently = []] = await Promise.all([
      store.toolUsageStats({
        ownerId: request.ownerId,
        agentId: request.agentId,
        since,
      }),
      store.toolAppendOutcomes?.({
        ownerId: request.ownerId,
        agentId: request.agentId,
        since,
        provider: model.provider,
        model: model.id,
        searchTool: TOOL_SEARCH_TOOL_NAME,
      }),
      request.threadId === null
        ? undefined
        : store.toolsCalledSinceEarlierCompaction?.({
            ownerId: request.ownerId,
            agentId: request.agentId,
            threadId: request.threadId,
          }),
    ]);
    if (appendOutcomes) this.#toolChangeSupport.learnFromUsage(model, appendOutcomes);
    const always = new Set(
      descriptors
        .filter((descriptor) => "alwaysResident" in descriptor && descriptor.alwaysResident)
        .map(({ name }) => name),
    );
    const usedEveryRun = new Set(
      descriptors
        .filter((descriptor) => "usedEveryRun" in descriptor && descriptor.usedEveryRun)
        .map(({ name }) => name),
    );
    const offered = new Set(definitions.map(({ name }) => name));
    const resident = residentToolNames({
      tools: definitions
        .filter(({ name }) => name !== TOOL_SEARCH_TOOL_NAME)
        .map((definition) => ({
          name: definition.name,
          tokens: approximateTokens(JSON.stringify(frozenToolText(definition))),
          always: always.has(definition.name),
          ...(usedEveryRun.has(definition.name) ? { usedEveryRun: true as const } : {}),
        })),
      stats: usage,
      cost: model.cost,
      appendable: this.#toolChangeSupport.appendable(model),
      compactionTrigger: idleCompactionTokens(model.contextWindow) ?? 0,
    });
    for (const name of calledRecently) if (offered.has(name)) resident.add(name);
    if (definitions.some(({ name }) => name !== TOOL_SEARCH_TOOL_NAME && !resident.has(name)))
      resident.add(TOOL_SEARCH_TOOL_NAME);
    for (const name of [OWNER_TELL_TOOL_NAME, REPLY_SKIP_TOOL_NAME, END_CALL_TOOL_NAME])
      if (offered.has(name)) resident.add(name);
    return resident;
  }

  private createTool(
    request: RuntimeRequest,
    descriptor: RuntimeToolDescriptor,
    definition: PiToolDefinitionText,
    reconciliation: ToolReconciliation,
  ): ToolDefinition {
    const parallel = "executionMode" in descriptor && descriptor.executionMode === "parallel";
    if (
      parallel &&
      descriptor.definition === "builtin-coding" &&
      !["read", "ls", "find", "grep"].includes(descriptor.name)
    )
      throw new TypeError("RUNTIME_TOOL_EXECUTION_MODE_INVALID");
    const executeTool: ToolDefinition["execute"] = async (toolCallId, parameters, signal) => {
      await this.#measure(
        request.runId,
        "tool.history_wait",
        async () => await this.#historyWrites.get(request.runId),
      );
      signal?.throwIfAborted();
      reconciliation.assertKnown(toolCallId);
      const completed = reconciliation.completedResult(toolCallId);
      if (completed)
        return {
          content: completed.content,
          details: completed.details,
          isError: completed.isError,
        };
      const messages = this.#activeSessions.get(request.runId)?.messages ?? [];
      const quotedFrom =
        "quoteArgument" in descriptor && descriptor.quoteArgument !== undefined
          ? quotedToolResults(
              messages,
              (parameters as Record<string, unknown>)[descriptor.quoteArgument],
            )
          : [];
      let invocation: RuntimeToolInvocation = {
        ...(quotedFrom.length > 0 ? { quotedFrom } : {}),
        toolBatchRef: toolBatchRef(messages, toolCallId),
        runId: request.runId,
        context: {
          threadId: request.threadId,
          modelRef: request.modelRef,
          executionLease: request.executionLease,
          ...(request.continuationRef ? { continuationRef: request.continuationRef } : {}),
        },
        toolCallId,
        ...(request.stepLimitMs === undefined
          ? request.executionDeadlineAt === undefined
            ? {}
            : { executionDeadlineAt: request.executionDeadlineAt }
          : {
              executionDeadlineAt: new Date(
                Date.parse(this.now()) + request.stepLimitMs,
              ).toISOString(),
            }),
        capabilityRef: descriptor.capabilityRef,
        ...(descriptor.definition === "reply-skip"
          ? { ownerAnswered: reconciliation.ownerAnswered() }
          : {}),
        arguments: safeArguments(parameters),
        dataClassification: request.dataClassification,
      };
      let result: Awaited<ReturnType<RuntimeToolPort["execute"]>>;
      const decision =
        descriptor.capabilityRef === RETIRED_TOOL_CAPABILITY_REF
          ? {
              allowed: false,
              permissionDecisionRef: `${RETIRED_TOOL_REASON}:${toolCallId}`,
              reasonCode: RETIRED_TOOL_REASON,
              errorCode: RETIRED_TOOL_REASON,
            }
          : await this.#dependencies.tools.preflight(invocation);
      signal?.throwIfAborted();
      if (!decision.allowed) {
        return {
          content: [{ type: "text", text: policyBlockedText(decision.reasonCode) }],
          details: {
            permissionDecisionRef: decision.permissionDecisionRef,
            reasonCode: decision.reasonCode,
            errorCode: decision.errorCode,
            productOutcome: "failed",
            dispatchState: "not_sent",
            refused: true,
          },
          isError: true,
        };
      }
      if (descriptor.definition === "tool-search") {
        const input = parameters as { readonly query: string; readonly limit?: number };
        const loaded = (await reconciliation.searchTools?.(toolCallId, input, signal)) ?? [];
        return {
          content: [
            {
              type: "text",
              text:
                loaded.length === 0
                  ? TOOL_SEARCH_NONE.text
                  : [
                      TOOL_SEARCH_LOADED.text,
                      ...loaded.map(
                        (name) => `- ${name}: ${reconciliation.purposeOf?.(name) ?? ""}`,
                      ),
                    ].join("\n"),
            },
          ],
          details: {
            productOutcome: "succeeded",
            dispatchState: "accepted",
            productRunId: request.runId,
            resultRef: null,
            errorCode: null,
            externalActionId: null,
            loaded: [...loaded],
          },
          isError: false,
        };
      }
      if (descriptor.definition === "reply-skip") reconciliation.close({ how: "skipped" });
      if (descriptor.definition === "end-call") {
        reconciliation.close({ how: "hung_up" });
        this.#dependencies.calls?.hangUp(request.runId);
      }
      if (
        descriptor.definition === "owner-tell" ||
        descriptor.definition === "reply-skip" ||
        descriptor.definition === "end-call"
      )
        return {
          content: [{ type: "text", text: SAID_OR_QUIET_DONE[descriptor.definition] }],
          details: {
            productOutcome: "succeeded",
            dispatchState: "accepted",
            productRunId: request.runId,
            resultRef: null,
            errorCode: null,
            externalActionId: null,
          },
          isError: false,
          ...(descriptor.definition === "owner-tell" ? {} : { terminate: true }),
        };
      if (descriptor.definition === "tool-result-recall") {
        const recalled = recallToolResult(
          this.#activeSessions.get(request.runId)?.messages ?? [],
          (parameters as Record<string, unknown>)["toolCallId"],
          (parameters as Record<string, unknown>)["segment"],
          reconciliation.resultCapTokens,
        );
        return {
          content: recalled.content,
          details: {
            productOutcome: recalled.found ? "succeeded" : "failed",
            dispatchState: "accepted",
            productRunId: request.runId,
            resultRef: null,
            errorCode: (recalled.found
              ? null
              : "TOOL_RESULT_RECALL_NOT_FOUND") satisfies ToolFailureCode | null,
            externalActionId: null,
          },
          isError: !recalled.found,
        };
      }
      reconciliation.assertKnown(toolCallId);
      let continuationRef: string | undefined;
      try {
        continuationRef = await reconciliation.checkpoint(invocation);
        if (continuationRef && invocation.context)
          invocation = { ...invocation, context: { ...invocation.context, continuationRef } };
      } catch {
        return {
          content: [{ type: "text", text: "工具未执行：无法保存恢复记录。" }],
          details: {
            productOutcome: "failed",
            dispatchState: "not_sent",
            errorCode: "RUNTIME_TOOL_CHECKPOINT_FAILED" satisfies ToolFailureCode,
          },
          isError: true,
        };
      }
      if (continuationRef && (await reconciliation.pauseForHandover(invocation)))
        throw new Error("RUNTIME_TOOL_SUSPENDED");
      signal?.throwIfAborted();
      try {
        const tellFirst = reconciliation.mustTellFirst();
        const { webTools } = reconciliation;
        const webHistory = webTools
          ? webHistoryOf(() => this.#activeSessions.get(request.runId)?.messages ?? [], webTools)
          : undefined;
        result = await this.#dependencies.tools.execute(
          invocation,
          ...(signal || tellFirst || webHistory
            ? [
                {
                  ...(signal ? { signal } : {}),
                  ...(tellFirst ? { tellFirst } : {}),
                  ...(webHistory ? { webHistory } : {}),
                },
              ]
            : []),
        );
      } catch {
        result = {
          outcome: "result_unknown",
          dispatchState: "possibly_sent",
          resultRef: null,
          errorCode: "RUNTIME_TOOL_EXECUTION_UNRESOLVED",
          externalActionId: null,
          modelContent: "Tool execution needs reconciliation before continuing.",
        };
      }
      if (result.outcome === "awaiting_approval") {
        try {
          await reconciliation.suspend(invocation, result.approval);
        } catch {
          reconciliation.unknown(invocation, result);
        }
        throw new Error("RUNTIME_TOOL_SUSPENDED");
      }
      if (result.outcome === "result_unknown") reconciliation.unknown(invocation, result);
      const ending: EndedByTool | undefined =
        result.closingWords !== undefined
          ? { how: "closed", words: result.closingWords }
          : result.answerDone && reconciliation.answersWith(toolCallId)
            ? { how: "answered" }
            : undefined;
      if (ending) reconciliation.close(ending);
      if (result.contentClassification) this.#assertModelVisible(result.contentClassification);
      return {
        content: [
          { type: "text", text: withPictureNotes(result.modelContent, result.modelImages ?? []) },
          ...(result.modelImages ?? []).map(imageBlock),
        ],
        details: {
          ...(result.executionTiming ? { executionTiming: result.executionTiming } : {}),
          productOutcome: result.outcome,
          ...(result.refused ? { refused: true } : {}),
          ...(result.dispatchState ? { dispatchState: result.dispatchState } : {}),
          productRunId: request.runId,
          ...(result.displayImageRef ? { displayImageRef: result.displayImageRef } : {}),
          resultRef: result.resultRef,
          errorCode: result.errorCode,
          externalActionId: result.externalActionId,
        },
        isError: result.outcome !== "succeeded",
        ...(ending ? { terminate: true } : {}),
      };
    };
    return {
      ...definition,
      ...(reconciliation.deferred ? { exposure: "deferred" as const } : {}),
      executionMode: parallel ? "parallel" : "sequential",
      execute: async (toolCallId, parameters, signal, onUpdate, context) => {
        reconciliation.begin(toolCallId, parallel);
        try {
          return await executeTool(toolCallId, parameters, signal, onUpdate, context);
        } finally {
          reconciliation.settle(toolCallId);
        }
      },
    };
  }

  async #historyMessageRef(
    write: Promise<RuntimeHistoryReference | undefined> | undefined,
  ): Promise<PayloadRef | undefined> {
    const head = await write?.catch(() => undefined);
    if (!head || !("segmentId" in head) || head.length === 0) return undefined;
    return this.#dependencies.projection.historyMessageRef?.(head);
  }

  #reportToolCallProgress(
    request: RuntimeRequest,
    event: Extract<AgentSessionEvent, { type: "message_update" | "message_end" }>,
    shown: string,
    remember: (shown: string) => void,
  ): void {
    const report = this.#dependencies.onToolCallProgress;
    if (!report || event.message.role !== "assistant") return;
    const progress: RuntimeToolCallProgress =
      event.type === "message_end"
        ? { timestamp: event.message.timestamp, calls: [] }
        : toolCallProgress(event.message);
    if (progress.calls.length === 0 && shown === "" && event.type !== "message_end") return;
    const key =
      progress.calls.length === 0
        ? ""
        : JSON.stringify({
            timestamp: progress.timestamp,
            calls: progress.calls.map(({ content: _content, ...call }) => call),
          });
    if (key === shown && event.type !== "message_end") return;
    remember(key);
    try {
      report(request, progress);
    } catch {}
  }

  private async mapEvent(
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
  ): Promise<{
    readonly events: readonly RuntimeEvent[];
    readonly settled: boolean;
    readonly failed: boolean;
    readonly aborted: boolean;
  }> {
    const mapped: RuntimeEvent[] = [];
    switch (event.type) {
      case "agent_start":
        mapped.push({
          type: "runtime.model_started",
          runId: request.runId,
          modelRef: request.modelRef,
          thinkingLevel: request.thinkingLevel ?? "off",
          occurredAt: now,
        });
        break;
      case "agent_settled":
        return { events: mapped, settled: true, failed: false, aborted: false };
      case "turn_start":
        mapped.push({
          type: "runtime.turn_started",
          runId: request.runId,
          turnIndex: nextTurnIndex(),
          occurredAt: now,
        });
        break;
      case "turn_end":
        mapped.push({
          type: "runtime.turn_completed",
          runId: request.runId,
          turnId: this.turnId(request, currentTurnIndex()),
          occurredAt: now,
        });
        break;
      case "message_start":
      case "message_update":
      case "message_end": {
        const role = event.message.role;
        const ended = event.type === "message_end";
        const servedModel = ended && role === "assistant" ? takeServedModel() : undefined;
        const entryRef =
          ended && (role === "assistant" || role === "toolResult")
            ? await this.#historyMessageRef(historyWrite)
            : undefined;
        if (role === "assistant" && ended) runLog.assistantRef = entryRef;
        const toolCallId =
          role === "toolResult"
            ? (event.message as { readonly toolCallId?: unknown }).toolCallId
            : undefined;
        const toolEndedAt =
          typeof toolCallId === "string" ? runLog.toolEndedAt.get(toolCallId) : undefined;
        if (typeof toolCallId === "string" && ended) runLog.toolEndedAt.delete(toolCallId);
        mapped.push({
          type: "runtime.message",
          runId: request.runId,
          phase: event.type === "message_start" ? "started" : ended ? "ended" : "updated",
          role,
          sequence: nextMessageSequence(),
          ...(!ended && role === "assistant"
            ? {
                progress: messageProgress(
                  event.message as AssistantMessage,
                  event.type === "message_update" ? event.assistantMessageEvent : undefined,
                ),
              }
            : {}),
          ...(entryRef ? { payloadRef: entryRef } : {}),
          ...(servedModel ? { servedModel } : {}),
          ...(typeof toolCallId === "string" ? { toolCallId } : {}),
          ...(toolEndedAt ? { toolEndedAt } : {}),
          occurredAt: now,
        });
        if (ended && role === "assistant" && event.message.stopReason === "error") {
          const code = modelFailureCode(event.message.errorMessage, answered);
          this.#dependencies.onModelStreamFailed?.(request, {
            code,
            message: loggableModelFailure(event.message.errorMessage),
          });
          mapped.push(
            runtimeFailure(request, now, code, modelFailureCause(event.message.errorMessage)),
          );
        }
        return {
          events: mapped,
          settled: false,
          failed: ended && role === "assistant" && event.message.stopReason === "error",
          aborted: ended && role === "assistant" && event.message.stopReason === "aborted",
        };
      }
      case "tool_execution_start": {
        const descriptor = descriptors.get(event.toolName);
        if (!descriptor) throw new Error(`PI_UNKNOWN_TOOL:${event.toolName}`);
        mapped.push({
          type: "runtime.tool_intent",
          runId: request.runId,
          capabilityRef: descriptor.capabilityRef,
          toolCallId: event.toolCallId,
          toolName: event.toolName,
          ...(runLog.assistantRef ? { payloadRef: runLog.assistantRef } : {}),
          occurredAt: now,
        });
        break;
      }
      case "tool_execution_end": {
        const descriptor = descriptors.get(event.toolName);
        if (!descriptor) throw new Error(`PI_UNKNOWN_TOOL:${event.toolName}`);
        runLog.toolEndedAt.set(event.toolCallId, now);
        const ranBeforeEnding = runLog.toolsStarted.delete(event.toolCallId);
        mapped.push({
          type: "runtime.tool_result",
          runId: request.runId,
          capabilityRef: descriptor.capabilityRef,
          toolCallId: event.toolCallId,
          toolName: event.toolName,
          outcome: toolResultOutcome({
            result: notLoaded
              ? { details: TOOL_NOT_LOADED_DETAILS }
              : ranBeforeEnding || !event.isError
                ? event.result
                : rejectedBeforeRun(event.result),
            isError: event.isError,
          }),
          occurredAt: now,
        });
        break;
      }
      case "compaction_end":
        if (event.result && !event.aborted) {
          const proposalRef = await this.#dependencies.projection.proposeCompaction({
            runId: request.runId,
            sessionId: request.sessionId,
            summary: event.result.summary,
            firstKeptEntryId: event.result.firstKeptEntryId,
            tokensBefore: event.result.tokensBefore,
            dataClassification: this.#visibleOf(request),
          });
          mapped.push({
            type: "runtime.compaction_proposed",
            runId: request.runId,
            proposalRef,
            occurredAt: now,
          });
        }
        break;
      default: {
        const eventType = (event as { readonly type: string }).type;
        if (!KNOWN_IGNORED_EVENTS.has(eventType)) {
          throw new Error(`PI_UNKNOWN_EVENT_TYPE:${eventType}`);
        }
      }
    }
    return { events: mapped, settled: false, failed: false, aborted: false };
  }

  private turnId(request: RuntimeRequest, turnIndex: number): RuntimeTurnId {
    if (this.#dependencies.turnId) return this.#dependencies.turnId(request, turnIndex);
    return `${request.runId}:turn:${turnIndex}` as RuntimeTurnId;
  }

  #measure<T>(runId: string, name: string, work: () => Promise<T>): Promise<T> {
    return this.#dependencies.measure ? this.#dependencies.measure(runId, name, work) : work();
  }

  private now(): string {
    return this.#dependencies.now?.() ?? new Date().toISOString();
  }
}
