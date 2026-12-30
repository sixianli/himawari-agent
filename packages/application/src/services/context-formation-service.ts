import type {
  AgentId,
  AnswerLocale,
  MessageId,
  OwnerId,
  ProductThreadMessage,
  RunId,
  SessionId,
  ThreadId,
} from "@himawari-agent/domain";
import {
  createMessageId,
  isDataClassification,
  storedClassification,
} from "@himawari-agent/domain";
import type {
  CorrelationId,
  DataClassification,
  PayloadRef,
  TraceEventId,
} from "../ports/common.js";
import {
  CONVERSATION_RECALL_BLOCK_REF,
  contextArtifactOperationKey,
  isLateMark,
  isProductContextRunState,
  isProductContextSetAsides,
  type ProductContextBlock,
  type ProductContextEnvelopeV1,
  type ProductContextHistoryItem,
  type ProductContextMessageRole,
  type ProductContextRunState,
  type ProductContextSetAside,
  RUNTIME_ENVIRONMENT_BLOCK_REF,
} from "../ports/context-projection.js";
import {
  type DecisionLedgerPort,
  PROFILE_BUDGET_EXCEEDED,
  PROFILE_PINNED_OVER_BUDGET,
  PROFILE_TRUNCATION_REASONS,
} from "../ports/decision-ledger.js";
import type { MemoryCandidate, MemoryPort, MemorySearchRequest } from "../ports/intelligence.js";
import { isMemoryDates } from "../ports/memory-dates.js";
import type { MessageEffortPort } from "../ports/message-effort.js";
import type { PayloadProtectorPort, PayloadStorePort } from "../ports/observability.js";
import type {
  RecallPick,
  RecallPickPort,
  RecallPickTurn,
  RecallTalkLine,
} from "../ports/recall-pick.js";
import type { RunPayloadArtifactPort } from "../ports/run-payload-artifacts.js";
import type { ClockPort, IdGeneratorPort } from "../ports/system.js";
import type { ThreadContextSnapshot, ThreadRepositoryPort } from "../ports/threads.js";
import { classificationRank, modelVisibleCeiling, sameClassification } from "./model-visibility.js";
import type { OwnerProfile, OwnerProfilePort } from "./owner-profile-service.js";
import type { RecallOnItsWay } from "./recall-on-its-way.js";
import { isRuntimeHistoryReference, RuntimeHistoryService } from "./runtime-history-service.js";
import type { SessionTraceRecorder } from "./session-trace-recorder.js";

const VISIBLE_RANK = classificationRank(modelVisibleCeiling());
const UNLISTED_MEMORY_CANDIDATES = 100;
const BEFORE_MESSAGES = 4;
const NOTHING_PICKED: RecallPick = Object.freeze({
  memories: new Set<string>(),
  turns: new Set<string>(),
  complete: true,
});

export type ContextTriggerSource = "user_message" | "schedule" | "external_event";

export interface ContextThreadMessage {
  readonly id: string;
  readonly role: "user" | "assistant" | "system" | "tool";
  readonly payloadRef: PayloadRef;
  readonly occurredAt: string;
  readonly sourceRef?: string;
  readonly dataClassification?: DataClassification;
  readonly relevanceScore?: number;
  readonly sequence?: number;
  readonly runState?: ProductContextRunState;
  readonly late?: NonNullable<ProductContextHistoryItem["late"]>;
}

export interface ContextPolicySummary {
  readonly ref: string;
  readonly payloadRef: PayloadRef;
}

export interface ContextCapabilitySummary {
  readonly ref: string;
  readonly version: string;
  readonly summaryRef: PayloadRef;
  readonly authorizationRef: string | null;
}

export interface ContextFormationRequest {
  readonly signal?: AbortSignal;
  readonly deadlineAt?: string;
  readonly executionLease?: import("../ports/run-dispatch.js").RunExecutionLeaseClaim;
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly sessionId: SessionId;
  readonly threadId: ThreadId | null;
  readonly runId: RunId;
  readonly trigger: {
    readonly id: string;
    readonly sourceType: ContextTriggerSource;
    readonly payloadRef: PayloadRef;
    readonly occurredAt: string;
  };
  readonly threadMessages: readonly ContextThreadMessage[];
  readonly policies: readonly ContextPolicySummary[];
  readonly answerLocalePolicy?: ContextPolicySummary & { readonly locale: AnswerLocale };
  readonly historyCandidates?: readonly ContextThreadMessage[];
  readonly sourceWatermark: number | null;
  readonly policyVersion: string;
  readonly maxThreadMessages?: number;
  readonly memoryQueryRef: PayloadRef;
  readonly memoryQueryText?: string;
  readonly memoryQueryTerms: readonly string[];
  readonly memoryLimit: number;
  readonly ownThreadOnly?: true;
  readonly capabilities: readonly ContextCapabilitySummary[];
  readonly runtimeEnvironmentRef?: PayloadRef;
  readonly correlationId: CorrelationId;
  readonly causationId: string;
  readonly parentEventId: TraceEventId | null;
  readonly actorId: string;
  readonly dataClassification: DataClassification;
}

export interface SelectedMemory extends MemoryCandidate {
  readonly reasonCode: "needed_and_classification_allowed";
}

