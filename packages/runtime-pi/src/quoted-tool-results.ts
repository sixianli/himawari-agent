import type { AgentSession } from "@earendil-works/pi-coding-agent";
import {
  type RuntimeQuotedToolResult,
  textHoldsQuote,
} from "@himawari-agent/application/runtime-port";

function stringLeaves(value: unknown): readonly string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(stringLeaves);
  if (value !== null && typeof value === "object")
    return Object.values(value).flatMap(stringLeaves);
  return [];
}

function readableTexts(text: string): readonly string[] {
  const start = text.search(/[[{]/u);
  if (start < 0) return [text];
  try {
    return [text, ...stringLeaves(JSON.parse(text.slice(start)))];
  } catch {
    return [text];
  }
}

export function quotedToolResults(
  messages: AgentSession["agent"]["state"]["messages"],
  quote: unknown,
): readonly RuntimeQuotedToolResult[] {
  if (typeof quote !== "string" || quote.trim().length === 0) return [];
  const calls = new Map<string, RuntimeQuotedToolResult["arguments"]>();
  const found: RuntimeQuotedToolResult[] = [];
  for (const message of messages) {
    if (message.role === "assistant") {
      for (const part of message.content)
        if (part.type === "toolCall")
          calls.set(part.id, part.arguments as RuntimeQuotedToolResult["arguments"]);
      continue;
    }
    if (message.role !== "toolResult" || message.isError) continue;
    const texts = message.content.flatMap((part) =>
      part.type === "text" ? readableTexts(part.text) : [],
    );
    if (!texts.some((text) => textHoldsQuote(quote, text))) continue;
    found.push({
      toolName: message.toolName,
      toolCallId: message.toolCallId,
      arguments: calls.get(message.toolCallId) ?? {},
    });
  }
  return found;
}
