import type { AgentId, OwnerId, RunId, SessionId, ThreadId, TurnId } from "@himawari-agent/domain";
import type { CorrelationId, DataClassification, JsonObject, PayloadRef } from "./common.js";
import type { ProductContextBlockKind } from "./context-projection.js";
import type { MemoryDates } from "./memory-dates.js";
import type { ModelRefusalReason } from "./model-availability.js";
import type { ModelInvocationPricing } from "./model-invocation.js";
import type { RunExecutionLeaseClaim } from "./run-dispatch.js";
import type { ToolResultOutcome } from "./run-observations.js";
import type { ToolFailureCode } from "./tool-failures.js";

export type { ProductContextEnvelopeV1 } from "./context-projection.js";

export interface MemoryRecord {
  readonly id: string;
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly contentRef: PayloadRef;
  readonly sourceRef: string;
  readonly searchTerms: readonly string[];
  readonly dataClassification: DataClassification;
  readonly updatedAt: string;
  readonly dates?: MemoryDates;
}

export interface MemoryCandidate extends MemoryRecord {
  readonly score: number;
}

export interface MemorySearchRequest {
  readonly signal?: AbortSignal;
  readonly deadlineAt?: string;
  readonly runId?: RunId;
  readonly executionLease?: RunExecutionLeaseClaim;
  readonly dataClassification?: DataClassification;
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly queryRef: PayloadRef;
  readonly queryText?: string;
  readonly queryTerms: readonly string[];
  readonly limit: number;
  readonly among?: readonly string[];
  readonly anySimilarity?: boolean;
}

export interface MemoryWriteProposal {
  readonly id: string;
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly contentRef: PayloadRef;
  readonly sourceRef: string;
  readonly searchTerms: readonly string[];
  readonly dataClassification: DataClassification;
  readonly proposedAt: string;
}

export interface MemoryCorrection {
  readonly memoryId: string;
  readonly contentRef: PayloadRef;
  readonly sourceRef: string;
  readonly searchTerms: readonly string[];
  readonly correctedAt: string;
}

export interface MemoryPort {
  search(request: MemorySearchRequest): Promise<readonly MemoryCandidate[]>;
  proposeWrite(proposal: MemoryWriteProposal): Promise<void>;
  listWriteProposals(agentId: AgentId): Promise<readonly MemoryWriteProposal[]>;
  commitWrite(proposalId: string, memoryId: string, committedAt: string): Promise<MemoryRecord>;
  correct(correction: MemoryCorrection): Promise<MemoryRecord>;
  delete(memoryId: string): Promise<boolean>;
}

export interface ModelDescriptor {
  readonly ref: string;
  readonly provider: string;
  readonly model: string;
  readonly version: string;
  readonly routingClass: ModelRoutingClass;
  readonly priority: number;
  readonly disclosure: ModelDisclosure;
  readonly capabilities: readonly string[];
  readonly secretRequirement: ModelSecretRequirement | null;
}

export type ModelRoutingClass = "primary" | "local" | "fallback";

export type ModelDisclosure = "local_only" | "trusted_remote" | "external_remote";

export interface ModelSecretRequirement {
  readonly secretRef: string;
  readonly secretVersion: string;
  readonly purpose: string;
}

export interface ModelInvocationRequest {
  readonly signal?: AbortSignal;
  readonly invocationId: string;
  readonly runId: RunId;
  readonly modelRef: string;
  readonly inputRef: PayloadRef;
  readonly dataClassification: DataClassification;
  readonly allowedDisclosureRef: string;
  readonly secretHandleRefs: readonly string[];
  readonly correlationId: CorrelationId;
}

export interface ModelProviderObservation {
  readonly provider: string | null;
  readonly model: string | null;
  readonly generationId: string | null;
}

export type ModelInvocationEvent =
  | {
      readonly type: "model.started";
      readonly invocationId: string;
      readonly occurredAt: string;
    }
  | {
      readonly type: "model.output";
      readonly invocationId: string;
      readonly sequence: number;
      readonly payloadRef: PayloadRef;
      readonly occurredAt: string;
    }
  | {
      readonly type: "model.completed";
      readonly invocationId: string;
      readonly inputTokens: number;
      readonly outputTokens: number;
      readonly cacheReadTokens?: number;
      readonly cacheWriteTokens?: number;
      readonly cacheReported?: boolean;
      readonly answeredPricing?: ModelInvocationPricing;
      readonly costMicros: number;
      readonly latencyMs: number;
      readonly providerObservation?: ModelProviderObservation;
      readonly occurredAt: string;
    }
  | {
      readonly type: "model.failed";
      readonly invocationId: string;
      readonly errorCode: string;
      readonly retryable: boolean;
      readonly latencyMs: number;
      readonly occurredAt: string;
      readonly rejection?: { readonly httpStatus: number | null };
    };