export interface FormedContext {
  readonly triggerSourceType: ContextTriggerSource;
  readonly candidates: readonly MemoryCandidate[];
  readonly selected: readonly SelectedMemory[];
  readonly injectedContentRefs: readonly PayloadRef[];
  readonly contextEnvelopeRef: PayloadRef;
  readonly envelope: ProductContextEnvelopeV1;
  readonly traceEventIds: readonly TraceEventId[];
  readonly answerLocale: AnswerLocale | null;
}

export interface ContextConversationRecallRequest {
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly runId: RunId;
  readonly threadId: ThreadId | null;
  readonly threadInContextSince: string | null;
  readonly queryRef: PayloadRef;
  readonly queryText?: string;
  readonly dataClassification: DataClassification;
  readonly executionLease?: import("../ports/run-dispatch.js").RunExecutionLeaseClaim;
  readonly signal?: AbortSignal;
  readonly deadlineAt?: string;
}

export interface ContextRecalledConversationTurn {
  readonly conversationId: string;
  readonly sequence: number;
  readonly shownFrom?: number;
  readonly day: string;
  readonly startedAt: string;
  readonly preview: string;
  readonly text?: string;
  readonly files?: readonly import("./attachment-tags.js").ShownMessageFile[];
}

export interface ContextConversationRecall {
  readonly payloadRef: PayloadRef;
  readonly dataClassification: DataClassification;
  readonly turns: readonly ContextRecalledConversationTurn[];
}

export interface FoundConversations {
  readonly turns: readonly RecallPickTurn[];
  readonly complete: boolean;
  attach(
    needed: ReadonlySet<string>,
    complete: boolean,
  ): Promise<ContextConversationRecall | undefined>;
}

export interface ContextConversationRecallPort {
  find(request: ContextConversationRecallRequest): Promise<FoundConversations | undefined>;
}

interface Recalled {
  readonly candidates: readonly MemoryCandidate[];
  readonly selected: readonly SelectedMemory[];
  readonly conversations: ContextConversationRecall | undefined;
  readonly traceEventIds: readonly TraceEventId[];
}

type MessageEffortOutcome = "not_asked" | "more_thought" | "as_chosen" | "late" | "failed";

export interface ContextFormationServiceDependencies {
  readonly effort?: MessageEffortPort;
  readonly memory: Pick<MemoryPort, "search">;
  readonly conversations?: ContextConversationRecallPort;
  readonly pick?: RecallPickPort;
  readonly recallOnItsWay?: RecallOnItsWay;
  readonly memoriesShown?: (
    request: Pick<ContextFormationRequest, "ownerId" | "agentId" | "runId">,
    memoryIds: readonly string[],
  ) => Promise<void>;
  readonly runtimeHistoryKeptSince?: (messages: readonly unknown[]) => string | null;
  readonly history?: RuntimeHistoryService;
  readonly trace: SessionTraceRecorder;
  readonly artifacts: RunPayloadArtifactPort;
  readonly payloads: Pick<PayloadStorePort, "get">;
  readonly protector: PayloadProtectorPort;
  readonly clock: ClockPort;
  readonly ids: IdGeneratorPort;
  readonly threads?: Pick<ThreadRepositoryPort, "readContextSnapshot">;
  readonly profile?: OwnerProfilePort;
  readonly ledger?: Pick<DecisionLedgerPort, "append" | "appendIfChanged">;
}

export interface ContextFormationPort {
  form(request: ContextFormationRequest): Promise<FormedContext>;
}

function recalledBlocks({
  selected,
  conversations,
}: Pick<Recalled, "selected" | "conversations">): readonly ProductContextBlock[] {
  return [
    ...selected.map(({ id, contentRef, sourceRef, dataClassification, dates }) => ({
      kind: "memory" as const,
      ref: id,
      payloadRef: contentRef,
      sourceRef,
      dataClassification,
      ...(dates ? { dates } : {}),
    })),
    ...(conversations
      ? [
          {
            kind: "conversation-recall" as const,
            ref: CONVERSATION_RECALL_BLOCK_REF,
            payloadRef: conversations.payloadRef,
            dataClassification: conversations.dataClassification,
          },
        ]
      : []),
  ];
}

export class ContextFormationService implements ContextFormationPort {
  private readonly dependencies: ContextFormationServiceDependencies;

  constructor(dependencies: ContextFormationServiceDependencies) {
    this.dependencies = dependencies;
  }

