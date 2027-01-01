import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type {
  Api,
  AssistantMessage,
  AssistantMessageEvent,
  AssistantMessageEventStream,
  CacheRetention,
  ClassifierModel,
  Context,
  Message,
  Model,
  SimpleStreamOptions,
  SystemMessage,
  Tool,
  ToolResultMessage,
  TranscriptContext,
  UserMessage,
} from "@earendil-works/pi-ai";
import {
  createAssistantMessageEventStream,
  createInitialSystemMessage,
  getCurrentTools,
  getSupportedThinkingLevels,
  normalizeContext,
} from "@earendil-works/pi-ai";
import { clampMaxTokensToContext } from "@earendil-works/pi-ai/api/simple-options";
import { estimateContextTokens, estimateMessageTokens } from "@earendil-works/pi-ai/utils/estimate";
import {
  type AgentSession,
  type AgentSessionEvent,
  type ContextWithSystemEvent,
  type CreateAgentSessionOptions,
  type CreateAgentSessionResult,
  convertToLlm,
  createAgentSession,
  createToolSearchExtension,
  DefaultResourceLoader,
  type ExtensionAPI,
  type ModelRuntime,
  SessionManager,
  SettingsManager,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import type {
  AgentRuntimePort,
  DataClassification,
  ModelDescriptor,
  ModelEgress,
  ModelInvocationAdmissionResolver,
  ModelInvocationPermit,
  ModelInvocationPricing,
  ModelInvocationUsage,
  ModelRefusalReason,
  ModelRequestTextKeeperPort,
  ModelToolLoading,
  ModelUsageStorePort,
  OwnerTimeZoneReader,
  PayloadRef,
  RunEndingReviewPort,
  RunInCallPort,
  RuntimeApprovalWait,
  RuntimeBackgroundCommandNotice,
  RuntimeCancelReason,
  RuntimeContinuationPort,
  RuntimeEvent,
  RuntimeHistoryReference,
  RuntimeMessageProgress,
  RuntimeModelRefusal,
  RuntimeProjection,
  RuntimeProjectionContent,
  RuntimeProjectionMessage,
  RuntimeProjectionPort,
  RuntimePromptBundlePort,
  RuntimeRequest,
  RuntimeRoundNote,
  RuntimeSteerNote,
  RuntimeToolDescriptor,
  RuntimeToolInvocation,
  RuntimeToolPort,
  SaidWords,
  ToolFailureCode,
} from "@himawari-agent/application/runtime-port";
import {
  CALL_HUNG_UP,
  closestThinkingLevel,
  END_CALL_TOOL_NAME,
  failureCause,
  isModelVisible,
  isOwnerTellCall,
  isQuietEndingCall,
  joinedWords,
  localizeUtcInstants,
  ModelEgressRefusedError,
  modelVisibleCeiling,
  NOTHING_SAID,
  OWNER_TELL_TOOL_NAME,
  ownerLocalTimestamp,
  PASSED_OVER,
  REPLY_SKIP_TOOL_NAME,
  RESULTS_NOT_TOLD,
  RunAccount,
  saidInMessage,
  splitSoul,
  stepsWithoutResult,
  storedClassification,
  TOOL_USAGE_WINDOW_DAYS,
  toolResultOutcome,
  UNLISTED_TOOLS,
} from "@himawari-agent/application/runtime-port";
import {
  CHAT_CAPABILITIES_RUNTIME_ENVIRONMENT,
  CHAT_DEFERRED_TOOLS_HEADER,
  CHAT_EARLIER_TALK_LEFT_OUT,
  CHAT_LIVE_PICTURE,
  CHAT_SPEAK_BEFORE_TOOLS,
  CHAT_TOOL_GUIDELINES_HEADER,
  CHAT_TOOL_LOOP_REJECTED,
  CHAT_TOOL_LOOP_STOPPED,
  CHAT_TOOL_PATH_CLOSED,
  CHAT_TOOL_PATH_REJECTED,
  CHAT_TOOL_SNIPPETS_HEADER,
  CHAT_TURN_ABORTED,
  CHAT_TURN_CONTEXT_PREFACE,
  CHAT_TURN_MATERIAL_RULES,
  CHAT_TURN_TIME,
  CHAT_TURN_TIME_ZONE_UNKNOWN,
  END_CALL,
  END_CALL_DONE,
  END_CALL_NOT_IN_CALL,
  OWNER_TELL,
  OWNER_TELL_DONE,
  OWNER_TELL_QUIET_RUN,
  OWNER_TELL_WORDS,
  REPLY_SKIP,
  REPLY_SKIP_DONE,
  REPLY_SKIP_OWNER_WAITS,
  renderPrompt,
  STEP_GOES_ON_ASIDE,
  TOOL_ACTIVITY_ICON_PARAMETER_NAME,
  TOOL_ACTIVITY_PARAMETER_NAME,
  TOOL_POLICY_BLOCKED_FILE_AUTHORIZATION,
  TOOL_POLICY_BLOCKED_FILE_REQUEST,
  TOOL_POLICY_BLOCKED_HANDLE,
  TOOL_POLICY_BLOCKED_MEMORY_RECALL,
  TOOL_POLICY_BLOCKED_OTHER,
  TOOL_POLICY_BLOCKED_REMINDER,
  TOOL_POLICY_BLOCKED_TASK_MANAGEMENT,
  TOOL_RESULT_RECALL,
  TOOL_SEARCH,
  TOOL_SEARCH_LIMIT,
  TOOL_SEARCH_LOADED,
  TOOL_SEARCH_LOADED_ON_CALL,
  TOOL_SEARCH_NONE,
  TOOL_SEARCH_QUERY,
  TOOL_TALK_ONLY_RUN,
  WENT_ROUND_IN_CIRCLES,
} from "@himawari-agent/prompt-catalog";
import { redactMachineSecrets } from "@himawari-agent/sensitive-capture";
import { answeredWithin } from "./answered-within.js";
import {
  type AheadOutcome,
  AskedAhead,
  type RoundRequest,
  type SentenceAhead,
} from "./ask-ahead.js";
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
import { type CacheFieldObservation, observeCacheFields } from "./cache-usage-observation.js";
import {
  callRulesToAttach,
  noteSaidInCall,
  saidInCall,
  sightRulesToAttach,
  withCallRules,
} from "./call-rules.js";
import {
  aheadCompactionTokens,
  approximateTokens,
  compactionModelOverrides,
  compactionTriggerTokens,
  fullSummaryContext,
  idleCompactionTokens,
  keptMessageCount,
  summaryReply,
  toolResultClearingTriggerTokens,
  windowFullTokens,
} from "./compaction-prefix.js";
import { AnswerInHand } from "./cuttable-stream.js";
import {
  type LineFailure,
  lineFailureOf,
  lineFailureWords,
  resentOnceWhenCut,
  STAYED_SILENT,
  STREAM_FAILED,
  STREAM_WITHOUT_ENDING,
} from "./dropped-model-line.js";
import { restoreModelStream, withPlaceholderLegend } from "./egress-context.js";
import { createGovernedPiCodingTools } from "./governed-coding-tools.js";
import { createPiOperationsFromGovernedHostPort } from "./governed-host-operations.js";
import { heldUntil } from "./held-answer.js";
import { lastSummaryId } from "./history-kept-since.js";
import { planIdleCompaction, requestAfterCompaction, sentMessages } from "./idle-compaction.js";
import {
  callWrittenInThoughtNote,
  type InterruptedDraft,
  stoppedThinkingNote,
  thoughtLeftItsBlock,
  withDraft,
} from "./interrupted-draft.js";
import {
  imageBlock,
  picturesSeenBy,
  withoutLivePicture,
  withoutPassingPictures,
  withPictureNotes,
} from "./live-picture.js";
import { memorySnapshotAfterCompaction, splitMemorySnapshot } from "./memory-snapshot-block.js";
import {
  leastThinkingLevel,
  levelHeldByRequestHead,
  oneLevelMoreThought,
} from "./model-presentation.js";
import { OpeningWords, type OpeningWordsPort } from "./opening-words.js";
import { himawariBuiltinToolText } from "./pi-builtin-tool-text.js";
import { nativeHistoryMessages } from "./pi-native-history.js";
import {
  capturePiToolBatch,
  PI_TOOL_BATCH_VERSION,
  piToolBatchSessionManager,
  type RestoredPiToolBatch,
  restorePiToolBatch,
  type SavedPiToolBatch,
} from "./pi-tool-batch-continuation.js";
import {
  PiToolProgressGuard,
  type PiToolProgressState,
  type PiToolRefusalLimits,
} from "./pi-tool-progress-guard.js";
import { promptCatalogVersion } from "./prompt-catalog-version.js";
import { readProviderRefusal, refusedWithoutReason } from "./provider-refusal.js";
import {
  answeredPricing,
  observeAnsweringModel,
  observeProviderAcceptance,
  observeProviderResponses,
  type ProviderAcceptance,
  type ProviderResponse,
  servedModelFromHeaders,
} from "./provider-response-observation.js";
import { type ModelRoute, quickerRoute, whenItReacts } from "./quicker-route.js";
import { quotedToolResults } from "./quoted-tool-results.js";
import { fitRebuiltHistory } from "./rebuilt-history.js";
import { FIRST_LOOK, RepeatingOutput, SECOND_LOOK } from "./repeating-output.js";
import { observeRequestShape } from "./request-shape-observation.js";
import {
  type RuntimeEnvironmentSending,
  runtimeEnvironmentAfterCompaction,
  splitRuntimeEnvironment,
} from "./runtime-environment-block.js";
import { unlessSentAway } from "./sent-away-answer.js";
import { skillChangesToAttach } from "./skill-changes.js";
import { soulToAttach } from "./soul-changes.js";
import {
  CALL_LIMITS,
  type CallLimits,
  THINKING_LIMITS,
  type ThinkingLimits,
  ThinkingPace,
} from "./thinking-pace.js";
import {
  carriesToolActivity,
  processIconsSection,
  removeToolActivity,
  withToolActivityParameters,
} from "./tool-activity.js";
import { ToolChangeSupport } from "./tool-change-support.js";
import {
  isToolChange,
  requestTranscript,
  toolLoadsIn,
  toolsDeclaredSinceCompaction,
  withoutRequestHead,
  withoutToolsKeptThroughCompaction,
} from "./tool-loadout.js";
import { residentToolNames, TOOL_SEARCH_TOOL_NAME, toolPurpose } from "./tool-residency.js";
import {
  applyContextClearing,
  contextClearing,
  DEFAULT_KEEP_TOOL_USES,
  recallToolResult,
  recordContextClearing,
  sentContextTokens,
  TOOL_RESULT_RECALL_TOOL_NAME,
} from "./tool-result-clearing.js";
import { capToolResults } from "./tool-result-segments.js";
import {
  materialToAttach,
  recallArrivedMessage,
  recallToAttach,
  sentMaterial,
  speakFirstReminder,
} from "./turn-material.js";
import { textSummary, turnStartSummaryContext } from "./turn-start-compaction.js";
import { UsualFirstReaction } from "./usual-first-reaction.js";
import { webHistoryOf } from "./web-history.js";

function showsWebPages(descriptor: RuntimeToolDescriptor): boolean {
  return "showsWebPages" in descriptor && descriptor.showsWebPages === true;
}

function toolBatchRef(
  messages: AgentSession["agent"]["state"]["messages"],
  toolCallId: string,
): string {
  for (const message of messages.toReversed()) {
    if (message.role !== "assistant") continue;
    const calls = message.content.filter((part) => part.type === "toolCall").map(({ id }) => id);
    if (calls.includes(toolCallId)) return calls[0] ?? toolCallId;
  }
  return toolCallId;
}

type RuntimeTurnId = Extract<RuntimeEvent, { readonly type: "runtime.turn_completed" }>["turnId"];
interface ReadyRound {
  readonly threadId: string;
  readonly request: RuntimeRequest;
  readonly modelRef: string;
  readonly projection: RuntimeProjection;
  readonly systemPrompt: string;
  readonly tools: Context["tools"];
  readonly options: SimpleStreamOptions | undefined;
  readonly messages: readonly unknown[];
  readonly resultCapTokens: number;
  readonly redactionRuleset: number | undefined;
}

interface KeptRequest {
  readonly binding: PiModelBinding;
  readonly context: Context;
  readonly options: SimpleStreamOptions | undefined;
  readonly usage: AssistantMessage["usage"];
  readonly sentAt: string;
}

export interface CacheWarmInput {
  readonly ownerId: RuntimeRequest["ownerId"];
  readonly agentId: RuntimeRequest["agentId"];
  readonly threadId: NonNullable<RuntimeRequest["threadId"]>;
  readonly runId: RuntimeRequest["runId"];
  readonly executionLease: RuntimeRequest["executionLease"];
  readonly dataClassification: DataClassification;
  readonly modelRef: string;
  readonly request: unknown;
  readonly admission: ModelInvocationAdmissionResolver;
  readonly signal?: AbortSignal;
}

export interface IdleCompactionInput extends CacheWarmInput {
  readonly ahead?: boolean;
  readonly history: readonly unknown[];
  readonly promptTokens: number;
}

export type IdleCompactionOutcome =
  | { readonly outcome: "not_needed" | "abandoned" }
  | { readonly outcome: "failed"; readonly reason: string }
  | {
      readonly outcome: "compacted";
      readonly messages: readonly unknown[];
      readonly messagesLater: (history: readonly unknown[]) => readonly unknown[] | undefined;
    };

export type CacheWarmOutcome =
  | { readonly outcome: "warmed"; readonly costMicros: number }
  | {
      readonly outcome: "stop";
      readonly reason: "model_changed" | "cannot_replay" | "failed" | "not_read_from_cache";
      readonly costMicros?: number;
    };

type PiStreamFunction = (
  model: Model<Api>,
  context: TranscriptContext,
  options?: SimpleStreamOptions,
) => AssistantMessageEventStream | Promise<AssistantMessageEventStream>;

export interface PiModelBinding {
  readonly model: Model<Api>;
  readonly modelRuntime: ModelRuntime;
  readonly descriptor?: ModelDescriptor;
  readonly admissionCost?: {
    readonly pricing: ModelInvocationPricing;
    readonly estimatedCostMicros: number;
  };
  readonly answersAs?: string;
  readonly pricingOfAnswer?: (answeredBy: string) => ModelInvocationPricing | null;
  readonly resolveSecret?: () => Promise<string>;
}

export interface ModelResponse extends ProviderResponse {
  readonly modelRef: string;
  readonly smallestRequest?: true;
}

export interface PiModelBindingPort {
  resolve(modelRef: string): Promise<PiModelBinding>;
}

export interface PiClassifierBinding {
  readonly model: ClassifierModel<"typesafe-system-one">;
  readonly resolveSecret: () => Promise<string>;
}

export interface PiClassifierBindingPort {
  resolveClassifier(modelRef: string): Promise<PiClassifierBinding>;
}

export interface AuthorizedPiResources {
  readonly extensionPaths: readonly string[];
  readonly skillPaths: readonly string[];
  readonly promptTemplatePaths: readonly string[];
}

export interface PiRuntimeResourcePort {
  resolveAuthorized(runId: RuntimeRequest["runId"]): Promise<AuthorizedPiResources>;
}

export interface PiModelFallback {
  readonly fallbackRef: () => string | undefined;
  readonly unavailable: (modelRef: string) => Promise<RuntimeModelRefusal | undefined>;
  readonly recheck: (modelRef: string) => Promise<void>;
}

interface ShownAnswer {
  readonly request: RuntimeRequest;
  account: RunAccount;
  writing: SaidWords | undefined;
}

function writesWords(
  content: AssistantMessage["content"],
  event: { readonly type: string; readonly contentIndex?: number } | undefined,
): boolean {
  if (!event) return false;
  return (
    ["text_start", "text_delta", "text_end"].includes(event.type) ||
    (["toolcall_start", "toolcall_delta", "toolcall_end"].includes(event.type) &&
      (isOwnerTellCall(content[event.contentIndex ?? -1]) ||
        isQuietEndingCall(content[event.contentIndex ?? -1])))
  );
}

function wordsAreOver(
  message: AssistantMessage,
  event: {
    readonly type: string;
    readonly assistantMessageEvent?: { readonly type: string; readonly contentIndex?: number };
  },
): boolean {
  if (message.content.some(isQuietEndingCall)) return false;
  if (event.type === "message_end")
    return message.stopReason !== "error" && message.stopReason !== "aborted";
  const { type = "", contentIndex = -1 } = event.assistantMessageEvent ?? {};
  const part = message.content[contentIndex];
  return (
    ["toolcall_start", "toolcall_end"].includes(type) &&
    part?.type === "toolCall" &&
    part.name !== ""
  );
}

export interface AnswersInTime {
  readonly applies: (request: RuntimeRequest) => Promise<boolean>;
  readonly otherRoute: (modelRef: string) => string | undefined;
  readonly tellThought?: (
    asked: { readonly question: string; readonly thought: string; readonly modelRef: string },
    signal: AbortSignal,
  ) => Promise<string | null>;
  readonly onThoughtTold?: (request: RuntimeRequest, words: string | null) => void;
  readonly onOtherRouteAsked?: (request: RuntimeRequest, modelRef: string) => void;
  readonly onThinkingStopped?: (request: RuntimeRequest) => void;
  readonly limits?: ThinkingLimits;
  readonly inCalls?: {
    readonly firstRoute: (modelRef: string) => string | undefined;
    readonly onAskedAgain?: (request: RuntimeRequest, modelRef: string) => void;
    readonly limits?: CallLimits;
  };
}

export interface AsksAhead {
  readonly admission: (
    asked: Pick<RuntimeRequest, "ownerId" | "agentId" | "runId" | "threadId">,
  ) => {
    readonly executionLease: RuntimeRequest["executionLease"];
    readonly admission: ModelInvocationAdmissionResolver;
  };
  readonly madeWay?: (request: RuntimeRequest) => Promise<boolean>;
  readonly onSettled?: (runId: string, outcome: AheadOutcome) => void;
}

export interface PiAgentRuntimeAdapterDependencies {
  readonly egress: ModelEgress;
  readonly toolRefusalLimits?: PiToolRefusalLimits;
  readonly projection: RuntimeProjectionPort;
  readonly promptBundles?: RuntimePromptBundlePort;
  readonly continuations?: RuntimeContinuationPort;
  readonly tools: RuntimeToolPort;
  readonly models: PiModelBindingPort;
  readonly resources?: PiRuntimeResourcePort;
  readonly cwd: string;
  readonly toolsRunInComputer?: boolean;
  readonly agentDir?: string;
  readonly timeZone: OwnerTimeZoneReader;
  readonly now?: () => string;
  readonly admission?: ModelInvocationAdmissionResolver;
  readonly logicalSlot: (request: RuntimeRequest, ordinal: number) => string;
  readonly turnId?: (request: RuntimeRequest, turnIndex: number) => RuntimeTurnId;
  readonly createSession?: (
    options: CreateAgentSessionOptions,
  ) => Promise<CreateAgentSessionResult>;
  readonly measure?: <T>(runId: string, name: string, work: () => Promise<T>) => Promise<T>;
  readonly account?: (runId: RuntimeRequest["runId"]) => Promise<RunAccount>;
  readonly endings?: RunEndingReviewPort;
  readonly openingWords?: OpeningWordsPort;
  readonly onRunEvent?: (event: RuntimeEvent) => Promise<void>;
  readonly onAssistantText?: (
    request: RuntimeRequest,
    message: { readonly timestamp: unknown; readonly text: string },
  ) => void;
  readonly onAssistantTextOver?: (
    request: RuntimeRequest,
    message: { readonly timestamp: unknown },
  ) => void;
  readonly onToolCallProgress?: (
    request: RuntimeRequest,
    progress: RuntimeToolCallProgress,
  ) => void;
  readonly onModelAdmissionFailed?: (
    request: RuntimeRequest,
    failure: { readonly code: string; readonly reason: string | null },
  ) => void;
  readonly onCompactionSummaryRequest?: (
    request: RuntimeRequest,
    summary: { readonly sharedHead: boolean },
  ) => void;
  readonly summaryFromRecord?: (threadId: string) => Promise<string | undefined>;
  readonly cacheRetention?: (request: RuntimeRequest) => Promise<CacheRetention | undefined>;
  readonly cacheKeepalive?: {
    readonly turnStarted: (request: RuntimeRequest) => () => void;
    readonly keptWarmUntil: (request: RuntimeRequest) => Promise<number | undefined>;
    readonly remember: (request: RuntimeRequest, snapshot: CacheKeepaliveSnapshot) => Promise<void>;
    readonly onFailure: (error: unknown) => void;
  };
  readonly calls?: RunInCallPort;
  readonly asksAhead?: AsksAhead;
  readonly onCallWrittenInThought?: (request: RuntimeRequest) => void;
  readonly onWentRoundInCircles?: (
    request: RuntimeRequest,
    dropped: { readonly timestamp: unknown; readonly characters: number; readonly again: boolean },
  ) => void;
  readonly onAskedAgainWithRecall?: (request: RuntimeRequest) => void;
  readonly onModelStreamResent?: (
    request: RuntimeRequest,
    failure: { readonly code: string; readonly message: string },
  ) => void;
  readonly onModelStreamFailed?: (
    request: RuntimeRequest,
    failure: { readonly code: string; readonly message: string },
  ) => void;
  readonly onModelResponse?: (request: AdmittedRequest, response: ModelResponse) => void;
  readonly modelFallback?: PiModelFallback;
  readonly answersInTime?: AnswersInTime;
  readonly usage?: {
    readonly store: ModelUsageStorePort;
    readonly texts?: ModelRequestTextKeeperPort;
    readonly onFailure: (error: unknown) => void;
  };
}

const KNOWN_IGNORED_EVENTS = new Set([
  "agent_end",
  "queue_update",
  "compaction_start",
  "entry_appended",
  "session_info_changed",
  "thinking_level_changed",
  "auto_retry_start",
  "auto_retry_end",
  "summarization_retry_scheduled",
  "summarization_retry_attempt_start",
  "summarization_retry_finished",
  "bash_execution_update",
  "tool_execution_update",
]);

export const contentBoundaries = {
  thinking_start: { field: "thinkingBoundary", value: { phase: "started" } },
  thinking_end: { field: "thinkingBoundary", value: { phase: "ended" } },
  text_start: { field: "outputBoundary", value: { kind: "text" } },
  toolcall_start: { field: "outputBoundary", value: { kind: "toolCall" } },
} as const;

const PROGRESS_LABEL_ARGUMENTS = [
  TOOL_ACTIVITY_PARAMETER_NAME,
  TOOL_ACTIVITY_ICON_PARAMETER_NAME,
] as const;
const PROGRESS_LABEL_MAX_LENGTH = 200;

function argumentBytes(value: unknown, key?: string): number {
  if (key === "path" || (PROGRESS_LABEL_ARGUMENTS as readonly (string | undefined)[]).includes(key))
    return 0;
  if (typeof value === "string") return Buffer.byteLength(value, "utf8");
  if (value === null || typeof value !== "object") return 0;
  return Object.entries(value).reduce(
    (total, [entryKey, entry]) => total + argumentBytes(entry, entryKey),
    0,
  );
}

function progressArguments(
  value: Readonly<Record<string, unknown>> | undefined,
): Record<string, string> {
  const kept: Record<string, string> = {};
  for (const key of ["path", ...PROGRESS_LABEL_ARGUMENTS]) {
    const entry = value?.[key];
    if (typeof entry === "string")
      kept[key] = [...entry].slice(0, PROGRESS_LABEL_MAX_LENGTH).join("");
  }
  return kept;
}

function withToolCallProgress<T extends { readonly role: string }>(message: T): T {
  if (message.role !== "assistant") return message;
  const assistant = message as unknown as AssistantMessage;
  return {
    ...message,
    content: assistant.content.map((block) => {
      if (block.type !== "toolCall") return block;
      const partial = (block as { readonly partialArgs?: unknown }).partialArgs;
      return {
        type: "toolCall",
        id: block.id,
        name: block.name,
        arguments: progressArguments(block.arguments),
        streaming: {
          characters:
            typeof partial === "string"
              ? partial.length
              : JSON.stringify(block.arguments ?? {}).length,
          bytes: argumentBytes(block.arguments),
        },
      };
    }),
  };
}

export interface RuntimeToolCallProgress {
  readonly timestamp: unknown;
  readonly calls: readonly {
    readonly id: string;
    readonly name: string;
    readonly arguments: Readonly<Record<string, unknown>>;
    readonly bytes: number;
    readonly content?: string;
  }[];
}

function writtenContent(message: { readonly role: string }, id: string): string | undefined {
  const block = (message as unknown as AssistantMessage).content.find(
    (entry) => entry.type === "toolCall" && entry.id === id,
  ) as { readonly arguments?: Readonly<Record<string, unknown>> } | undefined;
  const content = block?.arguments?.["content"];
  return typeof content === "string" ? content : undefined;
}

export function toolCallProgress(message: { readonly role: string }): RuntimeToolCallProgress {
  const streamed = withToolCallProgress(message) as unknown as {
    readonly timestamp?: unknown;
    readonly content?: readonly unknown[];
  };
  const calls: RuntimeToolCallProgress["calls"][number][] = [];
  for (const block of streamed.content ?? []) {
    const call = block as {
      readonly type?: unknown;
      readonly id?: unknown;
      readonly name?: unknown;
      readonly arguments?: Readonly<Record<string, unknown>>;
      readonly streaming?: { readonly bytes?: unknown };
    };
    if (
      call.type !== "toolCall" ||
      typeof call.id !== "string" ||
      typeof call.name !== "string" ||
      UNLISTED_TOOLS.has(call.name)
    )
      continue;
    const content = writtenContent(message, call.id);
    calls.push({
      id: call.id,
      name: call.name,
      arguments: call.arguments ?? {},
      bytes: typeof call.streaming?.bytes === "number" ? call.streaming.bytes : 0,
      ...(content === undefined ? {} : { content }),
    });
  }
  return { timestamp: streamed.timestamp, calls };
}

export function messageProgress(
  message: AssistantMessage,
  event: { readonly type: string; readonly contentIndex?: number } | undefined,
): RuntimeMessageProgress {
  const streamed = withToolCallProgress(message) as unknown as {
    readonly content: readonly Record<string, unknown>[];
  };
  const boundary =
    event && Object.hasOwn(contentBoundaries, event.type)
      ? contentBoundaries[event.type as keyof typeof contentBoundaries]
      : undefined;
  const contentIndex = event?.contentIndex ?? 0;
  return {
    timestamp: message.timestamp,
    model: message.model,
    content: streamed.content.map((block) =>
      block["type"] === "toolCall"
        ? (block as unknown as RuntimeMessageProgress["content"][number])
        : { type: block["type"] === "thinking" ? "thinking" : "text" },
    ),
    ...(boundary?.field === "thinkingBoundary"
      ? { thinkingBoundary: { phase: boundary.value.phase, contentIndex } }
      : {}),
    ...(boundary?.field === "outputBoundary"
      ? { outputBoundary: { kind: boundary.value.kind, contentIndex } }
      : {}),
  };
}

function rejectedBeforeRun(result: unknown): unknown {
  const shown = result && typeof result === "object" ? (result as Record<string, unknown>) : {};
  const details =
    shown["details"] && typeof shown["details"] === "object"
      ? (shown["details"] as Record<string, unknown>)
      : {};
  return {
    ...shown,
    details: {
      ...details,
      productOutcome: "failed",
      dispatchState: "not_sent",
      errorCode: "TOOL_REJECTED_BEFORE_RUN" satisfies ToolFailureCode,
    },
  };
}

interface RunLogPointers {
  assistantRef: PayloadRef | undefined;
  readonly toolEndedAt: Map<string, string>;
  readonly toolsStarted: Set<string>;
}

const EMPTY_RESOURCES: AuthorizedPiResources = Object.freeze({
  extensionPaths: Object.freeze([]),
  skillPaths: Object.freeze([]),
  promptTemplatePaths: Object.freeze([]),
});

function safeArguments(value: unknown): RuntimeToolInvocation["arguments"] {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return {};
  return value as RuntimeToolInvocation["arguments"];
}

function sameExecutionLeaseClaim(
  left: RuntimeRequest["executionLease"],
  right: RuntimeRequest["executionLease"],
): boolean {
  return (
    left.executionLeaseId === right.executionLeaseId &&
    left.expectedLeaseRevision === right.expectedLeaseRevision &&
    left.authorityLeaseId === right.authorityLeaseId &&
    left.authorityFencingToken === right.authorityFencingToken &&
    left.deploymentId === right.deploymentId &&
    left.authorityEpoch === right.authorityEpoch &&
    left.fencingToken === right.fencingToken &&
    left.consumerId === right.consumerId
  );
}

function runtimeFailure(
  request: RuntimeRequest,
  now: string,
  errorCode: string,
  cause: { readonly causeCode?: string } = {},
): RuntimeEvent {
  return { type: "runtime.failed", runId: request.runId, errorCode, ...cause, occurredAt: now };
}

export function historyRecovered(
  request: RuntimeRequest,
  projection: RuntimeProjection,
  now: string,
): RuntimeEvent | undefined {
  return projection.historyRecovery && request.continuationRef === undefined
    ? {
        type: "runtime.history_recovered",
        runId: request.runId,
        ...projection.historyRecovery,
        occurredAt: now,
      }
    : undefined;
}

function toolProgressOutput(
  descriptor: RuntimeToolDescriptor | undefined,
  content: unknown,
): unknown {
  if (descriptor?.definition !== "builtin-coding" && descriptor?.definition !== "builtin-read")
    return content;
  if (!Array.isArray(content) || content.length !== 1) return content;
  const part = content[0];
  if (!part || part.type !== "text" || typeof part.text !== "string") return content;
  try {
    const result = JSON.parse(part.text);
    if (
      !result ||
      result.schemaVersion !== "pi-result.v1" ||
      result.tool !== descriptor.name ||
      !Array.isArray(result.content) ||
      typeof result.isError !== "boolean" ||
      !result.source ||
      typeof result.source.toolCallId !== "string" ||
      result.source.toolCallId.length === 0
    )
      return content;
    const { toolCallId: _invocationId, ...source } = result.source;
    return { ...result, source };
  } catch {
    return content;
  }
}

const PI_CONTEXT_WINDOW_EXHAUSTED = "PI_CONTEXT_WINDOW_EXHAUSTED";
const PI_REQUEST_HEAD_DIVERGED = "PI_REQUEST_HEAD_DIVERGED";
const MIN_CONTEXT_ANSWER_TOKENS = 512;
const TOOL_NOT_LOADED_DETAILS = Object.freeze({
  productOutcome: "failed",
  dispatchState: "not_sent",
  errorCode: "TOOL_NOT_LOADED" satisfies ToolFailureCode,
});
const BACKGROUND_COMMAND_MESSAGE_TYPE = "himawari.background.command";
const OWNER_FOLLOW_UP_MESSAGE_TYPE = "himawari.owner.follow_up";

const POLICY_BLOCKED_TEXT: Readonly<Record<string, string>> = {
  TASK_RESOURCE_AUTHORITY_REQUIRED: TOOL_POLICY_BLOCKED_TASK_MANAGEMENT.text,
  REMINDER_OWNER_SCOPE: TOOL_POLICY_BLOCKED_REMINDER.text,
  MEMORY_RECALL_OWNER_SCOPE: TOOL_POLICY_BLOCKED_MEMORY_RECALL.text,
  FILE_READ_REQUEST_INVALID: TOOL_POLICY_BLOCKED_FILE_REQUEST.text,
  FILE_READ_AUTHORIZATION_UNAVAILABLE: TOOL_POLICY_BLOCKED_FILE_AUTHORIZATION.text,
  GOVERNED_HANDLE_INVALID: TOOL_POLICY_BLOCKED_HANDLE.text,
  OWNER_TELL_QUIET_RUN: OWNER_TELL_QUIET_RUN.text,
  REPLY_SKIP_OWNER_WAITS: REPLY_SKIP_OWNER_WAITS.text,
  END_CALL_NOT_IN_CALL: END_CALL_NOT_IN_CALL.text,
  TALK_ONLY_RUN: TOOL_TALK_ONLY_RUN.text,
};

function policyBlockedText(reasonCode: string): string {
  return Object.hasOwn(POLICY_BLOCKED_TEXT, reasonCode)
    ? (POLICY_BLOCKED_TEXT[reasonCode] as string)
    : TOOL_POLICY_BLOCKED_OTHER.text;
}

const SAID_OR_QUIET_DONE = {
  "owner-tell": OWNER_TELL_DONE.text,
  "reply-skip": REPLY_SKIP_DONE.text,
  "end-call": END_CALL_DONE.text,
} as const;

const ROUND_MESSAGE_TYPE = "himawari.round.finished";
const REPLIES_AFTER_TOOLS_REFUSED = 3;
const TOOL_LOOP_STOPPED_MESSAGE_TYPE = "himawari.tool-loop.stopped";
const TOOL_PATH_CLOSED_MESSAGE_TYPE = "himawari.tool-path.closed";
const GO_ON_MESSAGE_TYPE = "himawari.run.go-on";
const THINKING_STOPPED_MESSAGE_TYPE = "himawari.thinking.stopped";
const CALL_WRITTEN_IN_THOUGHT_MESSAGE_TYPE = "himawari.call.written-in-thought";
const WENT_ROUND_IN_CIRCLES_MESSAGE_TYPE = "himawari.went-round-in-circles";
const THINKS_AS_LONG_AS_ASKED: ReadonlySet<string | undefined> = new Set(["high", "xhigh", "max"]);

interface RunRound {
  activeAt: number;
  note?: RuntimeRoundNote | undefined;
  refuseTools?: string;
  repliesAfterRefusal: number;
}

function roundMessage(note: RuntimeRoundNote) {
  return {
    customType: ROUND_MESSAGE_TYPE,
    content: note.modelContent,
    display: false,
    details: {},
  };
}

function toolPathClosedMessage() {
  return {
    customType: TOOL_PATH_CLOSED_MESSAGE_TYPE,
    content: CHAT_TOOL_PATH_CLOSED.text,
    display: false,
    details: {},
  };
}

function goOnMessage(content: string) {
  return { customType: GO_ON_MESSAGE_TYPE, content, display: false, details: {} };
}

function thinkingStoppedMessage({ thought }: InterruptedDraft): SteeredMessage {
  return {
    customType: THINKING_STOPPED_MESSAGE_TYPE,
    content: stoppedThinkingNote(thought),
    display: false,
    details: {},
  };
}

function callWrittenInThoughtMessage({ thought }: InterruptedDraft): SteeredMessage {
  return {
    customType: CALL_WRITTEN_IN_THOUGHT_MESSAGE_TYPE,
    content: callWrittenInThoughtNote(thought),
    display: false,
    details: {},
  };
}

function wentRoundInCirclesMessage(): SteeredMessage {
  return {
    customType: WENT_ROUND_IN_CIRCLES_MESSAGE_TYPE,
    content: WENT_ROUND_IN_CIRCLES.text,
    display: false,
    details: {},
  };
}

function callsTool(message: AssistantMessage): boolean {
  return message.content.some((part) => part.type === "toolCall");
}

function onlyEndsQuietly(message: AssistantMessage): boolean {
  return (
    callsTool(message) &&
    message.content.every((part) => part.type !== "toolCall" || isQuietEndingCall(part))
  );
}

type EndedByTool =
  | { readonly how: "closed"; readonly words: string }
  | { readonly how: "answered" }
  | { readonly how: "skipped" }
  | { readonly how: "hung_up" };

type QuietEnding = Extract<EndedByTool, { readonly how: "skipped" | "hung_up" }>;

function endsQuietly(ending: EndedByTool | undefined): ending is QuietEnding {
  return ending?.how === "skipped" || ending?.how === "hung_up";
}

function quietAnswer(how: QuietEnding["how"], worked: boolean): string {
  if (how === "hung_up") return CALL_HUNG_UP;
  return worked ? NOTHING_SAID : PASSED_OVER;
}

function beforeLastGoOn(messages: AgentSession["messages"]): AgentSession["messages"] {
  const note = messages.findLastIndex(
    (message) => message.role === "custom" && message.customType === GO_ON_MESSAGE_TYPE,
  );
  return note < 0 ? messages : messages.slice(0, note);
}

function toolLoopStoppedMessage() {
  return {
    customType: TOOL_LOOP_STOPPED_MESSAGE_TYPE,
    content: CHAT_TOOL_LOOP_STOPPED.text,
    display: false,
    details: {},
  };
}

type SteeredMessage = Parameters<AgentSession["sendCustomMessage"]>[0];

type RecalledBlocks = Awaited<NonNullable<RuntimeProjection["recallOnItsWay"]>>;

function steerIntoRound(session: AgentSession, message: SteeredMessage): void {
  session.agent.steer({ role: "custom", ...message, timestamp: Date.now() });
}

function steeredMessageKey(message: { readonly customType: string; readonly details?: unknown }) {
  return JSON.stringify([message.customType, message.details]);
}

const RETIRED_TOOL_CAPABILITY_REF = "runtime.tool.retired";
const RETIRED_TOOL_REASON = "TOOL_RETIRED" satisfies ToolFailureCode;

function withRetiredTools(
  offered: readonly RuntimeToolDescriptor[],
  frozenTools: string,
): readonly RuntimeToolDescriptor[] {
  const frozen = JSON.parse(frozenTools) as Pick<
    Extract<RuntimeToolDescriptor, { readonly description: string }>,
    "name" | "description" | "parameters"
  >[];
  const byName = new Map(offered.map((descriptor) => [descriptor.name as string, descriptor]));
  if (frozen.every(({ name }) => byName.has(name))) return offered;
  const frozenNames = new Set(frozen.map(({ name }) => name));
  return [
    ...frozen.map(
      ({ name, description, parameters }): RuntimeToolDescriptor =>
        byName.get(name) ?? {
          name,
          description,
          parameters,
          capabilityRef: RETIRED_TOOL_CAPABILITY_REF,
          executionMode: "parallel",
        },
    ),
    ...offered.filter(({ name }) => !frozenNames.has(name)),
  ];
}

function offersWaitingTool(
  descriptors: readonly RuntimeToolDescriptor[],
  batch: RestoredPiToolBatch,
): boolean {
  const waiting = batch.assistant.content.find(
    (part) => part.type === "toolCall" && part.id === batch.waitingToolCallId,
  );
  return waiting?.type === "toolCall" && descriptors.some(({ name }) => name === waiting.name);
}

function backgroundCommandMessage(notice: RuntimeBackgroundCommandNotice): SteeredMessage {
  return {
    customType: BACKGROUND_COMMAND_MESSAGE_TYPE,
    content: notice.modelContent,
    display: false,
    details: { taskRef: notice.taskRef },
  };
}

function followUpMessage(note: RuntimeSteerNote): SteeredMessage {
  return {
    customType: OWNER_FOLLOW_UP_MESSAGE_TYPE,
    content:
      note.images?.length || note.livePicture
        ? [
            {
              type: "text" as const,
              text: note.livePicture
                ? withPictureNotes(`${note.modelContent}\n\n${CHAT_LIVE_PICTURE.text}`, [
                    note.livePicture,
                  ])
                : note.modelContent,
            },
            ...(note.images ?? []).map(imageBlock),
            ...(note.livePicture ? [imageBlock(note.livePicture)] : []),
          ]
        : note.modelContent,
    display: false,
    details: { ref: note.ref, ...(note.fromSystem ? { fromSystem: true } : {}) },
  };
}

const MODEL_REQUEST_MAX_RETRIES = 2;
const MODEL_REQUEST_MAX_RETRY_DELAY_MS = 10_000;

function providerStatusOf(errorMessage: string | undefined): string | undefined {
  const message = errorMessage ?? "";
  return (
    /^(\d{3})(?:\s|:)/.exec(message)?.[1] ??
    /^Server requested \d+s retry delay \(max: \d+s\)\. (\d{3})(?:\s|:)/.exec(message)?.[1]
  );
}

const MODEL_REFUSAL_CODES = {
  key_rejected: "PI_MODEL_KEY_REJECTED",
  quota_exceeded: "PI_MODEL_QUOTA_EXCEEDED",
  refused: "PI_MODEL_REFUSED",
  gone: "PI_MODEL_GONE",
} as const satisfies Readonly<Record<ModelRefusalReason, string>>;
const PROVIDER_STATUS_CAUSE = "PROVIDER_STATUS_";
const MODEL_REFUSAL_FAILURES: ReadonlySet<string> = new Set(Object.values(MODEL_REFUSAL_CODES));

function modelRefusalOf(
  errorMessage: string | undefined,
  answered: ModelResponse | undefined,
): ModelRefusalReason | null {
  const status = providerStatusOf(errorMessage);
  if (status === undefined) return null;
  return answered?.refusal != null && String(answered.status) === status
    ? answered.refusal.reason
    : readProviderRefusal(Number(status), "").reason;
}

const LINE_FAILURE_CODES = {
  cut: "PI_MODEL_STREAM_CUT",
  unreachable: "PI_MODEL_UNREACHABLE",
} as const satisfies Readonly<Record<LineFailure, string>>;

export type ModelFailureCode =
  | (typeof MODEL_REFUSAL_CODES)[ModelRefusalReason]
  | (typeof LINE_FAILURE_CODES)[LineFailure]
  | typeof PI_CONTEXT_WINDOW_EXHAUSTED
  | typeof PI_REQUEST_HEAD_DIVERGED
  | "PI_MODEL_RATE_LIMITED"
  | "PI_MODEL_UNAVAILABLE"
  | "PI_MODEL_CALL_BLOCKED"
  | "PI_MODEL_ERROR";

function heldBackByUs(errorMessage: string | undefined): boolean {
  return (
    errorMessage !== undefined &&
    (errorMessage.startsWith("Model invocation ") || errorMessage.startsWith("Model budget "))
  );
}

function refusedForAnUnknownReason(
  errorMessage: string | undefined,
  answered: ModelResponse | undefined,
): boolean {
  const status = providerStatusOf(errorMessage);
  return (
    status !== undefined &&
    refusedWithoutReason(Number(status), { reason: modelRefusalOf(errorMessage, answered) })
  );
}

export function modelFailureCode(
  errorMessage: string | undefined,
  answered: ModelResponse | undefined,
): ModelFailureCode {
  if (errorMessage === PI_CONTEXT_WINDOW_EXHAUSTED) return PI_CONTEXT_WINDOW_EXHAUSTED;
  const refused = modelRefusalOf(errorMessage, answered);
  if (refused !== null) return MODEL_REFUSAL_CODES[refused];
  const status = providerStatusOf(errorMessage);
  if (status === "429") return "PI_MODEL_RATE_LIMITED";
  if (status !== undefined && Number(status) >= 500 && Number(status) <= 599)
    return "PI_MODEL_UNAVAILABLE";
  if (status !== undefined) return "PI_MODEL_ERROR";
  if (errorMessage === PI_REQUEST_HEAD_DIVERGED) return PI_REQUEST_HEAD_DIVERGED;
  if (heldBackByUs(errorMessage)) return "PI_MODEL_CALL_BLOCKED";
  const line = lineFailureOf(errorMessage, answered?.status);
  return line === null ? "PI_MODEL_ERROR" : LINE_FAILURE_CODES[line];
}

export function modelFailureCause(errorMessage: string | undefined): {
  readonly causeCode?: string;
} {
  const status = providerStatusOf(errorMessage);
  return status === undefined ? {} : { causeCode: `${PROVIDER_STATUS_CAUSE}${status}` };
}

async function stillUnavailable(fallback: PiModelFallback, modelRef: string): Promise<boolean> {
  if ((await fallback.unavailable(modelRef)) === undefined) return false;
  await fallback.recheck(modelRef);
  return (await fallback.unavailable(modelRef)) !== undefined;
}

async function withProviderWords(
  event: RuntimeEvent,
  fallback: PiModelFallback | undefined,
  chosenModelRef: string,
  servingModelRef: string,
): Promise<RuntimeEvent> {
  if (event.type !== "runtime.failed") return event;
  const unexplained =
    event.errorCode === "PI_MODEL_ERROR" &&
    refusedWithoutReason(Number(event.causeCode?.slice(PROVIDER_STATUS_CAUSE.length)), null);
  if (!unexplained && !MODEL_REFUSAL_FAILURES.has(event.errorCode)) return event;
  const refusal = await fallback?.unavailable(servingModelRef);
  if (fallback === undefined || refusal === undefined) return event;
  const defaultRef = fallback.fallbackRef();
  const defaultAlsoRefused =
    defaultRef !== undefined &&
    defaultRef !== chosenModelRef &&
    (defaultRef === servingModelRef || (await fallback.unavailable(defaultRef)) !== undefined);
  return {
    ...event,
    ...(unexplained ? { errorCode: MODEL_REFUSAL_CODES[refusal.reason] } : {}),
    refusal: defaultAlsoRefused ? { ...refusal, defaultAlsoRefused: true } : refusal,
  };
}

export function loggableModelFailure(errorMessage: string | undefined): string {
  const message = errorMessage ?? "";
  if (heldBackByUs(message) || message === PI_REQUEST_HEAD_DIVERGED) return message;
  const status = providerStatusOf(message);
  return status === undefined
    ? (lineFailureWords(message) ?? "provider_message_withheld")
    : `provider_status_${status}`;
}

function epoch(occurredAt: string): number {
  const timestamp = Date.parse(occurredAt);
  if (!Number.isFinite(timestamp)) throw new TypeError("RUNTIME_PROJECTION_INVALID_TIMESTAMP");
  return timestamp;
}

function textContent(
  content: readonly RuntimeProjectionContent[],
): Extract<RuntimeProjectionContent, { readonly type: "text" }>[] {
  return content.filter(
    (item): item is Extract<RuntimeProjectionContent, { readonly type: "text" }> =>
      item.type === "text",
  );
}

function projectedMessage(message: RuntimeProjectionMessage, model: Model<Api>): Message {
  const timestamp = epoch(message.occurredAt);
  if (message.role === "user") {
    if (message.content.some((item) => item.type !== "text")) {
      throw new TypeError("RUNTIME_PROJECTION_INVALID_USER_CONTENT");
    }
    const projected: UserMessage = {
      role: "user",
      content: textContent(message.content).map(({ text }) => ({ type: "text", text })),
      timestamp,
    };
    return projected;
  }
  if (message.role === "tool_result") {
    const projected: ToolResultMessage = {
      role: "toolResult",
      toolCallId: message.toolCallId,
      toolName: message.toolName,
      content: message.content.map(({ text }) => ({ type: "text", text })),
      isError: message.isError,
      timestamp,
    };
    return projected;
  }
  const projected: AssistantMessage = {
    role: "assistant",
    content: message.content.map((item) =>
      item.type === "text"
        ? { type: "text" as const, text: item.text }
        : {
            type: "toolCall" as const,
            id: item.id,
            name: item.name,
            arguments: structuredClone(item.arguments),
          },
    ),
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: message.stopReason ?? "stop",
    timestamp,
  };
  return projected;
}

type PiToolDefinitionText = Pick<
  ToolDefinition,
  | "name"
  | "label"
  | "description"
  | "parameters"
  | "promptSnippet"
  | "promptGuidelines"
  | "constrainedSampling"
>;

function frozenToolText(definition: PiToolDefinitionText) {
  return {
    name: definition.name,
    label: definition.label,
    description: definition.description,
    parameters: definition.parameters,
    ...(definition.promptSnippet === undefined ? {} : { promptSnippet: definition.promptSnippet }),
    ...(definition.promptGuidelines === undefined
      ? {}
      : { promptGuidelines: definition.promptGuidelines }),
    ...(definition.constrainedSampling === undefined
      ? {}
      : { constrainedSampling: definition.constrainedSampling }),
  };
}

function providerTool(
  definition: Pick<Tool, "name" | "description" | "parameters" | "constrainedSampling">,
): Tool {
  return {
    name: definition.name,
    description: definition.description,
    parameters: definition.parameters,
    ...(definition.constrainedSampling === undefined
      ? {}
      : { constrainedSampling: definition.constrainedSampling }),
  };
}

function productSystemPrompt(
  systemInstruction: string,
  tools: readonly PiToolDefinitionText[],
  deferred: readonly PiToolDefinitionText[] = [],
): string {
  const snippets = tools.flatMap(({ name, promptSnippet }) =>
    promptSnippet ? [`- ${name}: ${promptSnippet}`] : [],
  );
  const guidelines = [
    ...new Set(
      tools.flatMap(({ promptGuidelines }) =>
        (promptGuidelines ?? []).map((guideline) => guideline.trim()).filter(Boolean),
      ),
    ),
  ];
  const { rest, soul } = splitSoul(systemInstruction);
  return [
    rest,
    CHAT_TURN_MATERIAL_RULES.text,
    ...(snippets.length > 0 ? [[CHAT_TOOL_SNIPPETS_HEADER.text, ...snippets].join("\n")] : []),
    ...(guidelines.length > 0
      ? [
          [
            CHAT_TOOL_GUIDELINES_HEADER.text,
            ...guidelines.map((guideline) => `- ${guideline}`),
          ].join("\n"),
        ]
      : []),
    ...(deferred.length > 0
      ? [
          [
            CHAT_DEFERRED_TOOLS_HEADER.text,
            ...deferred.map((tool) => `- ${tool.name}: ${toolPurpose(tool)}`),
          ].join("\n"),
        ]
      : []),
    ...processIconsSection(tools),
    ...(soul === undefined ? [] : [soul]),
  ].join("\n\n");
}

function localWeekday(occurredAt: string, timeZone: string): string {
  return new Intl.DateTimeFormat("zh-CN", { timeZone, weekday: "long" }).format(
    new Date(occurredAt),
  );
}

function turnTime(occurredAt: string, zone: OwnerTimeZoneReader): string {
  const timeZone = zone.current();
  const time = ownerLocalTimestamp(occurredAt, timeZone);
  const weekday = localWeekday(occurredAt, timeZone);
  return zone.known()
    ? renderPrompt(CHAT_TURN_TIME, { timeZone, localTime: time, weekday })
    : renderPrompt(CHAT_TURN_TIME_ZONE_UNKNOWN, { utcTime: time, weekday });
}

function environmentSending(systemPrompt: string, timeZone: string): RuntimeEnvironmentSending {
  return {
    timeZone,
    bySection: systemPrompt.includes(CHAT_CAPABILITIES_RUNTIME_ENVIRONMENT.text),
  };
}

function turnPrompt(
  projection: RuntimeProjection,
  zone: OwnerTimeZoneReader,
  systemPrompt: string,
): string {
  const timeZone = zone.current();
  const { blocks: withoutEnvironment, environment } = splitRuntimeEnvironment(
    projection,
    environmentSending(systemPrompt, timeZone),
  );
  const { blocks, snapshot, changes } = splitMemorySnapshot({
    ...projection,
    contextBlocks: withoutEnvironment,
  });
  const onlyChanged = systemPrompt.includes(CHAT_TURN_MATERIAL_RULES.text);
  const material = onlyChanged
    ? materialToAttach(blocks, projection.nativeHistory?.messages ?? [], timeZone)
    : blocks.map((block) => sentMaterial(block, timeZone));
  const skills = skillChangesToAttach({
    current: projection.systemInstruction,
    frozen: systemPrompt,
    messages: projection.nativeHistory?.messages ?? [],
  });
  const soul = soulToAttach({
    current: projection.systemInstruction,
    frozen: systemPrompt,
    messages: projection.nativeHistory?.messages ?? [],
  });
  const { content: words, from, livePicture } = projection.prompt;
  const history = projection.nativeHistory?.messages ?? [];
  const reminder =
    from !== "outside" && systemPrompt.includes(CHAT_SPEAK_BEFORE_TOOLS) && !saidInCall(words)
      ? speakFirstReminder(history)
      : undefined;
  const callRules = from === "outside" ? undefined : callRulesToAttach(words, history);
  const sightRules = livePicture ? sightRulesToAttach(history) : undefined;
  return [
    "<himawari-context>",
    ...(onlyChanged ? [] : [CHAT_TURN_CONTEXT_PREFACE.text]),
    turnTime(projection.prompt.occurredAt, zone),
    ...(snapshot ? [sentMaterial(snapshot, timeZone)] : []),
    ...material,
    ...(skills === undefined ? [] : [skills]),
    ...(soul === undefined ? [] : [soul]),
    ...(changes ? [sentMaterial(changes, timeZone)] : []),
    ...(environment ? [environment] : []),
    ...(reminder === undefined ? [] : [reminder]),
    "</himawari-context>",
    "",
    ...(callRules === undefined ? [] : [callRules, ""]),
    ...(sightRules === undefined ? [] : [sightRules, ""]),
    ...(from === "outside"
      ? ["<outside-events>", localizeUtcInstants(words, timeZone), "</outside-events>"]
      : ["<owner-message>", words, "</owner-message>"]),
    ...(livePicture ? ["", withPictureNotes(CHAT_LIVE_PICTURE.text, [livePicture])] : []),
  ].join("\n");
}

function frozenHead(systemPrompt: string, tools: Tool[]): SystemMessage {
  return (
    createInitialSystemMessage(systemPrompt, tools) ?? {
      role: "system",
      content: "",
      timestamp: 0,
    }
  );
}

function himawariRequestHead(
  messages: ContextWithSystemEvent["messages"],
  head: SystemMessage,
): ContextWithSystemEvent["messages"] | undefined {
  return requestTranscript(messages, head);
}

function himawariRequestContext(
  requested: TranscriptContext,
  head: SystemMessage,
): Context | undefined {
  const [first, ...rest] = requested.messages;
  if (!isDeepStrictEqual(first, head)) return undefined;
  if (rest.some((message) => message.role === "system" && !isToolChange(message))) return undefined;
  const systemPrompt = typeof head.content === "string" ? head.content : "";
  return { systemPrompt, tools: head.toolsAdded ?? [], messages: rest };
}

function himawariSummaryContext(requested: TranscriptContext): Context | undefined {
  if (getCurrentTools(requested.messages).length > 0) return undefined;
  const [first, ...rest] = requested.messages;
  if (first?.role !== "system" || typeof first.content !== "string") return undefined;
  return {
    systemPrompt: first.content,
    tools: [],
    messages: rest.filter((message) => message.role !== "system"),
  };
}

const THINKING_IN_CALL = "low";
const NEVER_SENT_AWAY = Promise.resolve(false);

const NOTHING_USED: AssistantMessage["usage"] = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

export function requestWithHistory(
  model: Model<Api>,
  lastRequest: Context,
  history: readonly unknown[],
): Context {
  return requestAfterCompaction(
    lastRequest,
    history,
    compactionSettings(model).getCompactionKeepRecentTokens(model),
  );
}

function compactionSettings(model: Model<Api>, compactsAhead = false): SettingsManager {
  return SettingsManager.inMemory(
    {
      compaction: {
        enabled: true,
        modelOverrides: compactsAhead ? {} : compactionModelOverrides(model),
      },
      retry: { enabled: false, maxRetries: 0 },
      steeringMode: "all",
      cacheWarming: "streaming",
      defaultTools: [],
    },
    { projectTrusted: false },
  );
}

function piSessionId(request: RuntimeRequest): string {
  const conversation =
    request.threadId === null
      ? ["pi-session.v1", request.ownerId, request.agentId, request.sessionId, request.threadId]
      : ["pi-thread.v1", request.ownerId, request.agentId, request.threadId];
  return `himawari-${createHash("sha256").update(JSON.stringify(conversation)).digest("hex")}`;
}

function summaryOptions(
  request: RuntimeRequest,
  session: AgentSession | undefined,
  retention: CacheRetention | undefined,
): SimpleStreamOptions {
  const level = session?.thinkingLevel;
  return {
    sessionId: piSessionId(request),
    ...(level === undefined || level === "off" ? {} : { reasoning: level }),
    ...(retention === undefined ? {} : { cacheRetention: retention }),
  };
}

function prehydrateSession(
  request: RuntimeRequest,
  projection: RuntimeProjection,
  model: Model<Api>,
  cwd: string,
  head: SystemMessage,
  earlierLeftOut: boolean,
): SessionManager {
  const sessionManager = SessionManager.inMemory(cwd, { id: piSessionId(request) });
  sessionManager.appendMessage(head);
  if (projection.nativeHistory) {
    for (const message of withoutToolsKeptThroughCompaction(
      nativeHistoryMessages(projection.nativeHistory.messages),
    ))
      sessionManager.appendMessage(message);
    if (projection.stepsGoOnAside)
      for (const { id, name, askedAt } of stepsWithoutResult(projection.nativeHistory.messages))
        sessionManager.appendMessage({
          role: "toolResult",
          toolCallId: id,
          toolName: name,
          content: [{ type: "text", text: STEP_GOES_ON_ASIDE.text }],
          isError: false,
          timestamp: askedAt,
        });
  }
  if (projection.interruptedRunId)
    sessionManager.appendCustomMessageEntry("himawari.turn_aborted", CHAT_TURN_ABORTED.text, false);
  if (earlierLeftOut)
    sessionManager.appendCustomMessageEntry(
      "himawari.earlier_talk_left_out",
      CHAT_EARLIER_TALK_LEFT_OUT.text,
      false,
    );
  const piEntryByProductMessage = new Map<string, string>();
  for (const message of projection.history) {
    if (piEntryByProductMessage.has(message.id)) {
      throw new TypeError("RUNTIME_PROJECTION_DUPLICATE_MESSAGE_ID");
    }
    piEntryByProductMessage.set(
      message.id,
      sessionManager.appendMessage(projectedMessage(message, model)),
    );
  }
  if (projection.compaction !== undefined) {
    const firstKeptEntryId = piEntryByProductMessage.get(projection.compaction.firstKeptMessageId);
    if (firstKeptEntryId === undefined) {
      throw new TypeError("RUNTIME_PROJECTION_COMPACTION_ENTRY_NOT_FOUND");
    }
    if (
      !Number.isSafeInteger(projection.compaction.tokensBefore) ||
      projection.compaction.tokensBefore < 0
    ) {
      throw new TypeError("RUNTIME_PROJECTION_INVALID_TOKEN_COUNT");
    }
    sessionManager.appendCompaction(
      projection.compaction.summary,
      firstKeptEntryId,
      projection.compaction.tokensBefore,
      { source: "himawari-product-checkpoint" },
      true,
    );
  }
  return sessionManager;
}

function authorizedPaths(paths: readonly string[], field: string): string[] {
  if (paths.some((path) => typeof path !== "string" || path.trim().length === 0)) {
    throw new TypeError(`${field} must contain non-empty paths`);
  }
  if (new Set(paths).size !== paths.length) {
    throw new TypeError(`${field} must not contain duplicate paths`);
  }
  return [...paths];
}

type ReportedUsage = Omit<ModelInvocationUsage, "answeredPricing">;

function safePiUsage(message: AssistantMessage): ReportedUsage | undefined {
  const usage = message.usage;
  const inputTokens = usage.input + usage.cacheRead + usage.cacheWrite;
  const outputTokens = usage.output;
  if (
    !Number.isSafeInteger(inputTokens) ||
    inputTokens < 0 ||
    !Number.isSafeInteger(outputTokens) ||
    outputTokens < 0 ||
    !Number.isSafeInteger(usage.input) ||
    usage.input < 0 ||
    !Number.isSafeInteger(usage.cacheRead) ||
    usage.cacheRead < 0 ||
    !Number.isSafeInteger(usage.cacheWrite) ||
    usage.cacheWrite < 0
  ) {
    return undefined;
  }
  return Object.freeze({
    inputTokens,
    outputTokens,
    cacheReadTokens: usage.cacheRead,
    cacheWriteTokens: usage.cacheWrite,
  });
}

function estimatedCallUsage(
  transcript: TranscriptContext,
  partial: AssistantMessage | undefined,
  pricing: ModelInvocationPricing | null,
): ModelInvocationUsage {
  return Object.freeze({
    inputTokens: estimateContextTokens(transcript).tokens,
    outputTokens: partial === undefined ? 0 : estimateMessageTokens(partial),
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    answeredPricing: pricing,
  });
}

function piErrorEvent(
  model: Model<Api>,
  errorMessage: string,
): Extract<AssistantMessageEvent, { readonly type: "error" }> {
  const error: AssistantMessage = {
    role: "assistant",
    content: [],
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "error",
    errorMessage,
    timestamp: Date.now(),
  };
  return { type: "error", reason: "error", error };
}

function admissionFailure(error: unknown): {
  readonly code: string;
  readonly reason: string | null;
} {
  const code =
    error !== null &&
    typeof error === "object" &&
    "code" in error &&
    typeof error.code === "string" &&
    /^[A-Z][A-Z0-9_]{0,127}$/.test(error.code)
      ? error.code
      : error instanceof Error && /^[A-Z][A-Z0-9_]{0,127}$/.test(error.message)
        ? error.message
        : "MODEL_ADMISSION_UNEXPECTED";
  const reason =
    code.startsWith("PORT_") && error instanceof Error ? error.message.slice(0, 160) : null;
  return { code, reason };
}

function failedPiStream(model: Model<Api>, errorMessage: string): AssistantMessageEventStream {
  const stream = createAssistantMessageEventStream();
  stream.push(piErrorEvent(model, errorMessage));
  return stream;
}

function unansweredMessage(model: Model<Api>): AssistantMessage {
  const { errorMessage: _errorMessage, ...message } = piErrorEvent(model, "").error;
  return { ...message, content: [] };
}

function hangsUpMessage(model: Model<Api>): AssistantMessage {
  return {
    ...unansweredMessage(model),
    content: [
      {
        type: "toolCall",
        id: `call_${randomUUID().replaceAll("-", "")}`,
        name: END_CALL_TOOL_NAME,
        arguments: {},
      },
    ],
    stopReason: "toolUse",
  };
}

function deferredPiStream(
  model: Model<Api>,
  start: () => Promise<AssistantMessageEventStream>,
): AssistantMessageEventStream {
  const output = createAssistantMessageEventStream();
  void (async () => {
    try {
      for await (const event of await start()) output.push(event);
    } catch {
      output.push(piErrorEvent(model, "Model request failed"));
    } finally {
      output.end();
    }
  })().catch(() => undefined);
  return output;
}

async function fallbackAtStart(
  fallback: PiModelFallback | undefined,
  chosenModelRef: string,
): Promise<{ readonly modelRef: string; readonly refused: RuntimeModelRefusal } | undefined> {
  if (fallback === undefined) return undefined;
  const refused = await fallback.unavailable(chosenModelRef);
  if (refused === undefined) return undefined;
  const fallbackRef = fallback.fallbackRef();
  if (fallbackRef === undefined || fallbackRef === chosenModelRef) return undefined;
  if ((await fallback.unavailable(fallbackRef)) !== undefined) return undefined;
  void fallback.recheck(chosenModelRef).catch(() => undefined);
  return { modelRef: fallbackRef, refused };
}

type AskedAnswer = NonNullable<
  Awaited<ReturnType<AskedAhead<PiModelBinding, ModelResponse>["take"]>>
>;

interface AnsweringRoute {
  readonly isOther: boolean;
  readonly left: AbortController;
  response?: ModelResponse | undefined;
}

type RunThinking = NonNullable<RuntimeRequest["thinkingLevel"]>;

function fittedThinkingLevel(model: Model<Api>, wanted: string | undefined): RunThinking {
  return closestThinkingLevel(getSupportedThinkingLevels(model), wanted ?? "off") ?? "off";
}

function fittedStreamOptions(
  model: Model<Api>,
  options: SimpleStreamOptions | undefined,
): SimpleStreamOptions | undefined {
  if (options === undefined) return undefined;
  const fitted: SimpleStreamOptions = { ...options };
  if (fitted.maxTokens !== undefined)
    fitted.maxTokens = Math.min(fitted.maxTokens, model.maxTokens);
  if (fitted.reasoning !== undefined) {
    const level = fittedThinkingLevel(model, fitted.reasoning);
    if (level === "off") delete fitted.reasoning;
    else fitted.reasoning = level as NonNullable<SimpleStreamOptions["reasoning"]>;
  }
  return fitted;
}

function withThinkingInCall(
  model: Model<Api>,
  options: SimpleStreamOptions | undefined,
): SimpleStreamOptions | undefined {
  const level = options?.reasoning ?? "off";
  return levelHeldByRequestHead(model, level) === level
    ? options
    : fittedStreamOptions(model, { ...options, reasoning: THINKING_IN_CALL });
}

function withLeastThinking(
  model: Model<Api>,
  options: SimpleStreamOptions | undefined,
): SimpleStreamOptions {
  const level = fittedThinkingLevel(model, "off");
  const { reasoning: _reasoning, ...rest } = options ?? {};
  return level === "off" ? rest : { ...rest, reasoning: level };
}

function forwardThrough(binding: PiModelBinding): PiStreamFunction {
  return (model, context, options) => binding.modelRuntime.streamSimple(model, context, options);
}

function withFallbackOnRefusal(
  first: AssistantMessageEventStream,
  model: Model<Api>,
  refused: (errorMessage: string | undefined) => boolean,
  fallback: () => Promise<AssistantMessageEventStream | undefined>,
): AssistantMessageEventStream {
  const output = createAssistantMessageEventStream();
  void (async () => {
    const held: AssistantMessageEvent[] = [];
    let deciding = true;
    try {
      for await (const event of first) {
        if (!deciding) {
          output.push(event);
          continue;
        }
        if (event.type === "start") {
          held.push(event);
          continue;
        }
        deciding = false;
        if (event.type === "error" && refused(event.error.errorMessage)) {
          const replacement = await fallback().catch(() => undefined);
          if (replacement !== undefined) {
            for await (const next of replacement) output.push(next);
            return;
          }
        }
        for (const kept of held) output.push(kept);
        output.push(event);
      }
      for (const kept of deciding ? held : []) output.push(kept);
    } catch {
      output.push(piErrorEvent(model, "Model request failed"));
    } finally {
      output.end();
    }
  })().catch(() => undefined);
  return output;
}

function governedModelRuntime(
  target: ModelRuntime,
  govern: (
    model: Model<Api>,
    context: TranscriptContext,
    options: SimpleStreamOptions | undefined,
    forward: PiStreamFunction,
  ) => Promise<AssistantMessageEventStream>,
): ModelRuntime {
  const forward: PiStreamFunction = (model, context, options) =>
    target.streamSimple(model, context, options);
  return new Proxy(target, {
    get(runtime, property) {
      if (property === "streamSimple")
        return (model: Model<Api>, context: TranscriptContext, options?: SimpleStreamOptions) =>
          deferredPiStream(model, () => govern(model, context, options, forward));
      const value = Reflect.get(runtime, property, runtime);
      return typeof value === "function" ? value.bind(runtime) : value;
    },
  });
}

type BrokenCalls = "settle_estimate" | "leave_unknown";

function relayAdmittedPiStream(
  stream: AssistantMessageEventStream,
  permit: ModelInvocationPermit,
  model: Model<Api>,
  signal: AbortSignal | undefined,
  recordUsage: (
    usage: ReportedUsage,
    cacheReported: boolean,
    firstChunkAt: string | undefined,
  ) => Promise<void>,
  cacheFields: Pick<CacheFieldObservation, "reported" | "writeTiers">,
  transcript: TranscriptContext,
  runCancelled: () => boolean,
  rejectedBeforeOutput: ProviderAcceptance["rejectedBeforeOutput"],
  brokenCalls: BrokenCalls,
  pricingOfAnswer: () => ModelInvocationPricing | null,
): AssistantMessageEventStream {
  const output = createAssistantMessageEventStream();
  let accounted = false;
  let partial: AssistantMessage | undefined;
  let firstChunkAt: string | undefined;
  const settleEstimate = async (): Promise<boolean> => {
    try {
      await permit.settle(estimatedCallUsage(transcript, partial, pricingOfAnswer()));
      accounted = true;
      return true;
    } catch {
      return false;
    }
  };
  const markUnknown = async (
    reasonCode: "provider_unresolved" | "transport_unresolved" | "cancel_unresolved",
  ): Promise<boolean> => {
    if (accounted) return true;
    if (
      reasonCode === "cancel_unresolved" &&
      signal?.aborted &&
      runCancelled() &&
      (await settleEstimate())
    )
      return true;
    const rejection = reasonCode === "cancel_unresolved" ? undefined : rejectedBeforeOutput();
    if (rejection !== undefined) {
      try {
        await permit.settleRejected(rejection);
        accounted = true;
        return true;
      } catch {}
    }
    if (
      reasonCode !== "cancel_unresolved" &&
      brokenCalls === "settle_estimate" &&
      (await settleEstimate())
    )
      return true;
    try {
      await permit.markUnknown(reasonCode);
      accounted = true;
      return true;
    } catch {
      return false;
    }
  };
  void (async () => {
    try {
      for await (const event of stream) {
        if ("partial" in event) partial = event.partial;
        if (firstChunkAt === undefined && event.type !== "start")
          firstChunkAt = new Date().toISOString();
        if (event.type === "done") {
          let usage = safePiUsage(event.message);
          if (usage !== undefined) {
            const oneHourTokens = (await cacheFields.writeTiers())?.oneHourTokens ?? 0;
            if (oneHourTokens > 0)
              usage = {
                ...usage,
                cacheWriteOneHourTokens: Math.min(oneHourTokens, usage.cacheWriteTokens),
              };
          }
          if (usage === undefined) {
            const accountedUnknown = await markUnknown("provider_unresolved");
            output.push(
              piErrorEvent(
                model,
                accountedUnknown
                  ? "Model provider usage is unavailable"
                  : "Model budget accounting is unavailable",
              ),
            );
          } else {
            try {
              await permit.settle({ ...usage, answeredPricing: pricingOfAnswer() });
              accounted = true;
              await recordUsage(usage, await cacheFields.reported(), firstChunkAt);
              output.push(event);
            } catch {
              const accountedUnknown = await markUnknown("transport_unresolved");
              output.push(
                piErrorEvent(
                  model,
                  accountedUnknown
                    ? "Model budget settlement failed"
                    : "Model budget accounting is unavailable",
                ),
              );
            }
          }
          return;
        }
        if (event.type === "error") {
          partial = event.error;
          const accountedUnknown = await markUnknown(
            signal?.aborted ? "cancel_unresolved" : "provider_unresolved",
          );
          output.push(
            accountedUnknown
              ? event
              : piErrorEvent(model, "Model budget accounting is unavailable"),
          );
          return;
        }
        output.push(event);
      }
      const accountedUnknown = await markUnknown(
        signal?.aborted ? "cancel_unresolved" : "transport_unresolved",
      );
      output.push(
        piErrorEvent(
          model,
          accountedUnknown ? STREAM_WITHOUT_ENDING : "Model budget accounting is unavailable",
        ),
      );
    } catch {
      const accountedUnknown = await markUnknown(
        signal?.aborted ? "cancel_unresolved" : "transport_unresolved",
      );
      output.push(
        accountedUnknown
          ? piErrorEvent(model, STREAM_FAILED)
          : piErrorEvent(model, "Model budget accounting is unavailable"),
      );
    } finally {
      output.end();
    }
  })().catch(() => undefined);
  return output;
}

type AdmittedRequest = Pick<
  RuntimeRequest,
  "ownerId" | "agentId" | "runId" | "executionLease" | "threadId" | "dataClassification"
>;

async function admitPiStream<R extends AdmittedRequest>(
  request: R,
  binding: PiModelBinding,
  resolver: ModelInvocationAdmissionResolver | undefined,
  model: Model<Api>,
  context: Context,
  options: SimpleStreamOptions | undefined,
  ordinal: number,
  original: PiStreamFunction,
  logicalSlotFor: (request: R, ordinal: number) => string,
  egress: ModelEgress,
  onAdmissionFailed:
    | ((request: R, failure: { readonly code: string; readonly reason: string | null }) => void)
    | undefined,
  usageRecording: PiAgentRuntimeAdapterDependencies["usage"],
  redactionRuleset: number | undefined,
  usagePurpose: "chat" | "compaction" | "cache-keepalive",
  onResponse: ((request: R, response: ModelResponse) => void) | undefined,
  runCancelled: () => boolean,
  brokenCalls: BrokenCalls,
  toolLoadingOf: (messages: readonly { readonly role: string }[]) => ModelToolLoading | undefined,
): Promise<AssistantMessageEventStream> {
  let permit: ModelInvocationPermit | undefined;
  let started = false;
  let releaseAttempted = false;
  let reservationReleased = false;
  let acceptance: ProviderAcceptance | undefined;
  let settleBroken: (() => Promise<void>) | undefined;
  const releaseBeforeStart = async (): Promise<boolean> => {
    if (started || permit === undefined) return true;
    if (releaseAttempted) return reservationReleased;
    releaseAttempted = true;
    try {
      await permit.releaseReserved();
      reservationReleased = true;
    } catch {
      await permit.markUnknown("transport_unresolved").catch(() => undefined);
    }
    return reservationReleased;
  };
  try {
    const desiredMaxTokens = options?.maxTokens ?? model.maxTokens;
    const transcript = normalizeContext(withPlaceholderLegend(context));
    if (
      clampMaxTokensToContext(model, transcript, desiredMaxTokens) <
      Math.min(desiredMaxTokens, MIN_CONTEXT_ANSWER_TOKENS)
    )
      return failedPiStream(model, PI_CONTEXT_WINDOW_EXHAUSTED);
    const gate = await resolver?.({
      ownerId: request.ownerId,
      agentId: request.agentId,
      runId: request.runId,
      executionLease: request.executionLease,
    });
    if (
      !gate ||
      gate.context.ownerId !== request.ownerId ||
      gate.context.agentId !== request.agentId ||
      gate.context.runId !== request.runId ||
      !Object.isFrozen(request.executionLease) ||
      !Object.isFrozen(gate.context.executionLease) ||
      !sameExecutionLeaseClaim(gate.context.executionLease, request.executionLease) ||
      binding.descriptor === undefined ||
      binding.admissionCost === undefined ||
      (binding.descriptor.secretRequirement !== null && binding.resolveSecret === undefined)
    ) {
      return failedPiStream(model, "Model invocation admission is unavailable");
    }
    if (model !== binding.model) {
      return failedPiStream(model, "Model invocation binding mismatch");
    }
    const logicalSlot = logicalSlotFor(request, ordinal);
    if (typeof logicalSlot !== "string" || logicalSlot.trim().length === 0) {
      return failedPiStream(model, "Model invocation logical slot is unavailable");
    }
    const admission = await gate.begin({
      modelRef: binding.descriptor.ref,
      provider: binding.descriptor.provider,
      model: binding.descriptor.model,
      modelVersion: binding.descriptor.version,
      dataClassification: request.dataClassification,
      logicalSlot,
      source: "agent-stream",
      ordinal,
      estimatedCostMicros: binding.admissionCost.estimatedCostMicros,
      pricing: binding.admissionCost.pricing,
    });
    if (admission.disposition !== "fresh") {
      return failedPiStream(
        model,
        admission.disposition === "replay"
          ? "Model invocation reconciliation is required"
          : "Model invocation admission was blocked",
      );
    }
    permit = admission.permit;
    const descriptor = binding.descriptor;
    await permit.assertActive();
    if (options?.signal?.aborted) {
      const released = await releaseBeforeStart();
      return failedPiStream(
        model,
        released ? "Model invocation was cancelled" : "Model budget accounting is unavailable",
      );
    }
    const withoutAmbientApiKey: SimpleStreamOptions = { ...options };
    delete withoutAmbientApiKey.apiKey;
    const exchange = egress.exchange({
      ownerId: request.ownerId,
      agentId: request.agentId,
      threadId: request.threadId,
      source: "chat",
      purpose: usagePurpose === "cache-keepalive" ? "cache-keepalive" : "chat",
      ...(redactionRuleset === undefined ? {} : { redactionRuleset }),
    });
    const requestShape = observeRequestShape(options?.fetch ?? globalThis.fetch);
    acceptance = observeProviderAcceptance(
      exchange.wrapFetch(requestShape.fetch),
      (error) => error instanceof ModelEgressRefusedError,
    );
    const cacheFields = observeCacheFields(
      observeProviderResponses(
        acceptance.fetch,
        onResponse === undefined
          ? undefined
          : (response) => onResponse(request, { ...response, modelRef: descriptor.ref }),
      ),
    );
    const answering = observeAnsweringModel(cacheFields.fetch);
    const pricingOfAnswer = () => answeredPricing(binding, answering.answeredBy());
    withoutAmbientApiKey.fetch = answering.fetch;
    const secret = binding.resolveSecret ? await binding.resolveSecret() : undefined;
    await permit.assertActive();
    if (options?.signal?.aborted) {
      const released = await releaseBeforeStart();
      return failedPiStream(
        model,
        released ? "Model invocation was cancelled" : "Model budget accounting is unavailable",
      );
    }
    await permit.markStarted();
    started = true;
    const startedCall = permit;
    if (brokenCalls === "settle_estimate")
      settleBroken = () =>
        startedCall.settle(estimatedCallUsage(transcript, undefined, pricingOfAnswer()));
    if (options?.signal?.aborted) {
      if (runCancelled())
        await permit.settle({
          inputTokens: 0,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          answeredPricing: null,
        });
      else await permit.markUnknown("cancel_unresolved");
      return failedPiStream(model, "Model invocation was cancelled");
    }
    const stream = restoreModelStream(
      await original(model, transcript, {
        ...withoutAmbientApiKey,
        ...(secret === undefined ? {} : { apiKey: secret }),
        maxRetries: usagePurpose === "cache-keepalive" ? 0 : MODEL_REQUEST_MAX_RETRIES,
        maxRetryDelayMs: MODEL_REQUEST_MAX_RETRY_DELAY_MS,
      }),
      exchange,
    );
    const invocationId = admission.identity.invocationId;
    const recordUsage = async (
      usage: ReportedUsage,
      cacheReported: boolean,
      firstChunkAt: string | undefined,
    ): Promise<void> => {
      if (usageRecording === undefined) return;
      const shape = requestShape.latest();
      const parts = requestShape.latestParts();
      const texts = requestShape.latestTexts();
      const toolLoading = toolLoadingOf(transcript.messages);
      const occurredAt = new Date().toISOString();
      const tiers = cacheReported ? await cacheFields.writeTiers() : undefined;
      try {
        await usageRecording.store.record({
          ownerId: request.ownerId,
          agentId: request.agentId,
          runId: request.runId,
          invocationId,
          purpose: usagePurpose,
          source: "agent-stream",
          provider: model.provider,
          model: model.id,
          inputTokens: usage.inputTokens,
          outputTokens: usage.outputTokens,
          cacheReadTokens: cacheReported ? usage.cacheReadTokens : 0,
          cacheWriteTokens: cacheReported ? usage.cacheWriteTokens : 0,
          cacheReported,
          ...(tiers === undefined ? {} : { cacheWriteTiers: tiers }),
          occurredAt,
          ...(shape === undefined ? {} : { requestShape: shape }),
          ...(parts === undefined ? {} : { requestParts: parts }),
          ...(toolLoading === undefined ? {} : { toolLoading }),
          ...(firstChunkAt === undefined ? {} : { firstChunkAt }),
        });
      } catch (error) {
        usageRecording.onFailure(error);
        return;
      }
      if (usageRecording.texts !== undefined && texts !== undefined)
        void usageRecording.texts
          .keep({
            ownerId: request.ownerId,
            agentId: request.agentId,
            seenAt: occurredAt,
            texts,
          })
          .catch(usageRecording.onFailure);
    };
    return relayAdmittedPiStream(
      stream,
      permit,
      model,
      options?.signal,
      recordUsage,
      cacheFields,
      transcript,
      runCancelled,
      acceptance.rejectedBeforeOutput,
      brokenCalls,
      pricingOfAnswer,
    );
  } catch (error) {
    onAdmissionFailed?.(request, admissionFailure(error));
    if (started && permit !== undefined) {
      const startedPermit = permit;
      const rejection = options?.signal?.aborted ? undefined : acceptance?.rejectedBeforeOutput();
      const account =
        rejection !== undefined
          ? () => startedPermit.settleRejected(rejection)
          : options?.signal?.aborted
            ? undefined
            : settleBroken;
      const leaveUnknown = () => startedPermit.markUnknown("transport_unresolved");
      await (account ? account().catch(leaveUnknown) : leaveUnknown()).catch(() => undefined);
    } else {
      const released = await releaseBeforeStart();
      if (!released) return failedPiStream(model, "Model budget accounting is unavailable");
    }
    return failedPiStream(model, "Model invocation admission failed");
  }
}

class RuntimeEventQueue implements AsyncIterable<RuntimeEvent> {
  readonly #values: { value: RuntimeEvent; accepted: () => void }[] = [];
  readonly #waiters: Array<(result: IteratorResult<RuntimeEvent>) => void> = [];
  #closed = false;

  push(value: RuntimeEvent): Promise<void> {
    if (this.#closed) return Promise.resolve();
    const waiter = this.#waiters.shift();
    if (waiter) {
      waiter({ done: false, value });
      return Promise.resolve();
    }
    return new Promise((accepted) => this.#values.push({ value, accepted }));
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    for (const pending of this.#values) pending.accepted();
    for (const waiter of this.#waiters.splice(0)) waiter({ done: true, value: undefined });
  }

  [Symbol.asyncIterator](): AsyncIterator<RuntimeEvent> {
    return {
      next: async () => {
        const pending = this.#values.shift();
        if (pending !== undefined) {
          pending.accepted();
          return { done: false as const, value: pending.value };
        }
        if (this.#closed) return { done: true as const, value: undefined };
        return new Promise<IteratorResult<RuntimeEvent>>((resolve) => this.#waiters.push(resolve));
      },
    };
  }
}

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

  private async produce(
    request: RuntimeRequest,
    deliver: (event: RuntimeEvent) => Promise<void>,
  ): Promise<void> {
    let streamOrdinal = request.modelCallsBefore ?? 0;
    const readyBefore = this.#ready?.threadId === request.threadId ? this.#ready : undefined;
    if (readyBefore) this.#ready = undefined;
    const emit = (event: RuntimeEvent): Promise<void> =>
      deliver(
        event.type === "runtime.failed" && streamOrdinal > 0
          ? { ...event, modelCalls: streamOrdinal }
          : event,
      );
    if (this.#cancelledRuns.has(request.runId)) {
      emit({
        type: "runtime.cancelled",
        runId: request.runId,
        reasonCode: "RUNTIME_CANCELLED",
        occurredAt: this.now(),
      });
      return;
    }

    let eventChain = Promise.resolve();
    let settled = false;
    let failed = false;
    let aborted = false;
    let turnIndex = 0;
    let messageSequence = 0;
    let servedModel: string | undefined;
    let lastModelResponse: ModelResponse | undefined;
    const startedAfresh = request.continuationRef === undefined;
    let workDone = false;
    const runLog: RunLogPointers = {
      assistantRef: undefined,
      toolEndedAt: new Map(),
      toolsStarted: new Set(),
    };
    let finalAssistant: AssistantMessage | undefined;
    let endedByTool: EndedByTool | undefined;
    let ownerAnswered = false;
    const roundStartedAt = performance.now();
    let pace: ThinkingPace | undefined;
    let callWrittenInThought: (() => void) | undefined;
    let wentRoundInCircles: ((message: AssistantMessage) => void) | undefined;
    let askedAfterCircles = false;
    let gaveUpInCircles = false;
    const repeating = new RepeatingOutput();
    const shown: ShownAnswer = { request, account: new RunAccount(), writing: undefined };
    this.#shownAnswers.set(request.runId, shown);
    const opening = new OpeningWords(this.#dependencies.openingWords, request, shown);
    let suspended:
      | Extract<RuntimeEvent, { type: "runtime.suspended" | "runtime.handover_paused" }>
      | undefined;
    let unknownTool: Extract<RuntimeEvent, { type: "runtime.result_unknown" }> | undefined;
    let stepsAtNote: number | null = null;
    let goingOn: { unshownReply?: AssistantMessage } | undefined;
    const parallelToolsInFlight = new Set<string>();
    let abortWhenToolsSettle = false;
    let shownToolProgress = "";
    const enqueue = (operation: () => Promise<void> | void): Promise<void> => {
      eventChain = eventChain.then(operation);
      return eventChain;
    };

    try {
      if (request.continuationRef && this.#dependencies.account)
        shown.account = await this.#dependencies.account(request.runId);
      const chosenModelRef = request.modelRef;
      const fallback = this.#dependencies.modelFallback;
      const startOn = await fallbackAtStart(fallback, chosenModelRef);
      const scope = request;
      const offering = Promise.all([
        this.#dependencies.models.resolve(startOn?.modelRef ?? chosenModelRef),
        this.#dependencies.tools.listAuthorized(request.runId),
      ]).then(async ([binding, authorized]) => {
        const authorizedDefinitions = authorized.map((descriptor) =>
          this.toolDefinition(descriptor),
        );
        return {
          binding,
          authorized,
          authorizedDefinitions,
          residentNames: await this.#residentToolNames(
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
          this.#dependencies.projection.resolveProjection(
            this.#askedAhead.has(request.runId) ? { ...request, askedAhead: true } : request,
          ),
          this.#dependencies.resources?.resolveAuthorized(request.runId) ??
            Promise.resolve(EMPTY_RESOURCES),
        ]);
      const askedLevel =
        startOn === undefined
          ? (request.thinkingLevel ?? leastThinkingLevel(binding.model))
          : fittedThinkingLevel(binding.model, request.thinkingLevel);
      request = {
        ...request,
        ...(startOn === undefined ? {} : { modelRef: startOn.modelRef }),
        thinkingLevel: resolved.needsMoreThought
          ? oneLevelMoreThought(binding.model, askedLevel)
          : askedLevel,
      };
      const chosenModelName =
        startOn === undefined
          ? binding.model.name
          : await this.#dependencies.models.resolve(chosenModelRef).then(
              (chosen) => chosen.model.name,
              () => chosenModelRef,
            );
      if (startOn !== undefined)
        void enqueue(() =>
          emit({
            type: "runtime.model_substituted",
            runId: request.runId,
            chosenModelRef,
            chosenModelName,
            modelRef: startOn.modelRef,
            modelName: binding.model.name,
            provider: startOn.refused.provider,
            reason: startOn.refused.reason,
            httpStatus: startOn.refused.httpStatus,
            thinkingLevel: request.thinkingLevel ?? "off",
            occurredAt: this.now(),
          }),
        );
      const recovered = historyRecovered(request, resolved, this.now());
      if (recovered) emit(recovered);
      const fitted = fitRebuiltHistory(resolved, binding.model.contextWindow);
      const projection = picturesSeenBy(binding.model, { ...resolved, history: fitted.history });
      if (projection.prompt.content.trim().length === 0) {
        throw new TypeError("RUNTIME_PROJECTION_EMPTY_PROMPT");
      }
      this.#assertModelVisible(projection.contentClassification ?? request.dataClassification);
      const timeZone = this.#dependencies.timeZone.current();
      const residentDefinitions = authorizedDefinitions.filter(({ name }) =>
        residentNames === undefined ? name !== TOOL_SEARCH_TOOL_NAME : residentNames.has(name),
      );
      const bundle = await this.#dependencies.promptBundles?.resolve({
        request,
        identity: {
          toolNames: authorized.map(({ name }) => name),
          modelRef: request.modelRef,
          thinkingLevel: levelHeldByRequestHead(binding.model, request.thinkingLevel ?? "off"),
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
            authorizedDefinitions.filter(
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
        ? authorized
        : authorized.filter(({ definition }) => definition !== "tool-search");
      const descriptors =
        bundle && request.continuationRef !== undefined
          ? withRetiredTools(offered, bundle.tools)
          : offered;
      const frozenDefinitions = descriptors.map((descriptor) => this.toolDefinition(descriptor));
      const systemPrompt =
        bundle?.systemPrompt ??
        productSystemPrompt(projection.systemInstruction, frozenDefinitions);
      const turn = turnPrompt(projection, this.#dependencies.timeZone, systemPrompt);
      const head = frozenHead(
        systemPrompt,
        bundle
          ? (JSON.parse(bundle.tools) as Tool[]).map(providerTool)
          : frozenDefinitions.map(providerTool),
      );
      const headNames = new Set((head.toolsAdded ?? []).map(({ name }) => name));
      const deferredNames = new Set(
        descriptors.map(({ name }) => name).filter((name) => !headNames.has(name)),
      );
      const purposes = new Map(
        frozenDefinitions.map((definition) => [definition.name, toolPurpose(definition)]),
      );
      const deferredTools = frozenDefinitions
        .filter(({ name }) => deferredNames.has(name))
        .map((definition) => ({
          name: definition.name,
          weight: approximateTokens(JSON.stringify(providerTool(definition))),
        }));
      const toolLoadingOf = (
        messages: readonly { readonly role: string }[],
      ): ModelToolLoading | undefined => {
        if (!searchOffered) return undefined;
        const appended = this.#toolChangeSupport.appendable(binding.model);
        return {
          opening: [...headNames],
          deferred: deferredTools,
          appended,
          reloads: appended ? 0 : toolLoadsIn(messages),
        };
      };
      let piToolSearch: ToolDefinition | undefined;
      let offeredNames: ReadonlySet<string> = new Set();
      const calledBeforeLoading = (name: string) =>
        deferredNames.has(name) && !offeredNames.has(name);
      const persistedHistory = (messages: AgentSession["messages"]) =>
        withoutPassingPictures(withoutRequestHead(messages, head));
      const identityOf = (
        offeredTools: { readonly descriptors?: typeof descriptors },
        model: Partial<ModelDescriptor> | undefined = binding.descriptor,
      ) =>
        createHash("sha256")
          .update(
            JSON.stringify({
              model,
              ...offeredTools,
              resources,
              systemPrompt,
              frozenTools: bundle?.tools ?? null,
              cwd: this.#dependencies.cwd,
            }),
          )
          .digest("hex");
      const identity = identityOf({ descriptors });
      const pinnedIdentity = bundle ? identityOf({}) : undefined;
      const versionIndependentIdentity =
        bundle && binding.descriptor
          ? identityOf(
              {},
              {
                ref: binding.descriptor.ref,
                provider: binding.descriptor.provider,
                model: binding.descriptor.model,
                disclosure: binding.descriptor.disclosure,
              },
            )
          : undefined;
      const continuation =
        request.continuationRef === undefined
          ? undefined
          : ((await this.#dependencies.continuations?.load(request, request.continuationRef)) as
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
        request.continuationRef &&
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
        turnIndex = continuation.turnIndex;
        messageSequence = continuation.messageSequence;
      }
      const newMessage = continuation
        ? undefined
        : localizeUtcInstants(projection.prompt.content, this.#dependencies.timeZone.current());
      if (continuation) streamOrdinal = continuation.batch.completedStreamOrdinal;
      const toolProgress = new PiToolProgressGuard(
        continuation?.toolProgress,
        this.#dependencies.toolRefusalLimits,
      );
      const round = this.#rounds.get(request.runId);
      const appendAfterTools = (message: SteeredMessage): boolean => {
        const active = this.#activeSessions.get(request.runId);
        if (!active) return false;
        steerIntoRound(active, message);
        return true;
      };
      let loopStoppedAppended = false;
      const appendLoopStopped = () => {
        if (!loopStoppedAppended) loopStoppedAppended = appendAfterTools(toolLoopStoppedMessage());
      };
      const appendRoundNote = () => {
        if (round?.note && !suspended && !unknownTool && appendAfterTools(roundMessage(round.note)))
          round.note = undefined;
      };
      const stillWorking = () =>
        !suspended &&
        !unknownTool &&
        !failed &&
        !aborted &&
        !toolProgress.blocked &&
        !this.#cancelledRuns.has(request.runId);
      const reviewEnding = async () => {
        const endings = this.#dependencies.endings;
        await eventChain;
        const unshown = goingOn?.unshownReply;
        const last = goingOn ? unshown : finalAssistant;
        if (
          !endings ||
          !stillWorking() ||
          round?.refuseTools !== undefined ||
          last === undefined ||
          (endedByTool === undefined || endedByTool.how === "closed"
            ? last.stopReason !== "stop" || callsTool(last)
            : last.stopReason !== "stop" && last.stopReason !== "toolUse")
        )
          return undefined;
        const verdict = await this.#measure(request.runId, "pi.run_ending", () =>
          endings.review({
            request,
            reply: joinedWords(shown.account.reported),
            steps: shown.account.steps,
            tools: descriptors.map(({ name }) => name),
            stepsAtNote,
            unshownReply: unshown ? saidInMessage(unshown.content) : null,
            ...(endsQuietly(endedByTool) ? { skipped: true as const } : {}),
          }),
        );
        if (!stillWorking()) return undefined;
        if (unshown) {
          if (verdict.goOn === null && verdict.showReply) {
            goingOn = undefined;
            show(unshown);
            shown.account.observe(unshown);
          }
          return undefined;
        }
        if (verdict.goOn === null) return undefined;
        stepsAtNote = shown.account.steps.length;
        goingOn = {};
        return goOnMessage(verdict.goOn);
      };
      const show = (message: AssistantMessage) => {
        const words = { timestamp: message.timestamp, text: saidInMessage(message.content) };
        shown.writing = words;
        if (words.text.length === 0) return;
        opening.withdrawOnceAnswering();
        try {
          this.#dependencies.onAssistantText?.(request, words);
          this.#dependencies.onAssistantTextOver?.(request, words);
        } catch {}
      };
      const replayedResults = new Set<string>();
      const descriptorsByName = new Map(
        descriptors.map((descriptor) => [descriptor.name, descriptor]),
      );
      if (descriptorsByName.size !== descriptors.length) {
        throw new TypeError("RUNTIME_DUPLICATE_TOOL_NAME");
      }
      const activityTools = new Set(
        descriptors
          .filter((descriptor) => carriesToolActivity(this.toolDefinition(descriptor).parameters))
          .map(({ name }) => name),
      );
      const clearingTrigger = toolResultClearingTriggerTokens(binding.model.contextWindow);
      const compactionLine = compactionTriggerTokens(binding.model.contextWindow);
      const cacheKeptWarmUntil =
        clearingTrigger === undefined || compactionLine === undefined
          ? undefined
          : await this.#dependencies.cacheKeepalive?.keptWarmUntil(request);
      const clearing =
        clearingTrigger === undefined || compactionLine === undefined
          ? undefined
          : {
              triggerTokens: clearingTrigger,
              compactionTokens: compactionLine,
              keepToolUses: DEFAULT_KEEP_TOOL_USES,
              model: { provider: binding.model.provider, id: binding.model.id },
              ...(cacheKeptWarmUntil === undefined ? {} : { cacheKeptWarmUntil }),
              keepToolNames: new Set(
                descriptors
                  .filter(
                    (descriptor) =>
                      "contextRetention" in descriptor && descriptor.contextRetention === "keep",
                  )
                  .map((descriptor) => descriptor.name),
              ),
            };
      const compactsAhead =
        this.#dependencies.cacheKeepalive !== undefined &&
        (await this.#dependencies.cacheRetention?.(request)) !== undefined;
      const stopToCompactTokens = compactsAhead
        ? windowFullTokens(binding.model.contextWindow)
        : compactionLine;
      const settingsManager = compactionSettings(binding.model, compactsAhead);
      const resultCapTokens = settingsManager.getCompactionKeepRecentTokens(binding.model);
      const resourceLoader = new DefaultResourceLoader({
        cwd: this.#dependencies.cwd,
        agentDir: this.#dependencies.agentDir ?? this.#dependencies.cwd,
        settingsManager,
        noExtensions: true,
        noSkills: true,
        noPromptTemplates: true,
        noThemes: true,
        noContextFiles: true,
        systemPrompt: "",
        systemPromptOverride: () => systemPrompt,
        appendSystemPrompt: [],
        appendSystemPromptOverride: () => [],
        additionalExtensionPaths: authorizedPaths(resources.extensionPaths, "extensionPaths"),
        additionalSkillPaths: authorizedPaths(resources.skillPaths, "skillPaths"),
        additionalPromptTemplatePaths: authorizedPaths(
          resources.promptTemplatePaths,
          "promptTemplatePaths",
        ),
        extensionFactories: [
          {
            name: "himawari-compaction-prefix",
            hidden: true,
            factory: (pi: ExtensionAPI) => {
              pi.on("session_before_compact", async (event) => {
                const session = this.#activeSessions.get(request.runId);
                if (event.reason === "threshold" && clearing && session) {
                  const sent = capToolResults(session.messages, resultCapTokens);
                  const headTokens =
                    approximateTokens(lastRequest?.context.systemPrompt ?? "") +
                    approximateTokens(JSON.stringify(lastRequest?.context.tools ?? []));
                  if (
                    sentContextTokens(sent ?? session.messages, clearing, headTokens) <=
                    (stopToCompactTokens ?? clearing.compactionTokens)
                  )
                    return { cancel: true };
                }
                const record =
                  request.threadId === null
                    ? undefined
                    : await this.#dependencies.summaryFromRecord?.(request.threadId);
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
                    this.#dependencies.onModelStreamFailed?.(request, {
                      code: "PI_COMPACTION_FAILED",
                      message: loggableModelFailure(reason),
                    });
                  return { cancel: true };
                };
                const fits = {
                  contextWindow: binding.model.contextWindow,
                  maxTokens: lastRequest?.options?.maxTokens ?? binding.model.maxTokens,
                };
                const wholeConversation = () => {
                  if (event.reason === "overflow") return undefined;
                  if (!lastRequest)
                    return turnStartSummaryContext({
                      head,
                      branchEntries: event.branchEntries,
                      firstKeptEntryId: event.preparation.firstKeptEntryId,
                      nextMessage: newMessage,
                      resultCapTokens,
                      ...fits,
                    });
                  const since = (session?.messages ?? []).slice(lastRequest.messageCount);
                  return fullSummaryContext({
                    lastRequest: lastRequest.context,
                    since: convertToLlm(capToolResults(since, resultCapTokens) ?? since).filter(
                      (message) => message.role !== "system" || isToolChange(message),
                    ),
                    keptMessages: keptMessageCount(
                      event.branchEntries,
                      event.preparation.firstKeptEntryId,
                    ),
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
                        model: binding.model,
                        nextMessage: lastRequest ? undefined : newMessage,
                        signal: event.signal,
                        thinkingLevel: session?.thinkingLevel,
                        stream: (model, requested, options) =>
                          governedRuntime.streamSimple(model, requested, options),
                      }),
                    };
                  } catch (error) {
                    return failed(error instanceof Error ? error.message : "compaction_failed");
                  }
                }
                ownSummaryRequests.add(context);
                const reply = await governedRuntime
                  .streamSimple(binding.model, context, {
                    ...(lastRequest
                      ? lastRequest.options
                      : summaryOptions(
                          request,
                          session,
                          await this.#dependencies.cacheRetention?.(request),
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
            },
          },
          {
            name: "himawari-tool-result-clearing",
            hidden: true,
            factory: (pi: ExtensionAPI) => {
              pi.on("context_with_system", (event) => {
                const capped = capToolResults(event.messages, resultCapTokens);
                const visible = capped ?? event.messages;
                const decided = clearing ? contextClearing(visible, clearing) : undefined;
                const history = this.#activeSessions.get(request.runId)?.messages;
                if (decided && history && decided.newlyCleared.size > 0)
                  recordContextClearing(history, visible, decided.newlyCleared, Date.now());
                const messages = decided
                  ? applyContextClearing(visible, decided.cleared)
                  : undefined;
                return messages || capped ? { messages: messages ?? visible } : undefined;
              });
            },
          },
          {
            name: "himawari-tool-search",
            hidden: true,
            factory: (pi: ExtensionAPI) => {
              if (deferredNames.size === 0) return;
              void createToolSearchExtension()(
                new Proxy(pi, {
                  get: (target, key) =>
                    key === "registerTool"
                      ? (definition: ToolDefinition) => {
                          piToolSearch = definition;
                        }
                      : Reflect.get(target, key),
                }),
              );
              pi.on("message_end", ({ message }) => {
                if (message.role === "assistant") {
                  offeredNames = new Set(pi.getActiveTools());
                  return;
                }
                if (message.role !== "toolResult" || !message.isError) return;
                if (!calledBeforeLoading(message.toolName)) return;
                const active = pi.getActiveTools();
                if (!active.includes(message.toolName))
                  pi.setActiveTools([...active, message.toolName]);
                return {
                  message: {
                    ...message,
                    content: [{ type: "text", text: TOOL_SEARCH_LOADED_ON_CALL.text }],
                    details: TOOL_NOT_LOADED_DETAILS,
                  },
                };
              });
            },
          },
          {
            name: "himawari-request-head",
            hidden: true,
            factory: (pi: ExtensionAPI) => {
              pi.on("context_with_system", (event) => {
                const messages = himawariRequestHead(event.messages, head);
                return messages ? { messages } : undefined;
              });
            },
          },
          {
            name: "himawari-tool-outcomes",
            hidden: true,
            factory: (pi: ExtensionAPI) => {
              pi.on("tool_call", (event) => {
                if (activityTools.has(event.toolName)) removeToolActivity(event.input);
                if (toolProgress.blocked)
                  return { block: true, reason: CHAT_TOOL_LOOP_REJECTED.text };
                if (toolProgress.refuses(event.toolName, event.input)) {
                  if (toolProgress.blocked) appendLoopStopped();
                  return { block: true, reason: CHAT_TOOL_PATH_REJECTED.text };
                }
                if (round?.refuseTools !== undefined)
                  return { block: true, reason: round.refuseTools };
              });
              pi.on("tool_result", (event) => {
                const details = event.details as
                  | { productOutcome?: unknown; errorCode?: unknown; refused?: unknown }
                  | undefined;
                if (
                  !suspended &&
                  !unknownTool &&
                  !replayedResults.delete(event.toolCallId) &&
                  details?.errorCode !== RESULTS_NOT_TOLD
                )
                  toolProgress.observe(
                    event.toolName,
                    event.input,
                    toolProgressOutput(descriptorsByName.get(event.toolName), event.content),
                    event.isError || details?.productOutcome === "failed",
                    descriptorsByName.get(event.toolName)?.definition === "builtin-coding" &&
                      typeof details?.errorCode === "string"
                      ? details.errorCode
                      : undefined,
                    details?.refused === true,
                  );
                if (toolProgress.blocked) appendLoopStopped();
                else {
                  if (toolProgress.takeDetour()) appendAfterTools(toolPathClosedMessage());
                  appendRoundNote();
                }
                if (
                  details?.productOutcome === "failed" ||
                  details?.productOutcome === "result_unknown"
                )
                  return { isError: true };
              });
            },
          },
          {
            name: "himawari-run-ending",
            hidden: true,
            factory: (pi: ExtensionAPI) => {
              if (!this.#dependencies.endings) return;
              pi.on("agent_before_settle", async (event) => {
                const note = await reviewEnding();
                return note
                  ? {
                      entries: [...event.entries, { type: "custom_message" as const, ...note }],
                      continue: true,
                    }
                  : undefined;
              });
            },
          },
          {
            name: "himawari-provider-observer",
            hidden: true,
            factory: (pi: ExtensionAPI) => {
              pi.on("before_provider_request", async (event) => {
                await enqueue(() => {
                  emit({
                    type: "runtime.provider_observation",
                    runId: request.runId,
                    phase: "request",
                    occurredAt: this.now(),
                  });
                });
                return event.payload;
              });
              pi.on("after_provider_response", async (event) => {
                servedModel = servedModelFromHeaders(event.headers);
                await enqueue(() => {
                  emit({
                    type: "runtime.provider_observation",
                    runId: request.runId,
                    phase: "response",
                    status: event.status,
                    occurredAt: this.now(),
                  });
                });
              });
            },
          },
        ],
      });
      await resourceLoader.reload();

      const resumed = continuation
        ? piToolBatchSessionManager(
            continuation.batch,
            await this.#continuationHistory(continuation.batch),
            this.#dependencies.cwd,
            { id: piSessionId(request) },
            head,
          )
        : undefined;
      if (resumed && !offersWaitingTool(descriptors, resumed.batch))
        throw new Error("RUNTIME_CONTINUATION_BINDING_CHANGED");
      const historyBase =
        continuation?.batch.version === PI_TOOL_BATCH_VERSION
          ? continuation.batch.history
          : projection.nativeHistory?.reference;
      const sessionManager =
        resumed?.sessionManager ??
        prehydrateSession(
          request,
          projection,
          binding.model,
          this.#dependencies.cwd,
          head,
          fitted.earlierLeftOut,
        );
      const sessionFactory = this.#dependencies.createSession ?? createAgentSession;
      let restored: ReturnType<typeof restorePiToolBatch> | undefined;
      if (!getSupportedThinkingLevels(binding.model).includes(request.thinkingLevel ?? "off"))
        throw new Error("PI_THINKING_LEVEL_UNSUPPORTED");
      let spokenInCall =
        projection.prompt.from !== "outside" && saidInCall(projection.prompt.content);
      const toolCheckpoints = new Map<string, string>();
      let undelivered: readonly SteeredMessage[] = [];
      let steeredCount = 0;
      const heardNotes = new Set<string>();
      let toldNext: readonly string[] = [];
      let toldThePrompt = false;
      let caughtUpOnCarriedNotes = false;
      const hearCarriedNotes = async (active: AgentSession | undefined): Promise<void> => {
        if (!active || caughtUpOnCarriedNotes) return;
        caughtUpOnCarriedNotes = true;
        const notes = (await this.#dependencies.tools.carriedNotes?.(request.runId)) ?? [];
        if (notes.length === 0) return;
        for (const message of active.messages)
          if (message.role === "custom") heardNotes.add(steeredMessageKey(message));
        for (const note of notes) steer(active, followUpMessage(note));
      };
      const steer = (session: AgentSession, message: SteeredMessage): boolean => {
        const key = steeredMessageKey(message);
        if (heardNotes.has(key)) return true;
        if (!(session.isStreaming || session.agent.state.isStreaming) || suspended) return false;
        heardNotes.add(key);
        const told = withCallRules(message, [
          ...session.messages,
          ...undelivered.map((waiting) => ({ ...waiting, role: "custom" })),
        ]);
        spokenInCall ||= noteSaidInCall(message);
        undelivered = [...undelivered, told];
        steeredCount += 1;
        steerIntoRound(session, told);
        return true;
      };
      const saveToolCheckpoint = async (invocation: RuntimeToolInvocation) => {
        const key = `${streamOrdinal}:${invocation.toolCallId}:${steeredCount}`;
        const saved = toolCheckpoints.get(key);
        if (saved) return saved;
        const active = this.#activeSessions.get(request.runId);
        const continuations = this.#dependencies.continuations;
        if (!active || !continuations) throw new Error("RUNTIME_CONTINUATION_STORAGE_UNAVAILABLE");
        const history = await this.#measure(request.runId, "tool.checkpoint.drain", async () => {
          await eventChain;
          return this.#historyWrites.get(request.runId);
        });
        if (!history || !("segmentId" in history))
          throw new Error("RUNTIME_CONTINUATION_HISTORY_UNAVAILABLE");
        const backgroundTaskRefs =
          this.#dependencies.tools.backgroundTaskRefs?.(request.runId) ?? [];
        const batch = capturePiToolBatch(
          active,
          invocation.toolCallId,
          streamOrdinal,
          history,
          persistedHistory(active.messages),
        );
        const ref = await this.#measure(request.runId, "tool.checkpoint.save", () =>
          continuations.save(request, {
            identity,
            ...(pinnedIdentity ? { pinnedIdentity } : {}),
            ...(versionIndependentIdentity ? { versionIndependentIdentity } : {}),
            batch,
            turnIndex,
            messageSequence,
            toolProgress: toolProgress.snapshot(),
            ...(undelivered.length > 0 ? { followUps: withoutPassingPictures(undelivered) } : {}),
            ...(backgroundTaskRefs.length > 0 ? { backgroundTaskRefs } : {}),
          }),
        );
        toolCheckpoints.set(key, ref);
        return ref;
      };
      const stopAt = async (
        invocation: RuntimeToolInvocation,
        stopped: (continuationRef: string) => NonNullable<typeof suspended>,
        allowed: () => boolean,
      ): Promise<boolean> => {
        for (;;) {
          const steered = steeredCount;
          const continuationRef = await saveToolCheckpoint(invocation);
          if (steered !== steeredCount) continue;
          const active = this.#activeSessions.get(request.runId);
          if (!active || !allowed()) return false;
          suspended = stopped(continuationRef);
          if (parallelToolsInFlight.size === 0) active.agent.abort();
          else abortWhenToolsSettle = true;
          return true;
        }
      };
      let loopSummaryAttempted = false;
      let compacting = false;
      let answerSaid = false;
      const ownSummaryRequests = new WeakSet<object>();
      let keptRequest: KeptRequest | undefined;
      let lastRequest:
        | {
            readonly context: Context;
            readonly options: SimpleStreamOptions | undefined;
            readonly messageCount: number;
          }
        | undefined;
      let openingOptions: SimpleStreamOptions | undefined;
      let answerInHand: AnswerInHand | null = null;
      const cutIn = (note: RuntimeSteerNote): boolean => {
        const active = this.#activeSessions.get(request.runId);
        if (!active) return false;
        const key = steeredMessageKey(followUpMessage(note));
        if (heardNotes.has(key)) return true;
        const cut = compacting ? null : (answerInHand?.cut() ?? null);
        const told = steer(active, followUpMessage(withDraft(note, cut?.draft)));
        cut?.letGo();
        return told;
      };
      if (spokenInCall && request.modelCallsBefore !== undefined)
        this.#dependencies.calls?.tryingAgain(request.runId);
      let answerNow = false;
      let askedWithoutThinking = false;
      let askedOtherRoute = false;
      const { answersInTime } = this.#dependencies;
      const inTime =
        answersInTime !== undefined && (await answersInTime.applies(request))
          ? answersInTime
          : undefined;
      const callLimits = inTime?.inCalls?.limits ?? CALL_LIMITS;
      const limits = spokenInCall ? callLimits : (inTime?.limits ?? THINKING_LIMITS);
      const goOnWithoutThinking = (
        note: (draft: InterruptedDraft) => SteeredMessage,
        leaves: "words" | "nothing" = "words",
      ): boolean => {
        const active = this.#activeSessions.get(request.runId);
        if (!active || compacting || suspended || unknownTool) return false;
        const cut = answerInHand?.cut(leaves);
        if (!cut) return false;
        answerNow = steer(active, note(cut.draft));
        cut.letGo();
        return true;
      };
      const stopThinking = () => {
        if (goOnWithoutThinking(thinkingStoppedMessage)) inTime?.onThinkingStopped?.(request);
      };
      callWrittenInThought = () => {
        if (askedWithoutThinking || !goOnWithoutThinking(callWrittenInThoughtMessage)) return;
        this.#dependencies.onCallWrittenInThought?.(request);
      };
      wentRoundInCircles = ({ content, timestamp }) => {
        const again = askedAfterCircles;
        if (again) {
          const cut = answerInHand?.cut("unfinished");
          if (!cut) return;
          gaveUpInCircles = true;
          cut.letGo();
        } else if (!goOnWithoutThinking(wentRoundInCirclesMessage, "nothing")) return;
        askedAfterCircles = true;
        const characters = content.reduce(
          (sum, part) => sum + (part.type === "text" ? part.text.length : 0),
          0,
        );
        this.#dependencies.onWentRoundInCircles?.(request, { timestamp, characters, again });
      };
      const tellThought = inTime?.tellThought;
      if (inTime)
        pace = new ThinkingPace({
          limits,
          startedAt: roundStartedAt,
          ...(resolved.needsMoreThought || THINKS_AS_LONG_AS_ASKED.has(request.thinkingLevel)
            ? {}
            : { stop: stopThinking }),
          ...(tellThought
            ? {
                tell: (thought, signal) =>
                  tellThought(
                    { question: projection.prompt.content, thought, modelRef: servingModelRef },
                    signal,
                  ),
              }
            : {}),
          show: (words) => inTime.onThoughtTold?.(request, words),
        });
      let recallOnItsWay = continuation ? undefined : projection.recallOnItsWay;
      const standsWith = (inHand: AnswerInHand, blocks: RecalledBlocks) => {
        if (inHand.hungUp) return false;
        recallOnItsWay = undefined;
        const active = this.#activeSessions.get(request.runId);
        const material = recallToAttach(blocks, projection.nativeHistory?.messages ?? [], timeZone);
        if (!active || material.length === 0) return true;
        const cut = inHand.cut();
        if (!cut) return false;
        steerIntoRound(active, recallArrivedMessage(material));
        this.#dependencies.onAskedAgainWithRecall?.(request);
        cut.letGo();
        return false;
      };
      let substitute: PiModelBinding | undefined;
      let servingModelRef = request.modelRef;
      const governedRuntime = governedModelRuntime(
        binding.modelRuntime,
        async (model, requested, options, forward) => {
          const shared = ownSummaryRequests.has(requested) ? (requested as Context) : undefined;
          const summaryContext =
            shared ?? (compacting ? himawariSummaryContext(requested) : undefined);
          const context = summaryContext ?? himawariRequestContext(requested, head);
          const inHand = summaryContext ? null : new AnswerInHand(() => unansweredMessage(model));
          if (inHand) {
            answerInHand = inHand;
            options = { ...options, signal: inHand.signalWith(options?.signal) };
          }
          let keepWarm = false;
          if (!summaryContext) {
            askedWithoutThinking = answerNow;
            if (answerNow) options = withLeastThinking(model, options);
            answerNow = false;
          }
          if (!summaryContext) {
            const retention = await this.#dependencies.cacheRetention?.(request);
            if (retention !== undefined) {
              options = { ...options, cacheRetention: retention };
              keepWarm = this.#dependencies.cacheKeepalive !== undefined;
            }
          }
          const inCall =
            inHand !== null &&
            spokenInCall &&
            (await this.#dependencies.calls?.spokenInCall(request.runId)) === true;
          if (inCall && !askedWithoutThinking) options = withThinkingInCall(model, options);
          await this.#historyWrites.get(request.runId);
          const replay = restored?.takeReplay();
          if (replay) {
            const active = this.#activeSessions.get(request.runId);
            for (const message of continuation?.followUps ?? []) if (active) steer(active, message);
            unsubscribeBackground ??= subscribeBackground();
            await hearCarriedNotes(active);
            return replay;
          }
          await hearCarriedNotes(this.#activeSessions.get(request.runId));
          if (!context) return failedPiStream(model, PI_REQUEST_HEAD_DIVERGED);
          if (suspended || unknownTool)
            return failedPiStream(model, "Runtime tool reconciliation is required");
          if (toolProgress.blocked) {
            if (loopSummaryAttempted) return failedPiStream(model, "PI_TOOL_LOOP_DETECTED");
            loopSummaryAttempted = true;
          }
          if (
            round?.refuseTools !== undefined &&
            round.repliesAfterRefusal++ >= REPLIES_AFTER_TOOLS_REFUSED
          )
            return failedPiStream(model, "PI_TOOL_LOOP_DETECTED");
          if (!summaryContext) {
            openingOptions ??= options ?? {};
            lastRequest = {
              context,
              options,
              messageCount: this.#activeSessions.get(request.runId)?.messages?.length ?? 0,
            };
          } else
            this.#dependencies.onCompactionSummaryRequest?.(request, {
              sharedHead: shared !== undefined,
            });
          const cutMidway = (
            errorMessage: string | undefined,
            signal: AbortSignal | undefined,
          ): boolean => {
            if (signal?.aborted || (!workDone && startedAfresh)) return false;
            const code = modelFailureCode(errorMessage, lastModelResponse);
            if (code !== LINE_FAILURE_CODES.cut) return false;
            this.#dependencies.onModelStreamResent?.(request, {
              code,
              message: loggableModelFailure(errorMessage),
            });
            return true;
          };
          const admit = async (...sent: Parameters<typeof send>) =>
            resentOnceWhenCut(
              await send(...sent),
              (errorMessage) => cutMidway(errorMessage, sent[2]?.signal),
              () => send(sent[0], sent[1], sent[2], sent[3], sent[4]),
            );
          const shownToPi = (stream: AssistantMessageEventStream) =>
            inHand
              ? inHand.follow(
                  recallOnItsWay
                    ? heldUntil({
                        stream,
                        settled: recallOnItsWay,
                        stands: (blocks) => standsWith(inHand, blocks),
                        failed: () => piErrorEvent(model, "Recall failed"),
                      })
                    : stream,
                )
              : stream;
          const send = async (
            target: PiModelBinding,
            targetModel: Model<Api>,
            targetOptions: SimpleStreamOptions | undefined,
            targetForward: PiStreamFunction,
            route?: AnsweringRoute,
            already?: AskedAnswer,
          ) => {
            const sentAt = this.now();
            if (route) route.response = undefined;
            if (!route?.isOther) lastModelResponse = undefined;
            const told = summaryContext ? [] : toldNext;
            const ordinal = ++streamOrdinal;
            if (already) {
              const heard = already.response();
              if (route) route.response = heard;
              if (!route?.isOther) lastModelResponse = heard;
              if (targetOptions?.signal?.aborted) already.leave();
              targetOptions?.signal?.addEventListener("abort", () => already.leave(), {
                once: true,
              });
            }
            const stream =
              already?.stream ??
              (await admitPiStream(
                { ...request, dataClassification: this.#visibleOf(request) },
                target,
                this.#dependencies.admission,
                targetModel,
                context,
                targetOptions,
                ordinal,
                this.#toolChangeSupport.forward(targetForward),
                this.#dependencies.logicalSlot,
                this.#dependencies.egress,
                this.#dependencies.onModelAdmissionFailed,
                this.#dependencies.usage,
                bundle?.redactionRuleset,
                summaryContext ? "compaction" : "chat",
                (answeredRequest, response) => {
                  if (route) route.response = response;
                  if (!route?.isOther) lastModelResponse = response;
                  this.#dependencies.onModelResponse?.(answeredRequest, response);
                },
                () =>
                  this.#runsCancelledForGood.has(request.runId) ||
                  inHand?.hungUp === true ||
                  route?.left.signal.aborted === true,
                "settle_estimate",
                toolLoadingOf,
              ));
            if (inHand && !inHand.hungUp) {
              if (!toldThePrompt) this.#dependencies.tools.wordsHeard?.(request.runId, [], sentAt);
              toldThePrompt = true;
              toldNext = toldNext.filter((ref) => !told.includes(ref));
              if (told.length > 0)
                this.#dependencies.tools.wordsHeard?.(request.runId, told, sentAt);
            }
            if (keepWarm)
              void stream.result().then(
                (message) => {
                  if (message.stopReason === "error" || message.stopReason === "aborted") return;
                  keptRequest = {
                    binding: target,
                    context,
                    options: targetOptions,
                    usage: message.usage,
                    sentAt,
                  };
                },
                () => undefined,
              );
            return stream;
          };
          const replacement = substitute;
          if (replacement !== undefined)
            return shownToPi(
              await admit(
                replacement,
                replacement.model,
                fittedStreamOptions(replacement.model, options),
                forwardThrough(replacement),
              ),
            );
          const otherBinding = async (): Promise<PiModelBinding | undefined> => {
            const ref = binding.descriptor && inTime?.otherRoute(binding.descriptor.ref);
            if (ref === undefined || (await fallback?.unavailable(ref)) !== undefined)
              return undefined;
            return this.#dependencies.models.resolve(ref).catch(() => undefined);
          };
          const other =
            inTime && inHand && !inCall && !askedOtherRoute ? await otherBinding() : undefined;
          const routeThrough = (
            target: PiModelBinding,
            targetOptions: SimpleStreamOptions | undefined,
            targetForward: PiStreamFunction,
            isOther: boolean,
            already?: AskedAnswer,
          ): ModelRoute => {
            const route: AnsweringRoute = { isOther, left: new AbortController() };
            const { signal, onResponse } = targetOptions ?? {};
            const heard: Parameters<NonNullable<SimpleStreamOptions["onResponse"]>>[] = [];
            return {
              answer: admit(
                target,
                target.model,
                {
                  ...targetOptions,
                  signal: signal ? AbortSignal.any([signal, route.left.signal]) : route.left.signal,
                  ...(isOther && onResponse
                    ? { onResponse: (...response) => void heard.push(response) }
                    : {}),
                },
                targetForward,
                route,
                already,
              ),
              won: () => {
                lastModelResponse = route.response;
                for (const response of heard) void onResponse?.(...response);
              },
              lost: () => route.left.abort(),
            };
          };
          const askInCall = async (
            already: AskedAnswer | undefined,
            left: AbortSignal,
          ): Promise<AssistantMessageEventStream> => {
            const gaveUp = new AbortController();
            const signal = AbortSignal.any([
              ...(options?.signal ? [options.signal] : []),
              gaveUp.signal,
              left,
            ]);
            const fastRef =
              binding.descriptor && inTime?.inCalls?.firstRoute(binding.descriptor.ref);
            const target =
              already?.target ??
              (fastRef === undefined
                ? binding
                : await this.#dependencies.models.resolve(fastRef).catch(() => binding));
            const isChosen = target.descriptor?.ref === binding.descriptor?.ref;
            const through = (
              asked: PiModelBinding,
              isOther: boolean,
              answered?: AskedAnswer,
            ): ModelRoute =>
              routeThrough(
                asked,
                { ...fittedStreamOptions(asked.model, options), signal },
                asked === binding ? forward : forwardThrough(asked),
                isOther,
                answered,
              );
            const waited = already?.askedMsAgo ?? 0;
            const askedAt = performance.now() - waited;
            const askedRef = target.descriptor?.ref ?? "";
            const askAgainAfterMs = this.#usualFirstReaction.askAgainAfterMs(askedRef, callLimits);
            const first = through(target, false, already);
            const silentFor = () => performance.now() - askedAt;
            return answeredWithin({
              stream: quickerRoute({
                first: {
                  ...first,
                  reacted: () => this.#usualFirstReaction.heard(askedRef, silentFor()),
                  lost: () => {
                    if (silentFor() >= askAgainAfterMs)
                      this.#usualFirstReaction.heard(askedRef, silentFor());
                    first.lost();
                  },
                },
                other: () => {
                  if (signal.aborted) return undefined;
                  const ref = binding.descriptor?.ref ?? "";
                  if (isChosen) inTime?.inCalls?.onAskedAgain?.(request, ref);
                  else inTime?.onOtherRouteAsked?.(request, ref);
                  return through(binding, true);
                },
                otherAfterMs: Math.max(0, askAgainAfterMs - waited),
                otherOnceFirstFails: true,
                failed: () => piErrorEvent(model, "Model request failed"),
              }),
              withinMs: Math.max(0, callLimits.noAnswerAfterMs - waited),
              leave: () => gaveUp.abort(),
              failed: () => piErrorEvent(model, STAYED_SILENT),
            });
          };
          const already =
            inHand &&
            (await this.#askedAhead.take(request.runId, {
              modelRef: request.modelRef,
              context,
              options,
              redactionRuleset: bundle?.redactionRuleset,
            }));
          const askedAt = performance.now() - ((already || undefined)?.askedMsAgo ?? 0);
          const chatReacted = () => {
            if (inTime && substitute === undefined)
              this.#usualFirstReaction.heard(
                binding.descriptor?.ref ?? "",
                performance.now() - askedAt,
              );
          };
          const first = inCall
            ? unlessSentAway({
                sentAway: this.#dependencies.calls?.sentAway?.(request.runId) ?? NEVER_SENT_AWAY,
                ask: async (left) =>
                  resentOnceWhenCut(
                    await askInCall(already ?? undefined, left),
                    (errorMessage) => cutMidway(errorMessage, options?.signal),
                    () => askInCall(undefined, left),
                  ),
                hangsUp: () => hangsUpMessage(model),
              })
            : already
              ? whenItReacts(
                  await admit(binding, model, options, forward, undefined, already),
                  chatReacted,
                )
              : inTime && other
                ? quickerRoute({
                    first: {
                      ...routeThrough(binding, options, forward, false),
                      reacted: chatReacted,
                    },
                    other: () => {
                      if (options?.signal?.aborted || askedOtherRoute) return undefined;
                      askedOtherRoute = true;
                      inTime.onOtherRouteAsked?.(request, other.descriptor?.ref ?? "");
                      return routeThrough(
                        other,
                        fittedStreamOptions(other.model, options),
                        forwardThrough(other),
                        true,
                      );
                    },
                    otherAfterMs: limits.otherRouteAfterMs,
                    failed: () => piErrorEvent(model, "Model request failed"),
                  })
                : whenItReacts(await admit(binding, model, options, forward), chatReacted);
          if (fallback === undefined || startOn !== undefined) return shownToPi(first);
          const refusedOnce = (errorMessage: string | undefined) =>
            modelRefusalOf(errorMessage, lastModelResponse) !== null ||
            refusedForAnUnknownReason(errorMessage, lastModelResponse);
          return shownToPi(
            withFallbackOnRefusal(first, model, refusedOnce, async () => {
              const refused = await fallback.unavailable(request.modelRef);
              const fallbackRef = fallback.fallbackRef();
              if (
                refused === undefined ||
                fallbackRef === undefined ||
                fallbackRef === request.modelRef ||
                (await stillUnavailable(fallback, fallbackRef))
              )
                return undefined;
              const target = await this.#dependencies.models.resolve(fallbackRef);
              substitute = target;
              servingModelRef = fallbackRef;
              await enqueue(() =>
                emit({
                  type: "runtime.model_substituted",
                  runId: request.runId,
                  chosenModelRef,
                  chosenModelName,
                  modelRef: fallbackRef,
                  modelName: target.model.name,
                  provider: refused.provider,
                  reason: refused.reason,
                  httpStatus: refused.httpStatus,
                  thinkingLevel: fittedThinkingLevel(target.model, request.thinkingLevel),
                  occurredAt: this.now(),
                }),
              );
              return admit(
                target,
                target.model,
                fittedStreamOptions(target.model, options),
                forwardThrough(target),
              );
            }),
          );
        },
      );
      const webTools = new Set(descriptors.filter(showsWebPages).map(({ name }) => name));
      const created = await sessionFactory({
        cwd: this.#dependencies.cwd,
        ...(this.#dependencies.agentDir ? { agentDir: this.#dependencies.agentDir } : {}),
        model: binding.model,
        modelRuntime: governedRuntime,
        thinkingLevel: request.thinkingLevel ?? "off",
        noTools: "all",
        tools: descriptors.map(({ name }) => name),
        customTools: descriptors.map((descriptor) =>
          this.createTool(request, descriptor, this.toolDefinition(descriptor), {
            resultCapTokens,
            deferred: deferredNames.has(descriptor.name),
            ...(showsWebPages(descriptor) ? { webTools } : {}),
            searchTools: async (toolCallId, input, signal) => {
              if (!piToolSearch) return [];
              const result = await piToolSearch.execute(
                toolCallId,
                input.limit === undefined ? { query: input.query } : input,
                signal,
                undefined,
                undefined as never,
              );
              const loaded = (result.details as { readonly loaded?: unknown } | undefined)?.loaded;
              return Array.isArray(loaded)
                ? loaded.filter((name): name is string => deferredNames.has(String(name)))
                : [];
            },
            purposeOf: (name) => purposes.get(name) ?? "",
            completedResult: (toolCallId) => {
              const result = restored?.completedResult(toolCallId, descriptor.name);
              if (result) replayedResults.add(toolCallId);
              return result;
            },
            begin: (toolCallId, parallel) => {
              runLog.toolsStarted.add(toolCallId);
              if (parallel && !suspended && !unknownTool) parallelToolsInFlight.add(toolCallId);
            },
            settle: (toolCallId) => {
              parallelToolsInFlight.delete(toolCallId);
              if (abortWhenToolsSettle && parallelToolsInFlight.size === 0)
                this.#activeSessions.get(request.runId)?.agent.abort();
            },
            assertKnown: (toolCallId) => {
              if (
                compacting ||
                unknownTool ||
                (suspended && !parallelToolsInFlight.has(toolCallId))
              )
                throw new Error("RUNTIME_TOOL_EXECUTION_STOPPED");
            },
            mustTellFirst: () => shown.account.mustTellFirst,
            ownerAnswered: () => ownerAnswered,
            answersWith: (toolCallId) => {
              const asking = session.messages.findLast(
                (message) =>
                  message.role === "assistant" &&
                  message.content.some(
                    (part) => part.type === "toolCall" && part.id === toolCallId,
                  ),
              );
              return asking?.role === "assistant" && saidInMessage(asking.content).trim() !== "";
            },
            close: (ending) => {
              endedByTool = ending;
              if (!endsQuietly(ending)) ownerAnswered = true;
            },
            checkpoint: (invocation) =>
              this.#dependencies.continuations
                ? saveToolCheckpoint(invocation)
                : Promise.resolve(undefined),
            suspend: async (invocation, approval) => {
              const stopped = await stopAt(
                invocation,
                (continuationRef) => ({
                  type: "runtime.suspended",
                  runId: request.runId,
                  continuationRef,
                  approval,
                  occurredAt: this.now(),
                }),
                () => true,
              );
              if (!stopped) throw new Error("RUNTIME_CONTINUATION_STORAGE_UNAVAILABLE");
            },
            pauseForHandover: async (invocation) => {
              const allowed = () => this.#handoverRequested && !suspended && !unknownTool;
              if (!allowed()) return false;
              return stopAt(
                invocation,
                (continuationRef) => ({
                  type: "runtime.handover_paused",
                  runId: request.runId,
                  continuationRef,
                  toolCallId: invocation.toolCallId,
                  occurredAt: this.now(),
                }),
                allowed,
              );
            },
            unknown: (invocation, result) => {
              unknownTool ??= {
                type: "runtime.result_unknown",
                runId: request.runId,
                toolCallId: invocation.toolCallId,
                capabilityRef: invocation.capabilityRef,
                externalActionId: result.externalActionId,
                occurredAt: this.now(),
              };
              this.#activeSessions.get(request.runId)?.agent.abort();
            },
          }),
        ),
        resourceLoader,
        sessionManager,
        settingsManager,
      });
      const session = created.session;
      const activeNames = new Set([
        ...(head.toolsAdded ?? []).map(({ name }) => name),
        ...toolsDeclaredSinceCompaction(
          sessionManager
            .getBranch()
            .flatMap((entry) => (entry.type === "message" ? [entry.message] : [])),
        ),
      ]);
      offeredNames = activeNames;
      if (descriptors.some(({ name }) => !activeNames.has(name)))
        session.setActiveToolsByName([...activeNames]);
      restored = resumed ? restorePiToolBatch(session, resumed.batch) : undefined;
      this.#activeSessions.set(request.runId, session);
      const subscribeBackground = () =>
        this.#dependencies.tools.subscribeBackground?.(request.runId, (notice) =>
          steer(session, backgroundCommandMessage(notice)),
        );
      if (continuation?.backgroundTaskRefs?.length)
        await this.#dependencies.tools.resumeBackground?.(
          request.runId,
          continuation.backgroundTaskRefs,
        );
      let unsubscribeBackground = restored ? undefined : subscribeBackground();
      const steerNote = (note: RuntimeSteerNote): boolean =>
        note.cutsIn ? cutIn(note) : steer(session, followUpMessage(note));
      const unsubscribeSteer = this.#dependencies.tools.subscribeSteer?.(request.runId, steerNote);
      const stepEnds = this.#dependencies.tools.followStepEnds?.(request.runId);
      const unsubscribeStepEnds = stepEnds
        ? session.agent.subscribe(async (event) => {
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
              suspended ||
              unknownTool ||
              toolProgress.blocked ||
              this.#cancelledRuns.has(request.runId)
            )
              return;
            for (const note of await stepEnds.take()) steerNote(note);
          })
        : undefined;

      let savedMessages: readonly unknown[] = [];
      const captureHistory = (
        messages: AgentSession["messages"],
      ): Promise<RuntimeHistoryReference | undefined> | undefined => {
        if (!this.#dependencies.projection.captureHistory) return undefined;
        const kept = structuredClone(persistedHistory(messages));
        savedMessages = kept;
        const pending = (this.#historyWrites.get(request.runId) ?? Promise.resolve()).then(() =>
          this.#dependencies.projection.captureHistory?.({
            runId: request.runId,
            dataClassification: this.#visibleOf(request),
            coveredRunIds: projection.coveredRunIds ?? [],
            messages: kept,
            ...(historyBase ? { base: historyBase } : {}),
          }),
        );
        this.#historyWrites.set(request.runId, pending);
        void pending.catch(() => session.abort());
        return pending;
      };

      const unsubscribe = session.subscribe((event) => {
        if (round) round.activeAt = performance.now();
        if (event.type === "message_end" && event.message.role === "custom") {
          const delivered = steeredMessageKey(event.message);
          undelivered = undelivered.filter((message) => steeredMessageKey(message) !== delivered);
          const { customType, details } = event.message;
          if (customType === OWNER_FOLLOW_UP_MESSAGE_TYPE)
            toldNext = [...toldNext, (details as { readonly ref: string }).ref];
        }
        if (event.type === "tool_execution_start") workDone = true;
        if (event.type === "message_update" && event.message.role === "assistant")
          if (event.assistantMessageEvent) {
            pace?.heard(event.assistantMessageEvent);
            if (thoughtLeftItsBlock(event.message.content, event.assistantMessageEvent))
              callWrittenInThought?.();
          }
        if (event.type === "message_end" && event.message.role === "assistant")
          pace?.messageEnded();
        if (event.type === "message_start") answerSaid = false;
        if (event.type === "message_end" && event.message.role === "assistant")
          answerSaid =
            event.message.stopReason === "stop" &&
            !event.message.content.some(({ type }) => type === "toolCall");
        if (event.type === "compaction_start") {
          compacting = true;
          if (answerSaid) stepEnds?.tidying(() => session.abortCompaction());
        }
        if (event.type === "compaction_end") {
          compacting = false;
          if (answerSaid) stepEnds?.tidying(null);
          if (event.result === undefined && !event.aborted && event.errorMessage)
            this.#dependencies.onModelStreamFailed?.(request, {
              code: "PI_COMPACTION_FAILED",
              message: loggableModelFailure(event.errorMessage),
            });
        }
        const historyWrite =
          !suspended && (event.type === "message_end" || event.type === "compaction_end")
            ? captureHistory(session.messages)
            : undefined;

        if (
          event.type === "compaction_end" &&
          event.willRetry &&
          !event.aborted &&
          event.result !== undefined
        ) {
          const snapshot = memorySnapshotAfterCompaction(session.messages, projection);
          if (snapshot)
            void session
              .sendCustomMessage(snapshot, { deliverAs: "steer" })
              .catch(() => session.abort());
          const environment = runtimeEnvironmentAfterCompaction(
            session.messages,
            projection,
            environmentSending(systemPrompt, timeZone),
          );
          if (environment)
            void session
              .sendCustomMessage(environment, { deliverAs: "steer" })
              .catch(() => session.abort());
        }

        if (
          event.type === "message_end" &&
          event.message.role === "custom" &&
          event.message.customType === OWNER_FOLLOW_UP_MESSAGE_TYPE
        ) {
          goingOn = undefined;
          stepsAtNote = null;
          if ((event.message.details as { readonly fromSystem?: true }).fromSystem !== true)
            ownerAnswered = false;
        }
        if (
          event.type === "message_end" &&
          event.message.role === "assistant" &&
          event.message.stopReason === "stop" &&
          !callsTool(event.message) &&
          saidInMessage(event.message.content).trim() !== ""
        )
          ownerAnswered = true;
        if (
          goingOn &&
          (event.type === "message_update" || event.type === "message_end") &&
          event.message.role === "assistant"
        ) {
          if (callsTool(event.message) && !onlyEndsQuietly(event.message)) {
            goingOn = undefined;
            show(event.message);
          } else if (event.type === "message_end") goingOn.unshownReply = event.message;
        }
        const unshown =
          goingOn !== undefined &&
          (event.type === "message_start" ||
            event.type === "message_update" ||
            event.type === "message_end") &&
          event.message.role === "assistant";

        if (
          !unshown &&
          (event.type === "message_update" || event.type === "message_end") &&
          event.message.role === "assistant"
        )
          shown.writing = {
            timestamp: event.message.timestamp,
            text: saidInMessage(event.message.content),
          };
        if (event.type === "message_end" && event.message.role === "assistant" && !unshown)
          endedByTool = undefined;
        if (event.type === "message_end" && !suspended && !unshown) {
          shown.account.observe(event.message);
          opening.judge();
        }
        opening.withdrawOnceAnswering();

        if (
          this.#dependencies.onAssistantText &&
          !unshown &&
          event.type === "message_update" &&
          event.message.role === "assistant" &&
          writesWords(event.message.content, event.assistantMessageEvent)
        ) {
          try {
            this.#dependencies.onAssistantText(request, {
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
            this.#dependencies.onAssistantTextOver?.(request, event.message);
          } catch {}
        }

        if (
          event.type === "message_update" &&
          event.message.role === "assistant" &&
          event.assistantMessageEvent &&
          repeating.heard(
            event.message,
            event.assistantMessageEvent,
            askedAfterCircles ? SECOND_LOOK : FIRST_LOOK,
          )
        )
          wentRoundInCircles?.(event.message);

        if (event.type === "message_update" || event.type === "message_end")
          this.#reportToolCallProgress(request, event, shownToolProgress, (shown) => {
            shownToolProgress = shown;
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
          occurredAt: this.now(),
          historyWrite,
          notLoaded: event.type === "tool_execution_end" && calledBeforeLoading(event.toolName),
        };
        void enqueue(async () => {
          const event = observed.event;
          if (suspended) return;
          if (restored && event.type === "agent_end") settled = true;
          if (event.type === "message_end" && event.message.role === "assistant" && !unshown) {
            finalAssistant = event.message;
          }
          const mapped = await this.mapEvent(
            request,
            event,
            descriptorsByName,
            () => ++turnIndex,
            () => turnIndex,
            () => ++messageSequence,
            () => {
              const answered = servedModel;
              servedModel = undefined;
              return answered;
            },
            lastModelResponse,
            observed.occurredAt,
            runLog,
            observed.historyWrite,
            observed.notLoaded,
          );
          for (const mappedEvent of mapped.events) {
            if ((toolProgress.blocked || unshown) && mappedEvent.type === "runtime.failed")
              continue;
            if (
              unknownTool &&
              (mappedEvent.type === "runtime.failed" || mappedEvent.type === "runtime.cancelled")
            )
              continue;
            await emit(
              unshown && mappedEvent.type === "runtime.message"
                ? { ...mappedEvent, unshown: true }
                : await withProviderWords(mappedEvent, fallback, chosenModelRef, servingModelRef),
            );
          }
          settled ||= mapped.settled;
          failed ||= mapped.failed && !unshown;
          aborted ||= mapped.aborted;
        });
      });

      try {
        const { images = [], livePicture } = projection.prompt;
        const pictures = [...images, ...(livePicture ? [livePicture] : [])].map(imageBlock);
        if (restored) await session.agent.continue();
        else
          await session.prompt(turn, {
            expandPromptTemplates: false,
            source: "extension",
            ...(pictures.length > 0 ? { images: pictures } : {}),
          });
        await session.waitForIdle();
        await eventChain;
        const goOnIfNeeded = async () => {
          const note = await reviewEnding();
          if (!note) return;
          await session.sendCustomMessage(note, { triggerTurn: true });
          await session.waitForIdle();
          await eventChain;
        };
        if (restored && !session.agent.hasQueuedMessages()) await goOnIfNeeded();
        await this.#continueForSteeredNotices(session, stillWorking, goOnIfNeeded);
        await eventChain;
        if (goingOn && stillWorking()) await captureHistory(beforeLastGoOn(session.messages));
        await this.#historyWrites.get(request.runId);
      } finally {
        pace?.end();
        unsubscribeSteer?.();
        unsubscribeStepEnds?.();
        stepEnds?.close();
        unsubscribeBackground?.();
        unsubscribe();
        session.dispose();
        this.#activeSessions.delete(request.runId);
        this.#historyWrites.delete(request.runId);
      }
      if (keptRequest !== undefined)
        await this.#rememberKeptRequest(request, keptRequest, bundle?.redactionRuleset);

      if (suspended && !this.#cancelledRuns.has(request.runId)) {
        emit(suspended);
      } else if (unknownTool) {
        emit(unknownTool);
      } else if (this.#cancelledRuns.has(request.runId) || aborted) {
        emit({
          type: "runtime.cancelled",
          runId: request.runId,
          reasonCode: "PI_ABORTED",
          occurredAt: this.now(),
        });
      } else if (toolProgress.blocked) {
        emit({
          type: "runtime.failed",
          runId: request.runId,
          errorCode: "PI_TOOL_LOOP_DETECTED",
          occurredAt: this.now(),
        });
      } else if (!failed && settled) {
        if (
          endedByTool === undefined &&
          finalAssistant &&
          (finalAssistant.content.some((part) => part.type === "toolCall") ||
            (finalAssistant.stopReason !== "stop" && finalAssistant.stopReason !== "toolUse"))
        ) {
          emit(
            runtimeFailure(
              request,
              this.now(),
              !gaveUpInCircles &&
                finalAssistant.stopReason === "length" &&
                (finalAssistant.usage?.output ?? MIN_CONTEXT_ANSWER_TOKENS) <
                  MIN_CONTEXT_ANSWER_TOKENS
                ? PI_CONTEXT_WINDOW_EXHAUSTED
                : "PI_FINAL_ANSWER_INCOMPLETE",
            ),
          );
          return;
        }
        await opening.settled();
        const answered = joinedWords(shown.account.answered);
        const text =
          endedByTool?.how === "closed"
            ? endedByTool.words
            : endsQuietly(endedByTool) && request.threadId !== null && !answered.trim()
              ? quietAnswer(endedByTool.how, shown.account.steps.length > 0)
              : answered;
        if (await this.#dependencies.asksAhead?.madeWay?.(request)) {
          if (this.#ready?.threadId === request.threadId) this.#ready = undefined;
        } else if (request.threadId !== null && inTime && startOn === undefined && !substitute)
          this.#ready =
            text === PASSED_OVER
              ? readyBefore
              : {
                  threadId: request.threadId,
                  request,
                  modelRef: request.modelRef,
                  projection: withoutLivePicture(projection),
                  systemPrompt,
                  tools: head.toolsAdded,
                  options: openingOptions,
                  messages: savedMessages,
                  resultCapTokens,
                  redactionRuleset: bundle?.redactionRuleset,
                };
        if (!text.trim()) {
          emit(
            request.threadId !== null
              ? runtimeFailure(request, this.now(), "PI_FINAL_ANSWER_EMPTY")
              : {
                  type: "runtime.completed",
                  runId: request.runId,
                  output: { kind: "no-answer" },
                  occurredAt: this.now(),
                },
          );
          return;
        }
        const contentRef = await this.#dependencies.projection.captureFinalAnswer({
          runId: request.runId,
          text: redactMachineSecrets(text),
          dataClassification: this.#visibleOf(request),
        });
        if (this.#cancelledRuns.has(request.runId)) {
          emit({
            type: "runtime.cancelled",
            runId: request.runId,
            reasonCode: "PI_ABORTED",
            occurredAt: this.now(),
          });
          return;
        }
        emit({
          type: "runtime.completed",
          runId: request.runId,
          output: { kind: "assistant-answer", contentRef },
          occurredAt: this.now(),
        });
      } else if (!failed) {
        emit(runtimeFailure(request, this.now(), "PI_RUNTIME_DID_NOT_SETTLE"));
      }
    } catch (error) {
      await eventChain.catch(() => undefined);
      const code =
        error instanceof Error && error.message.startsWith("PI_UNKNOWN_EVENT_TYPE:")
          ? "PI_UNKNOWN_EVENT_TYPE"
          : "PI_RUNTIME_ERROR";
      emit(
        unknownTool ?? {
          type: "runtime.failed",
          runId: request.runId,
          errorCode: code,
          causeCode: failureCause(error),
          occurredAt: this.now(),
        },
      );
      this.#activeSessions.delete(request.runId);
    } finally {
      this.#shownAnswers.delete(request.runId);
    }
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
    reconciliation: {
      readonly resultCapTokens: number;
      completedResult(
        toolCallId: string,
      ): RestoredPiToolBatch["completedResults"][number] | undefined;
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
    },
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