export interface ModelPort {
  listAvailable(): Promise<readonly ModelDescriptor[]>;
  invoke(request: ModelInvocationRequest): AsyncIterable<ModelInvocationEvent>;
}

export interface RuntimeRequest {
  readonly thinkingLevel?: import("./run-execution-source.js").RunThinkingLevel;
  readonly continuationRef?: PayloadRef;
  readonly executionDeadlineAt?: string;
  readonly stepLimitMs?: number;
  readonly historyFallback?: "previous_round";
  readonly modelCallsBefore?: number;
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly runId: RunId;
  readonly executionLease: RunExecutionLeaseClaim;
  readonly sessionId: SessionId;
  readonly threadId: ThreadId | null;
  readonly modelRef: string;
  readonly systemInstructionRef: PayloadRef;
  readonly contextEnvelopeRef: PayloadRef;
  readonly budget: JsonObject;
  readonly correlationId: CorrelationId;
  readonly dataClassification: DataClassification;
}

export type RuntimeSuccessfulOutput =
  | { readonly kind: "assistant-answer"; readonly contentRef: PayloadRef }
  | { readonly kind: "no-answer" };

export interface RuntimeModelRefusal {
  readonly provider: string;
  readonly reason: ModelRefusalReason;
  readonly httpStatus: number;
  readonly detail: string;
  readonly defaultAlsoRefused?: true;
}

export type RuntimeEvent =
  | {
      readonly type: "runtime.suspended";
      readonly runId: RunId;
      readonly continuationRef: PayloadRef;
      readonly approval: RuntimeApprovalWait;
      readonly occurredAt: string;
    }
  | {
      readonly type: "runtime.handover_paused";
      readonly runId: RunId;
      readonly continuationRef: PayloadRef;
      readonly toolCallId: string;
      readonly occurredAt: string;
    }
  | {
      readonly type: "runtime.result_unknown";
      readonly runId: RunId;
      readonly toolCallId: string;
      readonly capabilityRef: string;
      readonly externalActionId: string | null;
      readonly occurredAt: string;
    }
  | {
      readonly type: "runtime.model_started";
      readonly modelRef?: string;
      readonly thinkingLevel?: string;
      readonly runId: RunId;
      readonly occurredAt: string;
    }
  | {
      readonly type: "runtime.model_substituted";
      readonly runId: RunId;
      readonly chosenModelRef: string;
      readonly chosenModelName: string;
      readonly modelRef: string;
      readonly modelName: string;
      readonly provider: string;
      readonly reason: ModelRefusalReason;
      readonly httpStatus: number;
      readonly thinkingLevel: string;
      readonly occurredAt: string;
    }
  | {
      readonly type: "runtime.completed";
      readonly runId: RunId;
      readonly occurredAt: string;
      readonly output: RuntimeSuccessfulOutput;
    }
  | {
      readonly type: "runtime.turn_started";
      readonly runId: RunId;
      readonly turnIndex: number;
      readonly occurredAt: string;
    }
  | {
      readonly type: "runtime.message";
      readonly runId: RunId;
      readonly phase: "started" | "updated" | "ended";
      readonly role: string;
      readonly sequence: number;
      readonly progress?: RuntimeMessageProgress;
      readonly payloadRef?: PayloadRef;
      readonly servedModel?: string;
      readonly toolCallId?: string;
      readonly toolEndedAt?: string;
      readonly unshown?: true;
      readonly occurredAt: string;
    }
  | {
      readonly type: "runtime.provider_observation";
      readonly runId: RunId;
      readonly phase: "request" | "response";
      readonly status?: number;
      readonly occurredAt: string;
    }
  | ({
      readonly type: "runtime.history_recovered";
      readonly runId: RunId;
      readonly occurredAt: string;
    } & RuntimeHistoryRecovery)
  | {
      readonly type: "runtime.compaction_proposed";
      readonly runId: RunId;
      readonly proposalRef: PayloadRef;
      readonly occurredAt: string;
    }
  | {
      readonly type: "runtime.cancelled";
      readonly runId: RunId;
      readonly reasonCode: string;
      readonly occurredAt: string;
    }
  | {
      readonly type: "runtime.tool_intent";
      readonly runId: RunId;
      readonly capabilityRef: string;
      readonly toolCallId: string;
      readonly toolName: string;
      readonly payloadRef?: PayloadRef;
      readonly occurredAt: string;
    }
  | {
      readonly type: "runtime.tool_result";
      readonly runId: RunId;
      readonly capabilityRef: string;
      readonly toolCallId: string;
      readonly toolName: string;
      readonly outcome: ToolResultOutcome;
      readonly occurredAt: string;
    }
  | {
      readonly type: "runtime.turn_completed";
      readonly runId: RunId;
      readonly turnId: TurnId;
      readonly occurredAt: string;
    }
  | {
      readonly type: "runtime.failed";
      readonly runId: RunId;
      readonly errorCode: string;
      readonly refusal?: RuntimeModelRefusal;
      readonly causeCode?: string;
      readonly modelCalls?: number;
      readonly occurredAt: string;
    };