  async form(request: ContextFormationRequest): Promise<FormedContext> {
    const existing = await this.readExistingEnvelope(request);
    if (existing) return this.replayedContext(request, existing);
    const snapshot = await this.readSnapshot(request);
    if (
      snapshot?.runtimeHistory &&
      classificationRank(snapshot.runtimeHistory.reference.dataClassification) > VISIBLE_RANK
    )
      throw new Error("RUNTIME_HISTORY_CLASSIFICATION_DENIED");
    const runStates = new Map(snapshot?.runStates.map((state) => [state.runId, state]));
    const lateResults = new Map(
      snapshot?.lateResults.map(({ messageId, question }) => [messageId, { question }]),
    );
    const sourceMessages = snapshot
      ? snapshot.messages.map((message) =>
          contextMessageFromProductMessage(
            message,
            message.runId ? runStates.get(message.runId) : undefined,
            lateResults.get(message.id),
          ),
        )
      : request.threadMessages;
    const sourceWatermark = snapshot ? snapshot.sourceWatermark : request.sourceWatermark;
    if (
      snapshot &&
      request.sourceWatermark !== null &&
      request.sourceWatermark !== sourceWatermark
    ) {
      throw new Error("CONTEXT_SOURCE_WATERMARK_CONFLICT");
    }
    const historyCandidates = snapshot
      ? sourceMessages
      : (request.historyCandidates ?? sourceMessages);
    const eligibleHistory = [...historyCandidates]
      .filter(
        ({ id, payloadRef }) =>
          id !== request.trigger.id && payloadRef !== request.trigger.payloadRef,
      )
      .filter(
        ({ dataClassification = request.dataClassification }) =>
          classificationRank(dataClassification) <= VISIBLE_RANK,
      );
    const historyLimit = request.maxThreadMessages ?? eligibleHistory.length;
    if (!Number.isSafeInteger(historyLimit) || historyLimit < 0) {
      throw new Error("CONTEXT_HISTORY_LIMIT_INVALID");
    }
    const selectedHistory = snapshot
      ? eligibleHistory.slice(Math.max(0, eligibleHistory.length - historyLimit))
      : eligibleHistory
          .sort(
            (left, right) =>
              (right.relevanceScore ?? 0) - (left.relevanceScore ?? 0) ||
              left.occurredAt.localeCompare(right.occurredAt) ||
              left.id.localeCompare(right.id),
          )
          .slice(0, historyLimit)
          .sort(
            (left, right) =>
              left.occurredAt.localeCompare(right.occurredAt) || left.id.localeCompare(right.id),
          );
    const recordingQuery = this.dependencies.trace.record({
      ...this.traceScope(request),
      parentEventId: request.parentEventId,
      causationId: request.causationId,
      eventType: "memory.query",
      payload: {
        queryRef: request.memoryQueryRef,
        queryTerms: request.memoryQueryTerms,
        limit: request.memoryLimit,
        triggerId: request.trigger.id,
        triggerSourceType: request.trigger.sourceType,
      },
    });

    const effort = this.judgeEffort(request);
    const composing =
      this.dependencies.profile && !request.ownThreadOnly
        ? this.dependencies.profile.compose({
            ownerId: request.ownerId,
            agentId: request.agentId,
            maxClassification: modelVisibleCeiling(),
            now: this.dependencies.clock.now(),
          })
        : Promise.resolve<OwnerProfile>({
            blocks: [],
            memoryIds: [],
            ...(request.ownThreadOnly ? { unlisted: [] } : {}),
          });
    const recalling = this.recall(
      request,
      { snapshot, eligibleHistory, selectedHistory },
      recordingQuery,
      composing,
    );
    recalling.catch(() => undefined);
    const askedMeanwhile = this.asksMeanwhile(request)
      ? this.dependencies.recallOnItsWay
      : undefined;
    const [query, profile, recalled] = await Promise.all([
      recordingQuery,
      composing,
      askedMeanwhile ? Promise.race([recalling, effort.known]).then(() => undefined) : recalling,
    ]);
    askedMeanwhile?.expect(request.runId, recalling.then(recalledBlocks));
    const effortOutcome = effort.now();
    const selected = recalled?.selected ?? [];
    const conversationRecall = recalled?.conversations;

    const usage = profile.usage;
    if (
      this.dependencies.ledger &&
      usage &&
      (usage.queued.length > 0 || usage.pinned > usage.limit)
    ) {
      await this.dependencies.ledger
        .appendIfChanged({
          write: {
            id: this.dependencies.ids.next("ledger"),
            ownerId: request.ownerId,
            agentId: request.agentId,
            kind: "context_truncation",
            decidedAt: this.dependencies.clock.now(),
            outcome: "truncated",
            reasonCode:
              usage.pinned > usage.limit ? PROFILE_PINNED_OVER_BUDGET : PROFILE_BUDGET_EXCEEDED,
            subjectRef: request.runId,
            inputs: {
              memoryIds: [...usage.queued].sort().slice(0, 200),
              ruleIds: [],
              profileBudget: { limit: usage.limit, used: usage.used, pinned: usage.pinned },
            },
            reasonRef: null,
            contentRef: null,
            costMicros: 0,
            durationMs: 0,
          },
          reasonCodes: PROFILE_TRUNCATION_REASONS,
        })
        .catch(() => undefined);
    }

    const injectedContentRefs = Object.freeze([
      ...(snapshot?.runtimeHistory && "payloadRef" in snapshot.runtimeHistory.reference
        ? [snapshot.runtimeHistory.reference.payloadRef]
        : []),
      ...selectedHistory.flatMap(({ payloadRef, late }) =>
        late?.question ? [payloadRef, late.question.contentRef] : [payloadRef],
      ),
      ...(snapshot?.setAsides ?? []).flatMap(({ question }) =>
        question ? [question.contentRef] : [],
      ),
      request.trigger.payloadRef,
      ...request.policies.map(({ payloadRef }) => payloadRef),
      ...(request.answerLocalePolicy ? [request.answerLocalePolicy.payloadRef] : []),
      ...profile.blocks.map(({ payloadRef }) => payloadRef),
      ...selected.map(({ contentRef }) => contentRef),
      ...(conversationRecall ? [conversationRecall.payloadRef] : []),
      ...request.capabilities.map(({ summaryRef }) => summaryRef),
      ...(request.runtimeEnvironmentRef ? [request.runtimeEnvironmentRef] : []),
    ]);
    const envelope = this.createEnvelope({
      request,
      sourceWatermark,
      selectedHistory,
      runtimeHistory: snapshot?.runtimeHistory,
      setAsides: snapshot?.setAsides ?? [],
      selected,
      profile,
      conversationRecall,
      needsMoreThought: effortOutcome === "more_thought",
    });
    const contextPayloadRef = this.dependencies.ids.next("payload");
    const protectedContext = await this.dependencies.protector.protect({
      ownerId: request.ownerId,
      agentId: request.agentId,
      ref: contextPayloadRef,
      dataClassification: request.dataClassification,
      contentType: "application/json",
      plaintext: new TextEncoder().encode(JSON.stringify(envelope)),
      createdAt: this.dependencies.clock.now(),
    });
    const contextReceipt = await this.dependencies.artifacts.commit({
      runId: request.runId,
      purpose: "context",
      operationKey: contextArtifactOperationKey(request.runId),
      payload: protectedContext,
    });
    const finalTrace = await this.dependencies.trace.record({
      ...this.traceScope(request),
      parentEventId: recalled?.traceEventIds.at(-1) ?? query.event.id,
      causationId: recalled?.traceEventIds.at(-1) ?? query.event.id,
      eventType: "context.formed",
      payload: {
        threadHistory: {
          selected: selectedHistory.map(({ id, sourceRef }) => ({
            id,
            sourceRef: sourceRef ?? id,
          })),
          candidateCount: historyCandidates.length,
          excludedByReason: excludedHistoryByReason(
            historyCandidates.filter(
              (candidate) => !selectedHistory.some(({ id }) => id === candidate.id),
            ),
            request.dataClassification,
          ),
        },
        trigger: { id: request.trigger.id, sourceType: request.trigger.sourceType },
        answerLocalePolicy: request.answerLocalePolicy
          ? { ref: request.answerLocalePolicy.ref, locale: request.answerLocalePolicy.locale }
          : null,
        ownerProfile: profile.blocks.map(({ kind, memoryIds }) => ({ kind, memoryIds })),
        selectedMemories: selected.map(({ id, contentRef }) => ({ id, contentRef })),
        conversationRecall: conversationRecall
          ? { payloadRef: conversationRecall.payloadRef }
          : null,
        messageEffort: effortOutcome,
        recallOnItsWay: askedMeanwhile !== undefined,
        contextEnvelopeRef: contextReceipt.ref,
        schemaVersion: envelope.schemaVersion,
        policyVersion: envelope.policyVersion,
        sourceWatermark: envelope.sourceWatermark,
      },
    });

    return Object.freeze({
      triggerSourceType: request.trigger.sourceType,
      candidates: Object.freeze(recalled?.candidates ?? []),
      selected: Object.freeze(selected),
      injectedContentRefs,
      contextEnvelopeRef: contextReceipt.ref,
      envelope,
      traceEventIds: Object.freeze([
        query.event.id,
        ...(recalled?.traceEventIds ?? []),
        finalTrace.event.id,
      ]),
      answerLocale: request.answerLocalePolicy?.locale ?? null,
    });
  }

