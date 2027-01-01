import type { AgentSession } from "@earendil-works/pi-coding-agent";
import type {
  RuntimeToolDescriptor,
  RuntimeToolInvocation,
  ToolFailureCode,
} from "@himawari-agent/application/runtime-port";
import {
  END_CALL_NOT_IN_CALL,
  OWNER_TELL_QUIET_RUN,
  REPLY_SKIP_OWNER_WAITS,
  TOOL_POLICY_BLOCKED_FILE_AUTHORIZATION,
  TOOL_POLICY_BLOCKED_FILE_REQUEST,
  TOOL_POLICY_BLOCKED_HANDLE,
  TOOL_POLICY_BLOCKED_MEMORY_RECALL,
  TOOL_POLICY_BLOCKED_OTHER,
  TOOL_POLICY_BLOCKED_REMINDER,
  TOOL_POLICY_BLOCKED_TASK_MANAGEMENT,
  TOOL_TALK_ONLY_RUN,
} from "@himawari-agent/prompt-catalog";

export function toolBatchRef(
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

export function rejectedBeforeRun(result: unknown): unknown {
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

export function safeArguments(value: unknown): RuntimeToolInvocation["arguments"] {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return {};
  return value as RuntimeToolInvocation["arguments"];
}

export function toolProgressOutput(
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

export function policyBlockedText(reasonCode: string): string {
  return Object.hasOwn(POLICY_BLOCKED_TEXT, reasonCode)
    ? (POLICY_BLOCKED_TEXT[reasonCode] as string)
    : TOOL_POLICY_BLOCKED_OTHER.text;
}