export type RuntimeCancelReason = "run_cancelled" | "execution_interrupted";

export interface AgentRuntimePort {
  run(request: RuntimeRequest): AsyncIterable<RuntimeEvent>;
  cancel(runId: RunId, reason: RuntimeCancelReason): Promise<void>;
  pauseForHandover?(limitMs: number): void;
  idleMs?(runId: RunId): number | undefined;
  noteRound?(runId: RunId, note: RuntimeRoundNote): void;
  captureStoppedAnswer?(runId: RunId): Promise<PayloadRef | null>;
}

export interface RuntimeRoundNote {
  readonly modelContent: string;
  readonly refuseTools?: string;
}

export interface RuntimeMessageProgress {
  readonly timestamp: unknown;
  readonly model: string;
  readonly content: readonly (
    | { readonly type: "text" | "thinking" }
    | {
        readonly type: "toolCall";
        readonly id: string;
        readonly name: string;
        readonly arguments: Readonly<Record<string, string>>;
        readonly streaming: { readonly characters: number; readonly bytes: number };
      }
  )[];
  readonly thinkingBoundary?: {
    readonly phase: "started" | "ended";
    readonly contentIndex: number;
  };
  readonly outputBoundary?: { readonly kind: "text" | "toolCall"; readonly contentIndex: number };
}

export interface RuntimeCompactionProposal {
  readonly runId: RunId;
  readonly sessionId: SessionId;
  readonly summary: string;
  readonly firstKeptEntryId: string;
  readonly tokensBefore: number;
  readonly dataClassification: DataClassification;
}

export type RuntimeProjectionContent =
  | {
      readonly type: "text";
      readonly text: string;
    }
  | {
      readonly type: "tool_call";
      readonly id: string;
      readonly name: string;
      readonly arguments: JsonObject;
    };

export type RuntimeProjectionMessage =
  | {
      readonly id: string;
      readonly role: "user" | "assistant";
      readonly content: readonly RuntimeProjectionContent[];
      readonly occurredAt: string;
      readonly stopReason?: "stop" | "length" | "toolUse" | "error" | "aborted";
    }
  | {
      readonly id: string;
      readonly role: "tool_result";
      readonly toolCallId: string;
      readonly toolName: string;
      readonly content: readonly Extract<RuntimeProjectionContent, { readonly type: "text" }>[];
      readonly isError: boolean;
      readonly occurredAt: string;
    };

export interface RuntimeProjectionCompaction {
  readonly summary: string;
  readonly firstKeptMessageId: string;
  readonly tokensBefore: number;
}

export interface RuntimeHistoryRecovery {
  readonly reason: "unreadable" | "refused";
  readonly causeCode: string | null;
  readonly roundsBack: number;
  readonly continuedFrom: "earlier_round" | "thread_messages";
}

export interface RuntimeProjectionContext {
  readonly nativeHistory?: import("./runtime-history.js").RuntimeHistoryState;
  readonly coveredRunIds?: readonly RunId[];
  readonly interruptedRunId?: RunId;
  readonly stepsGoOnAside?: true;
  readonly history: readonly RuntimeProjectionMessage[];
  readonly prompt: {
    readonly id: string;
    readonly content: string;
    readonly occurredAt: string;
    readonly images?: readonly RuntimeProjectionImage[];
    readonly livePicture?: RuntimeProjectionImage;
    readonly from?: "outside";
  };
  readonly contextBlocks: readonly RuntimeProjectionContextBlock[];
  readonly recallOnItsWay?: Promise<readonly RuntimeProjectionContextBlock[]>;
  readonly compaction?: RuntimeProjectionCompaction;
}