  private asksMeanwhile(request: ContextFormationRequest): boolean {
    const { pick } = this.dependencies;
    return (
      request.trigger.sourceType === "user_message" &&
      !request.ownThreadOnly &&
      pick !== undefined &&
      pick.resting?.() !== true
    );
  }

  private judgeEffort(request: ContextFormationRequest): {
    readonly known: Promise<unknown>;
    now(): MessageEffortOutcome;
  } {
    const { effort } = this.dependencies;
    if (!effort || request.trigger.sourceType !== "user_message")
      return { known: Promise.resolve(), now: () => "not_asked" };
    const stop = new AbortController();
    let outcome: MessageEffortOutcome | undefined;
    const known = effort
      .needsMoreThought({
        runId: request.runId,
        signal: request.signal ? AbortSignal.any([request.signal, stop.signal]) : stop.signal,
      })
      .then(
        (needed) => {
          outcome ??= needed ? "more_thought" : "as_chosen";
        },
        () => {
          outcome ??= "failed";
        },
      );
    return {
      known,
      now: () => {
        outcome ??= "late";
        stop.abort();
        return outcome;
      },
    };
  }

  private async recall(
    request: ContextFormationRequest,
    {
      snapshot,
      eligibleHistory,
      selectedHistory,
    }: {
      readonly snapshot: ThreadContextSnapshot | undefined;
      readonly eligibleHistory: readonly ContextThreadMessage[];
      readonly selectedHistory: readonly ContextThreadMessage[];
    },
    recordingQuery: ReturnType<SessionTraceRecorder["record"]>,
    composing: Promise<OwnerProfile>,
  ): Promise<Recalled> {
    const memorySearch: MemorySearchRequest = {
      runId: request.runId,
      ...(request.executionLease ? { executionLease: request.executionLease } : {}),
      ...(request.signal ? { signal: request.signal } : {}),
      ...(request.deadlineAt ? { deadlineAt: request.deadlineAt } : {}),
      dataClassification: request.dataClassification,
      ownerId: request.ownerId,
      agentId: request.agentId,
      queryRef: request.memoryQueryRef,
      ...(request.memoryQueryText === undefined ? {} : { queryText: request.memoryQueryText }),
      queryTerms: request.memoryQueryTerms,
      limit: request.memoryLimit,
    };
    const searched = request.ownThreadOnly
      ? Promise.resolve([])
      : this.dependencies.memory.search(memorySearch);
    const recallSince =
      this.dependencies.conversations && !request.ownThreadOnly
        ? this.threadInContextSince(request, snapshot, eligibleHistory, selectedHistory).catch(
            (error: unknown) => {
              if (request.signal?.aborted) throw error;
              return null;
            },
          )
        : Promise.resolve(null);
    recallSince.catch(() => undefined);
    const finding = request.ownThreadOnly
      ? Promise.resolve(undefined)
      : this.findConversations(request, recallSince);
    finding.catch(() => undefined);
    const [query, profile, related, conversations] = await Promise.all([
      recordingQuery,
      composing,
      searched,
      finding,
    ]);
    const listed = new Set<string>(profile.memoryIds);
    const unlisted =
      profile.unlisted?.length === 0
        ? []
        : await this.dependencies.memory.search({
            ...memorySearch,
            limit: UNLISTED_MEMORY_CANDIDATES,
            ...(profile.unlisted ? { among: profile.unlisted } : {}),
            anySimilarity: true,
          });
    const candidates = unlisted
      .filter(({ id }) => !listed.has(id))
      .sort((left, right) => right.score - left.score || left.id.localeCompare(right.id));
    const allowed = candidates.filter(
      (candidate) => classificationRank(candidate.dataClassification) <= VISIBLE_RANK,
    );
    const picking = this.pickNeeded(request, allowed, conversations, eligibleHistory);
    picking.catch(() => undefined);
    const candidateTrace = await this.dependencies.trace.record({
      ...this.traceScope(request),
      parentEventId: query.event.id,
      causationId: query.event.id,
      eventType: "memory.candidates",
      payload: {
        candidates: candidates.map((candidate) => ({
          id: candidate.id,
          contentRef: candidate.contentRef,
          sourceRef: candidate.sourceRef,
          searchTerms: candidate.searchTerms,
          dataClassification: candidate.dataClassification,
          score: candidate.score,
          updatedAt: candidate.updatedAt,
        })),
        conversationTurns: conversations?.turns.length ?? 0,
      },
    });

    const picked = await picking;
    const selected: readonly SelectedMemory[] = allowed
      .filter(({ id }) => picked.memories.has(id))
      .map((candidate) => ({
        ...candidate,
        reasonCode: "needed_and_classification_allowed" as const,
      }));
    const selectedIds = new Set(selected.map(({ id }) => id));
    const recordingSelection = this.dependencies.trace.record({
      ...this.traceScope(request),
      parentEventId: candidateTrace.event.id,
      causationId: candidateTrace.event.id,
      eventType: "memory.selection",
      payload: {
        selected: selected.map(({ id, contentRef, sourceRef, score, reasonCode }) => ({
          id,
          contentRef,
          sourceRef,
          score,
          reasonCode,
        })),
        excluded: candidates
          .filter(({ id }) => !selectedIds.has(id))
          .map((candidate) => ({
            id: candidate.id,
            reasonCode:
              classificationRank(candidate.dataClassification) > VISIBLE_RANK
                ? "classification_exceeds_context"
                : "not_needed",
          })),
        conversationTurns: picked.turns.size,
        complete: picked.complete,
      },
    });
    const [selectionTrace, recalled] = await Promise.all([
      recordingSelection,
      conversations?.attach(picked.turns, picked.complete),
      this.dependencies.memoriesShown?.(request, [
        ...related.flatMap(({ id }) => (listed.has(id) ? [id] : [])),
        ...selectedIds,
      ]),
    ]);
    const conversationRecall =
      recalled && classificationRank(recalled.dataClassification) <= VISIBLE_RANK
        ? recalled
        : undefined;
    return {
      candidates,
      selected,
      conversations: conversationRecall,
      traceEventIds: [candidateTrace.event.id, selectionTrace.event.id],
    };
  }

