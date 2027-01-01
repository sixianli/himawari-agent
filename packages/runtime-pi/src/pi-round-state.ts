import type { AssistantMessage, Context, SimpleStreamOptions } from "@earendil-works/pi-ai";
import {
  isOwnerTellCall,
  isQuietEndingCall,
  type PayloadRef,
  type RunAccount,
  type RuntimeEvent,
  type RuntimeProjection,
  type RuntimeRequest,
  type SaidWords,
} from "@himawari-agent/application/runtime-port";
import type { PiModelBinding } from "./model-binding.js";
import type { AuthorizedPiResources } from "./pi-runtime-dependencies.js";

export type RuntimeTurnId = Extract<
  RuntimeEvent,
  { readonly type: "runtime.turn_completed" }
>["turnId"];

export interface ReadyRound {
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

export interface KeptRequest {
  readonly binding: PiModelBinding;
  readonly context: Context;
  readonly options: SimpleStreamOptions | undefined;
  readonly usage: AssistantMessage["usage"];
  readonly sentAt: string;
}

export interface ShownAnswer {
  readonly request: RuntimeRequest;
  account: RunAccount;
  writing: SaidWords | undefined;
}

export function writesWords(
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

export function wordsAreOver(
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

export const KNOWN_IGNORED_EVENTS = new Set([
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

export interface RunLogPointers {
  assistantRef: PayloadRef | undefined;
  readonly toolEndedAt: Map<string, string>;
  readonly toolsStarted: Set<string>;
}

export const EMPTY_RESOURCES: AuthorizedPiResources = Object.freeze({
  extensionPaths: Object.freeze([]),
  skillPaths: Object.freeze([]),
  promptTemplatePaths: Object.freeze([]),
});

export function runtimeFailure(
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

export function authorizedPaths(paths: readonly string[], field: string): string[] {
  if (paths.some((path) => typeof path !== "string" || path.trim().length === 0)) {
    throw new TypeError(`${field} must contain non-empty paths`);
  }
  if (new Set(paths).size !== paths.length) {
    throw new TypeError(`${field} must not contain duplicate paths`);
  }
  return [...paths];
}
