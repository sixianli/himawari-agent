import { createHash } from "node:crypto";
import type {
  Api,
  AssistantMessage,
  CacheRetention,
  Message,
  Model,
  SimpleStreamOptions,
  SystemMessage,
  ToolResultMessage,
  UserMessage,
} from "@earendil-works/pi-ai";
import {
  type AgentSession,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import {
  type RuntimeProjection,
  type RuntimeProjectionContent,
  type RuntimeProjectionMessage,
  type RuntimeRequest,
  stepsWithoutResult,
} from "@himawari-agent/application/runtime-port";
import {
  CHAT_EARLIER_TALK_LEFT_OUT,
  CHAT_TURN_ABORTED,
  STEP_GOES_ON_ASIDE,
} from "@himawari-agent/prompt-catalog";
import { compactionModelOverrides } from "./compaction-prefix.js";
import { nativeHistoryMessages } from "./pi-native-history.js";
import { withoutToolsKeptThroughCompaction } from "./tool-loadout.js";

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

export const NOTHING_USED: AssistantMessage["usage"] = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

export function compactionSettings(model: Model<Api>, compactsAhead = false): SettingsManager {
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

export function piSessionId(request: RuntimeRequest): string {
  const conversation =
    request.threadId === null
      ? ["pi-session.v1", request.ownerId, request.agentId, request.sessionId, request.threadId]
      : ["pi-thread.v1", request.ownerId, request.agentId, request.threadId];
  return `himawari-${createHash("sha256").update(JSON.stringify(conversation)).digest("hex")}`;
}

export function summaryOptions(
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

export function prehydrateSession(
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