  private async threadInContextSince(
    request: ContextFormationRequest,
    snapshot: ThreadContextSnapshot | undefined,
    eligibleHistory: readonly ContextThreadMessage[],
    selectedHistory: readonly ContextThreadMessage[],
  ): Promise<string | null> {
    const keptSince = this.dependencies.runtimeHistoryKeptSince;
    if (snapshot?.runtimeHistory) {
      if (!keptSince) return null;
      const history =
        this.dependencies.history ??
        new RuntimeHistoryService({
          ownerId: request.ownerId,
          agentId: request.agentId,
          clock: this.dependencies.clock,
          ids: this.dependencies.ids,
          artifacts: this.dependencies.artifacts,
          payloads: this.dependencies.payloads,
          protector: this.dependencies.protector,
        });
      const state = await history.prepare(
        request.runId,
        snapshot.runtimeHistory.reference,
        modelVisibleCeiling(),
      );
      return keptSince(state.messages);
    }
    if (!snapshot || selectedHistory.length >= eligibleHistory.length) return null;
    return selectedHistory[0]?.occurredAt ?? this.dependencies.clock.now();
  }

  private async findConversations(
    request: ContextFormationRequest,
    recallSince: Promise<string | null>,
  ): Promise<FoundConversations | undefined> {
    const conversations = this.dependencies.conversations;
    if (!conversations) return undefined;
    try {
      const threadInContextSince = await recallSince;
      return await conversations.find({
        ownerId: request.ownerId,
        agentId: request.agentId,
        runId: request.runId,
        threadId: request.threadId,
        threadInContextSince,
        queryRef: request.memoryQueryRef,
        ...(request.memoryQueryText === undefined ? {} : { queryText: request.memoryQueryText }),
        dataClassification: request.dataClassification,
        ...(request.executionLease ? { executionLease: request.executionLease } : {}),
        ...(request.signal ? { signal: request.signal } : {}),
        ...(request.deadlineAt ? { deadlineAt: request.deadlineAt } : {}),
      });
    } catch (error) {
      if (request.signal?.aborted) throw error;
      return undefined;
    }
  }