export interface RuntimeProjectionImage {
  readonly mimeType: string;
  readonly data: string;
  readonly ofPhoneScreen?: true;
  readonly words?: string;
}

export interface RuntimeProjectionContextBlock {
  readonly authority: "non-authoritative";
  readonly kind: ProductContextBlockKind | "system-history" | "worker-result";
  readonly ref: string;
  readonly content: string;
  readonly sourceRef?: string;
  readonly dataClassification: DataClassification;
  readonly productRole?: "system";
  readonly dates?: MemoryDates;
}

export type RuntimeProjectionRequest = Pick<
  RuntimeRequest,
  | "ownerId"
  | "agentId"
  | "runId"
  | "sessionId"
  | "threadId"
  | "systemInstructionRef"
  | "contextEnvelopeRef"
  | "dataClassification"
  | "historyFallback"
> & { readonly askedAhead?: true };

export interface RuntimeProjection extends RuntimeProjectionContext {
  readonly systemInstruction: string;
  readonly answerLocaleRef?: string;
  readonly needsMoreThought?: true;
  readonly contentClassification?: DataClassification;
  readonly ownerAttachments?: number;
  readonly historyRecovery?: RuntimeHistoryRecovery;
}

export interface RuntimeProjectionPort {
  captureHistory?(
    input: Parameters<import("./runtime-history.js").RuntimeHistoryPort["save"]>[0],
  ): Promise<import("./runtime-history.js").RuntimeHistoryReference>;
  loadHistory?(
    reference: import("./runtime-history.js").RuntimeHistoryReference,
    classification: DataClassification,
  ): Promise<import("./runtime-history.js").RuntimeHistoryState>;
  historyMessageRef?(
    head: import("./run-payload-artifacts.js").ConversationHead,
  ): Promise<PayloadRef>;
  resolveProjection(input: RuntimeProjectionRequest): Promise<RuntimeProjection>;
  captureFinalAnswer(input: {
    readonly runId: RunId;
    readonly text: string;
    readonly dataClassification: DataClassification;
  }): Promise<PayloadRef>;
  captureStoppedAnswer?(input: {
    readonly runId: RunId;
    readonly text: string;
    readonly dataClassification: DataClassification;
  }): Promise<PayloadRef>;
  proposeCompaction(input: RuntimeCompactionProposal): Promise<PayloadRef>;
}

export type RuntimeToolDescriptor =
  | RuntimeCustomToolDescriptor
  | RuntimeBuiltinReadDescriptor
  | RuntimeBuiltinCodingDescriptor
  | RuntimeToolResultRecallDescriptor
  | RuntimeToolSearchDescriptor
  | RuntimeOwnerTellDescriptor
  | RuntimeReplySkipDescriptor
  | RuntimeEndCallDescriptor;

export interface RuntimeReplySkipDescriptor {
  readonly definition: "reply-skip";
  readonly name: "reply_skip";
  readonly capabilityRef: string;
}

export interface RuntimeEndCallDescriptor {
  readonly definition: "end-call";
  readonly name: "end_call";
  readonly capabilityRef: string;
}

export interface RuntimeOwnerTellDescriptor {
  readonly definition: "owner-tell";
  readonly name: "user_tell";
  readonly capabilityRef: string;
}

export interface RuntimeToolSearchDescriptor {
  readonly definition: "tool-search";
  readonly name: "tool_search";
  readonly capabilityRef: string;
}

export interface RuntimeToolResultRecallDescriptor {
  readonly definition: "tool-result-recall";
  readonly name: "tool_result_get";
  readonly capabilityRef: string;
}

export interface RuntimeBuiltinCodingDescriptor {
  readonly definition: "builtin-coding";
  readonly name: "read" | "write" | "edit" | "bash" | "find" | "grep" | "ls";
  readonly capabilityRef: string;
  readonly executionMode?: "parallel";
}

export interface RuntimeBuiltinReadDescriptor {
  readonly definition: "builtin-read";
  readonly name: "read";
  readonly capabilityRef: string;
}

export interface RuntimeCustomToolDescriptor {
  readonly definition?: never;
  readonly capabilityRef: string;
  readonly name: string;
  readonly description: string;
  readonly promptGuidelines?: readonly string[];
  readonly parameters: JsonObject;
  readonly executionMode?: "parallel";
  readonly alwaysResident?: true;
  readonly contextRetention?: "keep";
  readonly showsWebPages?: true;
  readonly usedEveryRun?: true;
  readonly quoteArgument?: string;
}

