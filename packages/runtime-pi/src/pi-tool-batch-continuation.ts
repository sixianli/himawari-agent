import { type AssistantMessage, createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import {
  type AgentSession,
  type NewSessionOptions,
  convertToLlm,
  type SessionEntry,
  SessionManager,
} from "@earendil-works/pi-coding-agent";
import type { ConversationHead } from "@himawari-agent/application/runtime-port";
import { nativeHistoryMessages } from "./pi-native-history.js";

type PiMessages = AgentSession["agent"]["state"]["messages"];
type PiToolResult = Extract<PiMessages[number], { role: "toolResult" }>;

export const PI_TOOL_BATCH_VERSION = "pi-tool-batch.v4";
const LEGACY_PI_TOOL_BATCH_VERSION = "pi-tool-batch.v3";

export interface PiToolBatchContinuation {
  readonly version: typeof PI_TOOL_BATCH_VERSION;
  readonly history: ConversationHead;
  readonly assistantIndex: number;
  readonly waitingToolCallId: string;
  readonly completedToolCallIds: readonly string[];
  readonly completedStreamOrdinal: number;
  readonly parallel?: true;
}

interface LegacyPiToolBatchContinuation {
  readonly version: typeof LEGACY_PI_TOOL_BATCH_VERSION;
  readonly entries: SessionEntry[];
  readonly systemPrompt: string;
  readonly assistant: AssistantMessage;
  readonly completedResults: PiToolResult[];
  readonly waitingToolCallId: string;
  readonly completedStreamOrdinal: number;
  readonly parallel?: true;
}

export type SavedPiToolBatch = PiToolBatchContinuation | LegacyPiToolBatchContinuation;

export interface RestoredPiToolBatch {
  readonly assistant: AssistantMessage;
  readonly completedResults: readonly PiToolResult[];
  readonly waitingToolCallId: string;
  readonly completedStreamOrdinal: number;
  readonly parallel: boolean;
}

type BatchSession = Pick<AgentSession, "messages" | "getActiveToolNames" | "getToolDefinition">;

export function capturePiToolBatch(
  session: BatchSession,
  waitingToolCallId: string,
  completedStreamOrdinal: number,
  history: ConversationHead,
): PiToolBatchContinuation {
  const messages = session.messages.filter((message) => message.role !== "system");
  if (history.length !== messages.length) throw new Error("PI_CONTINUATION_HISTORY_BEHIND");
  const index = messages.findLastIndex((message) => message.role === "assistant");
  const assistant = messages[index];
  if (!assistant || assistant.role !== "assistant")
    throw new Error("PI_CONTINUATION_BATCH_INVALID");
  const prefix = messages.slice(0, index);
  const last = prefix.at(-1);
  if (
    !last ||
    last.role === "assistant" ||
    modelVisible(restoredSession(prefix, "/").buildSessionContext().messages) !==
      modelVisible(prefix)
  )
    throw new Error("PI_CONTINUATION_PREFIX_INVALID");
  const batch = checkedBatch({
    assistant,
    completedResults: messages.slice(index + 1) as PiToolResult[],
    waitingToolCallId,
    completedStreamOrdinal,
    parallel: runsInParallel(session, assistant),
  });
  return {
    version: PI_TOOL_BATCH_VERSION,
    history: {
      runId: history.runId,
      segmentId: history.segmentId,
      length: history.length,
      dataClassification: history.dataClassification,
    },
    assistantIndex: index,
    waitingToolCallId,
    completedToolCallIds: batch.completedResults.map((result) => result.toolCallId),
    completedStreamOrdinal,
    ...(batch.parallel ? { parallel: true as const } : {}),
  };
}

export function piToolBatchSessionManager(
  saved: SavedPiToolBatch,
  history: readonly unknown[] | undefined,
  cwd: string,
  options?: NewSessionOptions,
): {
  readonly sessionManager: SessionManager;
  readonly batch: RestoredPiToolBatch;
} {
  if (saved?.version === LEGACY_PI_TOOL_BATCH_VERSION) return legacySession(saved, cwd, options);
  const checked = checkedSaved(saved);
  if (!history || history.length !== checked.history.length)
    throw new Error("PI_CONTINUATION_HISTORY_INVALID");
  const prefix = history.slice(0, checked.assistantIndex);
  const rest = history.slice(checked.assistantIndex);
  nativeHistoryMessages(rest);
  const [assistant, ...completedResults] = structuredClone(rest) as [
    AssistantMessage,
    ...PiToolResult[],
  ];
  if (
    completedResults.length !== checked.completedToolCallIds.length ||
    completedResults.some(
      (result, position) => result.toolCallId !== checked.completedToolCallIds[position],
    )
  )
    throw new Error("PI_CONTINUATION_RESULTS_INVALID");
  const batch = checkedBatch({
    assistant,
    completedResults,
    waitingToolCallId: checked.waitingToolCallId,
    completedStreamOrdinal: checked.completedStreamOrdinal,
    parallel: checked.parallel === true,
  });
  const sessionManager = restoredSession(prefix, cwd, options);
  const last = sessionManager.buildSessionContext().messages.at(-1);
  if (!last || last.role === "assistant") throw new Error("PI_CONTINUATION_PREFIX_INVALID");
  return { sessionManager, batch };
}

export function restorePiToolBatch(session: BatchSession, batch: RestoredPiToolBatch) {
  const checked = checkedBatch(batch);
  if (checked.parallel && !runsInParallel(session, checked.assistant))
    throw new Error("PI_CONTINUATION_PARALLEL_BATCH_INVALID");
  let consumed = false;
  const restoredResults = new Set<string>();
  return {
    completedStreamOrdinal: checked.completedStreamOrdinal,
    completedResult(toolCallId: string, toolName: string) {
      if (restoredResults.has(toolCallId)) return undefined;
      const result = checked.completedResults.find((result) => result.toolCallId === toolCallId);
      if (result && result.toolName !== toolName)
        throw new Error("PI_CONTINUATION_RESULT_TOOL_MISMATCH");
      if (result) restoredResults.add(toolCallId);
      return result ? structuredClone(result) : undefined;
    },
    takeReplay() {
      if (consumed) return undefined;
      consumed = true;
      const stream = createAssistantMessageEventStream();
      stream.push({
        type: "start",
        partial: structuredClone(checked.assistant),
      });
      stream.push({
        type: "done",
        reason: "toolUse",
        message: structuredClone(checked.assistant),
      });
      stream.end();
      return stream;
    },
  };
}

export function inspectPiToolBatch(value: unknown) {
  const version = (value as { version?: unknown } | null)?.version;
  if (version === LEGACY_PI_TOOL_BATCH_VERSION) {
    const saved = legacySession(value as LegacyPiToolBatchContinuation, "/").batch;
    return {
      completedStreamOrdinal: saved.completedStreamOrdinal,
      completedToolCallIds: saved.completedResults.map((result) => result.toolCallId),
      waitingToolCallId: saved.waitingToolCallId,
    };
  }
  if (version !== PI_TOOL_BATCH_VERSION) return undefined;
  const saved = checkedSaved(value as PiToolBatchContinuation);
  return {
    completedStreamOrdinal: saved.completedStreamOrdinal,
    completedToolCallIds: [...saved.completedToolCallIds],
    waitingToolCallId: saved.waitingToolCallId,
  };
}

function restoredSession(
  prefix: readonly unknown[],
  cwd: string,
  options?: NewSessionOptions,
): SessionManager {
  const manager = SessionManager.inMemory(cwd, options);
  for (const message of nativeHistoryMessages(prefix, {
    keepContextBlocks: true,
  }))
    manager.appendMessage(message);
  return manager;
}

function modelVisible(messages: PiMessages): string {
  return JSON.stringify(
    convertToLlm(messages)
      .filter((message) => message.role !== "system")
      .map(({ timestamp: _timestamp, ...message }) => message),
  );
}

function runsInParallel(session: BatchSession, assistant: AssistantMessage): boolean {
  const active = new Set(session.getActiveToolNames());
  return assistant.content
    .filter((part) => part.type === "toolCall")
    .every((call) => {
      const tool = active.has(call.name) ? session.getToolDefinition(call.name) : undefined;
      return tool !== undefined && tool.executionMode !== "sequential";
    });
}

function checkedSaved(saved: PiToolBatchContinuation): PiToolBatchContinuation {
  if (saved?.version !== PI_TOOL_BATCH_VERSION) throw new Error("PI_CONTINUATION_VERSION_INVALID");
  const history = saved.history as Partial<ConversationHead> | undefined;
  if (
    !history ||
    typeof history.runId !== "string" ||
    typeof history.segmentId !== "string" ||
    typeof history.dataClassification !== "string" ||
    !Number.isSafeInteger(history.length) ||
    !Number.isSafeInteger(saved.assistantIndex) ||
    saved.assistantIndex < 1 ||
    (history.length as number) <= saved.assistantIndex ||
    !Number.isSafeInteger(saved.completedStreamOrdinal) ||
    saved.completedStreamOrdinal < 1 ||
    typeof saved.waitingToolCallId !== "string" ||
    !Array.isArray(saved.completedToolCallIds) ||
    !saved.completedToolCallIds.every((id) => typeof id === "string") ||
    (history.length as number) !== saved.assistantIndex + 1 + saved.completedToolCallIds.length
  )
    throw new Error("PI_CONTINUATION_BATCH_INVALID");
  return saved;
}

function checkedBatch(batch: RestoredPiToolBatch): RestoredPiToolBatch {
  const { assistant, waitingToolCallId, completedStreamOrdinal, completedResults, parallel } =
    batch;
  if (
    !Number.isSafeInteger(completedStreamOrdinal) ||
    completedStreamOrdinal < 1 ||
    !assistant ||
    assistant.role !== "assistant" ||
    assistant.stopReason !== "toolUse" ||
    !assistant.content.some((part) => part.type === "toolCall" && part.id === waitingToolCallId)
  )
    throw new Error("PI_CONTINUATION_BATCH_INVALID");
  const calls = assistant.content.filter((part) => part.type === "toolCall");
  const waitingIndex = calls.findIndex((call) => call.id === waitingToolCallId);
  if (
    !Array.isArray(completedResults) ||
    completedResults.length !== (parallel ? 0 : waitingIndex) ||
    new Set(calls.map((call) => call.id)).size !== calls.length ||
    completedResults.some(
      (result, position) =>
        result.role !== "toolResult" ||
        result.toolCallId !== calls[position]?.id ||
        result.toolName !== calls[position]?.name ||
        (result.details as { productOutcome?: unknown } | undefined)?.productOutcome ===
          "result_unknown",
    )
  )
    throw new Error("PI_CONTINUATION_RESULTS_INVALID");
  return structuredClone({
    assistant,
    completedResults,
    waitingToolCallId,
    completedStreamOrdinal,
    parallel: parallel === true,
  });
}

function legacySession(
  saved: LegacyPiToolBatchContinuation,
  cwd: string,
  options?: NewSessionOptions,
): {
  readonly sessionManager: SessionManager;
  readonly batch: RestoredPiToolBatch;
} {
  const entries = saved.entries;
  if (
    typeof saved.systemPrompt !== "string" ||
    !Array.isArray(entries) ||
    entries.some(
      (entry) =>
        entry === null ||
        typeof entry !== "object" ||
        entry.type === ("session" as string) ||
        typeof entry.type !== "string" ||
        typeof entry.id !== "string",
    )
  )
    throw new Error("PI_CONTINUATION_PREFIX_INVALID");
  const batch = checkedBatch({
    assistant: saved.assistant,
    completedResults: saved.completedResults,
    waitingToolCallId: saved.waitingToolCallId,
    completedStreamOrdinal: saved.completedStreamOrdinal,
    parallel: saved.parallel === true,
  });
  const sessionManager = SessionManager.inMemory(cwd, options, structuredClone([...entries]));
  const last = sessionManager.buildSessionContext().messages.at(-1);
  if (!last || last.role === "assistant") throw new Error("PI_CONTINUATION_PREFIX_INVALID");
  return { sessionManager, batch };
}