  private async pickNeeded(
    request: ContextFormationRequest,
    memories: readonly MemoryCandidate[],
    conversations: FoundConversations | undefined,
    history: readonly ContextThreadMessage[],
  ): Promise<RecallPick> {
    const found = { ...NOTHING_PICKED, complete: conversations?.complete ?? true };
    const turns = conversations?.turns ?? [];
    if (memories.length === 0 && turns.length === 0) return found;
    const said = request.memoryQueryText ?? (await this.text(request, request.memoryQueryRef));
    if (said === undefined || !this.dependencies.pick) return { ...found, complete: false };
    if (!said.trim()) return found;
    const shown = await Promise.all(
      memories.map(async ({ id, contentRef }) => ({
        id,
        text: (await this.text(request, contentRef)) ?? "",
      })),
    );
    const picked = await this.dependencies.pick.pick(
      {
        said,
        before: await this.lastRound(request, history),
        memories: shown.filter(({ text }) => text.trim().length > 0),
        turns,
      },
      request.signal,
    );
    return { ...picked, complete: picked.complete && found.complete };
  }

  private async lastRound(
    request: ContextFormationRequest,
    history: readonly ContextThreadMessage[],
  ): Promise<readonly RecallTalkLine[]> {
    const talk = history.filter(({ role }) => role === "user" || role === "assistant");
    const asked = talk.findLastIndex(({ role }) => role === "user");
    const [question, ...answers] = talk.slice(Math.max(0, asked));
    const round = question ? [question, ...answers.slice(1 - BEFORE_MESSAGES)] : [];
    const lines = await Promise.all(
      round.map(async ({ role, payloadRef }) => ({
        from: role === "user" ? ("user" as const) : ("himawari" as const),
        text: (await this.text(request, payloadRef)) ?? "",
      })),
    );
    return lines.filter(({ text }) => text.trim().length > 0);
  }

  private async text(
    { ownerId, agentId }: ContextFormationRequest,
    ref: PayloadRef,
  ): Promise<string | undefined> {
    const payload = await this.dependencies.payloads.get(ref);
    if (!payload?.contentType.startsWith("text/")) return undefined;
    return new TextDecoder().decode(
      await this.dependencies.protector.unprotect({ ownerId, agentId, payload }),
    );
  }

  private async readSnapshot(
    request: ContextFormationRequest,
  ): Promise<ThreadContextSnapshot | undefined> {
    if (!request.threadId || !this.dependencies.threads) return undefined;
    const snapshot = await this.dependencies.threads.readContextSnapshot({
      ownerId: request.ownerId,
      agentId: request.agentId,
      threadId: request.threadId,
      runId: request.runId,
      afterSequence: 0,
      limit: 1000,
    });
    if (!snapshot) throw new Error("CONTEXT_THREAD_SNAPSHOT_UNAVAILABLE");
    return snapshot;
  }

  private async readExistingEnvelope(request: ContextFormationRequest): Promise<
    | {
        readonly ref: PayloadRef;
        readonly envelope: ProductContextEnvelopeV1;
      }
    | undefined
  > {
    const artifact = await this.dependencies.artifacts.lookup({
      runId: request.runId,
      purpose: "context",
      operationKey: contextArtifactOperationKey(request.runId),
    });
    if (!artifact) return undefined;
    if (
      artifact.ownerId !== request.ownerId ||
      artifact.agentId !== request.agentId ||
      artifact.contentType !== "application/json"
    ) {
      throw new Error("CONTEXT_ARTIFACT_SCOPE_CONFLICT");
    }
    const payload = await this.dependencies.payloads.get(artifact.payloadRef);
    if (
      !payload ||
      payload.ref !== artifact.payloadRef ||
      payload.contentDigest !== artifact.contentDigest ||
      payload.contentType !== artifact.contentType ||
      !sameClassification(payload.dataClassification, artifact.dataClassification)
    ) {
      throw new Error("CONTEXT_ARTIFACT_PAYLOAD_UNAVAILABLE");
    }
    const plaintext = await this.dependencies.protector.unprotect({
      ownerId: request.ownerId,
      agentId: request.agentId,
      payload,
    });
    let parsed: unknown;
    try {
      parsed = JSON.parse(new TextDecoder().decode(plaintext)) as unknown;
    } catch {
      throw new Error("CONTEXT_ARTIFACT_INVALID_JSON");
    }
    if (!isProductContextEnvelopeV1(parsed)) {
      throw new Error("CONTEXT_ARTIFACT_INVALID_ENVELOPE");
    }
    if (
      parsed.ownerId !== request.ownerId ||
      parsed.agentId !== request.agentId ||
      parsed.sessionId !== request.sessionId ||
      parsed.threadId !== request.threadId ||
      parsed.runId !== request.runId ||
      parsed.prompt.id !== request.trigger.id ||
      parsed.prompt.sourceType !== request.trigger.sourceType ||
      parsed.prompt.payloadRef !== request.trigger.payloadRef ||
      parsed.prompt.occurredAt !== request.trigger.occurredAt ||
      parsed.policyVersion !== request.policyVersion
    ) {
      throw new Error("CONTEXT_ARTIFACT_REQUEST_CONFLICT");
    }
    if (request.sourceWatermark !== null && parsed.sourceWatermark !== request.sourceWatermark) {
      throw new Error("CONTEXT_SOURCE_WATERMARK_CONFLICT");
    }
    return { ref: artifact.payloadRef, envelope: parsed };
  }