export interface RuntimeQuotedToolResult {
  readonly toolName: string;
  readonly toolCallId: string;
  readonly arguments: JsonObject;
}

export interface RuntimeToolInvocation {
  readonly quotedFrom?: readonly RuntimeQuotedToolResult[];
  readonly toolBatchRef?: string;
  readonly context?: Pick<
    RuntimeRequest,
    "threadId" | "modelRef" | "executionLease" | "continuationRef"
  >;
  readonly executionDeadlineAt?: string;
  readonly runId: RunId;
  readonly toolCallId: string;
  readonly capabilityRef: string;
  readonly arguments: JsonObject;
  readonly actionReason?: string;
  readonly ownerAnswered?: boolean;
  readonly dataClassification: DataClassification;
}

export type RuntimeToolPreflightDecision = {
  readonly permissionDecisionRef: string;
  readonly reasonCode: string;
} & ({ readonly allowed: true } | { readonly allowed: false; readonly errorCode: ToolFailureCode });

export interface RuntimeApprovalWait {
  readonly approvalRequestId: string;
  readonly semanticSnapshotHash: string;
  readonly expiresAt: string;
}

export interface RuntimeContinuationPort {
  save(request: RuntimeRequest, value: unknown): Promise<PayloadRef>;
  load(request: RuntimeRequest, ref: PayloadRef): Promise<unknown>;
}

export interface RuntimeToolSettledResult {
  readonly dispatchState?: "not_sent" | "possibly_sent" | "accepted";
  readonly executionTiming?: { readonly startedAt: string; readonly endedAt: string };
  readonly outcome: "succeeded" | "failed" | "result_unknown";
  readonly resultRef: PayloadRef | null;
  readonly errorCode: ToolFailureCode | null;
  readonly externalActionId: string | null;
  readonly modelContent: string;
  readonly modelImages?: readonly RuntimeProjectionImage[];
  readonly displayImageRef?: PayloadRef;
  readonly contentClassification?: DataClassification;
  readonly refused?: true;
  readonly closingWords?: string;
  readonly answerDone?: true;
}

export interface RuntimeToolSuspendedResult {
  readonly outcome: "awaiting_approval";
  readonly approval: RuntimeApprovalWait;
  readonly resultRef: null;
  readonly errorCode: null;
  readonly externalActionId: null;
  readonly modelContent: "";
}

export type RuntimeToolExecutionResult = RuntimeToolSettledResult | RuntimeToolSuspendedResult;

export interface RuntimeBackgroundCommandNotice {
  readonly taskRef: string;
  readonly modelContent: string;
}

export interface RuntimeSteerNote {
  readonly ref: string;
  readonly modelContent: string;
  readonly images?: readonly RuntimeProjectionImage[];
  readonly livePicture?: RuntimeProjectionImage;
  readonly cutsIn?: true;
  readonly fromSystem?: true;
}

export interface RuntimeStepEnd {
  take(): Promise<readonly RuntimeSteerNote[]>;
  answering(now: boolean): void;
  tidying(abandon: (() => void) | null): void;
  close(): void;
}

export interface RuntimeWebHistory {
  shown(address: string): boolean;
  sent(): readonly { readonly tool: string; readonly arguments: JsonObject }[];
}

export interface RuntimeToolPort {
  followStepEnds?(runId: RunId): RuntimeStepEnd;
  carriedNotes?(runId: RunId): Promise<readonly RuntimeSteerNote[]>;
  subscribeSteer?(runId: RunId, listener: (note: RuntimeSteerNote) => boolean): () => void;
  wordsHeard?(runId: RunId, refs: readonly string[], at: string): void;
  wordsHeld?(runId: RunId, ref: string): void;
  subscribeBackground?(
    runId: RunId,
    listener: (notice: RuntimeBackgroundCommandNotice) => boolean,
  ): () => void;
  backgroundTaskRefs?(runId: RunId): readonly string[];
  resumeBackground?(runId: RunId, taskRefs: readonly string[]): Promise<void>;
  listAuthorized(runId: RunId): Promise<readonly RuntimeToolDescriptor[]>;
  preflight(invocation: RuntimeToolInvocation): Promise<RuntimeToolPreflightDecision>;
  execute(
    invocation: RuntimeToolInvocation,
    options?: {
      readonly signal?: AbortSignal;
      readonly tellFirst?: boolean;
      readonly webHistory?: RuntimeWebHistory;
    },
  ): Promise<RuntimeToolExecutionResult>;
}
