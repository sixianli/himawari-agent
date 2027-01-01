import type { CacheRetention } from "@earendil-works/pi-ai";
import type {
  CreateAgentSessionOptions,
  CreateAgentSessionResult,
} from "@earendil-works/pi-coding-agent";
import type {
  DataClassification,
  ModelEgress,
  ModelInvocationAdmissionResolver,
  ModelRequestTextKeeperPort,
  ModelUsageStorePort,
  OwnerTimeZoneReader,
  RunAccount,
  RunEndingReviewPort,
  RunInCallPort,
  RuntimeContinuationPort,
  RuntimeEvent,
  RuntimeProjectionPort,
  RuntimePromptBundlePort,
  RuntimeRequest,
  RuntimeToolPort,
} from "@himawari-agent/application/runtime-port";
import type { AdmittedRequest } from "./admitted-model-stream.js";
import type { AheadOutcome } from "./ask-ahead.js";
import type { CacheKeepaliveSnapshot } from "./cache-keepalive.js";
import type { ModelResponse, PiModelBindingPort, PiModelFallback } from "./model-binding.js";
import type { OpeningWordsPort } from "./opening-words.js";
import type { RuntimeTurnId } from "./pi-round-state.js";
import type { PiToolRefusalLimits } from "./pi-tool-progress-guard.js";
import type { CallLimits, ThinkingLimits } from "./thinking-pace.js";
import type { RuntimeToolCallProgress } from "./tool-call-progress.js";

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

export interface AuthorizedPiResources {
  readonly extensionPaths: readonly string[];
  readonly skillPaths: readonly string[];
  readonly promptTemplatePaths: readonly string[];
}

export interface PiRuntimeResourcePort {
  resolveAuthorized(runId: RuntimeRequest["runId"]): Promise<AuthorizedPiResources>;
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