  private replayedContext(
    request: ContextFormationRequest,
    existing: { readonly ref: PayloadRef; readonly envelope: ProductContextEnvelopeV1 },
  ): FormedContext {
    const refs = new Set<PayloadRef>();
    const add = (ref: PayloadRef) => {
      refs.add(ref);
    };
    for (const block of existing.envelope.contextBlocks) add(block.payloadRef);
    for (const message of existing.envelope.history) add(message.contentRef);
    add(existing.envelope.prompt.payloadRef);
    for (const policy of existing.envelope.systemPolicyRefs) add(policy.payloadRef);
    return Object.freeze({
      triggerSourceType: request.trigger.sourceType,
      candidates: Object.freeze([]),
      selected: Object.freeze([]),
      injectedContentRefs: Object.freeze([...refs]),
      contextEnvelopeRef: existing.ref,
      envelope: existing.envelope,
      traceEventIds: Object.freeze([]),
      answerLocale: request.answerLocalePolicy?.locale ?? null,
    });
  }

  private createEnvelope(input: {
    readonly request: ContextFormationRequest;
    readonly sourceWatermark: number | null;
    readonly selectedHistory: readonly ContextThreadMessage[];
    readonly runtimeHistory?: ProductContextEnvelopeV1["runtimeHistory"];
    readonly setAsides: readonly ProductContextSetAside[];
    readonly selected: readonly SelectedMemory[];
    readonly profile?: OwnerProfile;
    readonly conversationRecall?: ContextConversationRecall | undefined;
    readonly needsMoreThought: boolean;
  }): ProductContextEnvelopeV1 {
    const { request, selectedHistory, selected } = input;
    const history = selectedHistory.map((message) => ({
      messageId: messageId(message.id),
      role: productRole(message.role),
      contentRef: message.payloadRef,
      occurredAt: message.occurredAt,
      dataClassification: message.dataClassification ?? request.dataClassification,
      ...(message.runState ? { runState: message.runState } : {}),
      ...(message.late ? { late: message.late } : {}),
    }));
    const systemPolicyRefs = [
      ...request.policies.map(({ ref, payloadRef }) => ({
        ref,
        payloadRef,
        kind: "policy" as const,
      })),
      ...(request.answerLocalePolicy
        ? [
            {
              ref: request.answerLocalePolicy.ref,
              payloadRef: request.answerLocalePolicy.payloadRef,
              kind: "answer-locale" as const,
            },
          ]
        : []),
    ];
    const contextBlocks: ProductContextBlock[] = [
      ...(input.profile?.blocks ?? []).map(({ kind, ref, payloadRef, dataClassification }) => ({
        kind,
        ref,
        payloadRef,
        dataClassification,
      })),
      ...recalledBlocks({ selected, conversations: input.conversationRecall }),
      ...request.capabilities.map(({ ref, summaryRef }) => ({
        kind: "capability-summary" as const,
        ref,
        payloadRef: summaryRef,
        dataClassification: request.dataClassification,
      })),
      ...(request.runtimeEnvironmentRef
        ? [
            {
              kind: "runtime-environment" as const,
              ref: RUNTIME_ENVIRONMENT_BLOCK_REF,
              payloadRef: request.runtimeEnvironmentRef,
              dataClassification: request.dataClassification,
            },
          ]
        : []),
    ];
    return Object.freeze({
      schemaVersion: "context.v1",
      ownerId: request.ownerId,
      agentId: request.agentId,
      sessionId: request.sessionId,
      threadId: request.threadId,
      runId: request.runId,
      formedAt: this.dependencies.clock.now(),
      sourceWatermark: input.sourceWatermark,
      policyVersion: request.policyVersion,
      history: Object.freeze(history),
      ...(input.runtimeHistory ? { runtimeHistory: input.runtimeHistory } : {}),
      ...(input.setAsides.length > 0 ? { setAsides: input.setAsides } : {}),
      prompt: Object.freeze({
        id: request.trigger.id,
        sourceType: request.trigger.sourceType,
        payloadRef: request.trigger.payloadRef,
        occurredAt: request.trigger.occurredAt,
      }),
      systemPolicyRefs: Object.freeze(systemPolicyRefs),
      contextBlocks: Object.freeze(contextBlocks),
      ...(input.needsMoreThought ? { needsMoreThought: true as const } : {}),
    });
  }

  private traceScope(request: ContextFormationRequest) {
    return {
      ownerId: request.ownerId,
      agentId: request.agentId,
      sessionId: request.sessionId,
      threadId: request.threadId,
      runId: request.runId,
      turnId: null,
      correlationId: request.correlationId,
      actorId: request.actorId,
      dataClassification: request.dataClassification,
    };
  }
}

function excludedHistoryByReason(
  excluded: readonly ContextThreadMessage[],
  fallback: DataClassification,
): Record<"classification_exceeds_context" | "history_selection_limit_reached", number> {
  const counts = { classification_exceeds_context: 0, history_selection_limit_reached: 0 };
  for (const { dataClassification = fallback } of excluded) {
    if (classificationRank(dataClassification) > VISIBLE_RANK)
      counts.classification_exceeds_context += 1;
    else counts.history_selection_limit_reached += 1;
  }
  return counts;
}

function contextMessageFromProductMessage(
  message: ProductThreadMessage,
  runState: ProductContextRunState | undefined,
  late: ContextThreadMessage["late"],
): ContextThreadMessage {
  return Object.freeze({
    id: message.id,
    role: message.role === "owner" ? "user" : message.role === "agent" ? "assistant" : "system",
    payloadRef: message.contentRef,
    occurredAt: message.committedAt,
    sourceRef: message.id,
    sequence: message.sequence,
    dataClassification: storedClassification(message.dataClassification),
    ...(runState ? { runState } : {}),
    ...(late ? { late } : {}),
  });
}

function messageId(value: string): MessageId {
  return createMessageId(value);
}

function productRole(role: ContextThreadMessage["role"]): ProductContextMessageRole {
  if (role === "user") return "owner";
  if (role === "assistant") return "agent";
  if (role === "system") return "system";
  throw new Error("CONTEXT_UNSUPPORTED_MESSAGE_ROLE");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyText(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function isProductContextEnvelopeV1(value: unknown): value is ProductContextEnvelopeV1 {
  if (!isRecord(value)) return false;
  if (
    value["schemaVersion"] !== "context.v1" ||
    !isNonEmptyText(value["ownerId"]) ||
    !isNonEmptyText(value["agentId"]) ||
    !isNonEmptyText(value["sessionId"]) ||
    !(value["threadId"] === null || isNonEmptyText(value["threadId"])) ||
    !isNonEmptyText(value["runId"]) ||
    !isNonEmptyText(value["formedAt"]) ||
    !(
      value["sourceWatermark"] === null ||
      (typeof value["sourceWatermark"] === "number" &&
        Number.isSafeInteger(value["sourceWatermark"]) &&
        value["sourceWatermark"] >= 0)
    ) ||
    !isNonEmptyText(value["policyVersion"]) ||
    !Array.isArray(value["history"]) ||
    (value["runtimeHistory"] !== undefined &&
      (!isRecord(value["runtimeHistory"]) ||
        !isRuntimeHistoryReference(value["runtimeHistory"]["reference"]) ||
        !isProductContextRunState(value["runtimeHistory"]["runState"]) ||
        value["runtimeHistory"]["reference"].runId !==
          value["runtimeHistory"]["runState"].runId)) ||
    !isProductContextSetAsides(value["setAsides"]) ||
    !isRecord(value["prompt"]) ||
    !Array.isArray(value["systemPolicyRefs"]) ||
    !Array.isArray(value["contextBlocks"]) ||
    (value["needsMoreThought"] !== undefined && value["needsMoreThought"] !== true)
  ) {
    return false;
  }
  const prompt = value["prompt"];
  if (
    !isNonEmptyText(prompt["id"]) ||
    !(
      prompt["sourceType"] === "user_message" ||
      prompt["sourceType"] === "schedule" ||
      prompt["sourceType"] === "external_event"
    ) ||
    !isNonEmptyText(prompt["payloadRef"]) ||
    !isNonEmptyText(prompt["occurredAt"])
  ) {
    return false;
  }
  return (
    value["history"].every((item: unknown) => {
      if (!isRecord(item)) return false;
      return (
        isNonEmptyText(item["messageId"]) &&
        (item["role"] === "owner" || item["role"] === "agent" || item["role"] === "system") &&
        isNonEmptyText(item["contentRef"]) &&
        isNonEmptyText(item["occurredAt"]) &&
        isDataClassification(item["dataClassification"]) &&
        (item["runState"] === undefined || isProductContextRunState(item["runState"])) &&
        isLateMark(item["late"])
      );
    }) &&
    value["systemPolicyRefs"].every((item: unknown) => {
      if (!isRecord(item)) return false;
      return (
        isNonEmptyText(item["ref"]) &&
        isNonEmptyText(item["payloadRef"]) &&
        (item["kind"] === "policy" || item["kind"] === "answer-locale")
      );
    }) &&
    value["contextBlocks"].every((item: unknown) => {
      if (!isRecord(item)) return false;
      return (
        (item["kind"] === "memory" ||
          item["kind"] === "conversation-recall" ||
          item["kind"] === "owner-rules" ||
          item["kind"] === "memory-snapshot" ||
          item["kind"] === "owner-profile" ||
          item["kind"] === "owner-agenda" ||
          item["kind"] === "capability-summary" ||
          item["kind"] === "runtime-environment") &&
        isNonEmptyText(item["ref"]) &&
        isNonEmptyText(item["payloadRef"]) &&
        (item["sourceRef"] === undefined || isNonEmptyText(item["sourceRef"])) &&
        (item["dates"] === undefined ||
          (item["kind"] === "memory" && isMemoryDates(item["dates"]))) &&
        isDataClassification(item["dataClassification"])
      );
    })
  );
}
