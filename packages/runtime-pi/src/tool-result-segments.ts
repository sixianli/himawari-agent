import type { ImageContent, TextContent, ToolResultMessage } from "@earendil-works/pi-ai";
import {
  renderPrompt,
  TOOL_RESULT_SEGMENT_MISSING,
  TOOL_RESULT_SEGMENT_NOTE,
  TOOL_RESULT_TRUNCATED_NOTE,
} from "@himawari-agent/prompt-catalog";

export const TOOL_RESULT_RECALL_TOOL_NAME = "tool_result_get";

const ASCII_UNITS = 4;
const OTHER_UNITS = 10;
const UNITS_PER_TOKEN = 12;

type Block = TextContent | ImageContent;

function isText(block: unknown): block is TextContent {
  return (
    typeof block === "object" &&
    block !== null &&
    (block as { type?: unknown }).type === "text" &&
    typeof (block as { text?: unknown }).text === "string"
  );
}

export function resultText(content: readonly unknown[]): string {
  return content
    .filter(isText)
    .map((block) => block.text)
    .join("\n");
}

export function textSegments(text: string, capTokens: number): string[] {
  const limit = capTokens * UNITS_PER_TOKEN;
  const segments: string[] = [];
  let start = 0;
  let units = 0;
  let index = 0;
  for (const character of text) {
    const cost =
      character.length === 1 && character.charCodeAt(0) < 128
        ? ASCII_UNITS
        : OTHER_UNITS * character.length;
    if (units + cost > limit && index > start) {
      segments.push(text.slice(start, index));
      start = index;
      units = 0;
    }
    units += cost;
    index += character.length;
  }
  segments.push(text.slice(start));
  return segments;
}

function images(content: readonly unknown[]): ImageContent[] {
  return content.filter(
    (block): block is ImageContent =>
      typeof block === "object" && block !== null && (block as { type?: unknown }).type === "image",
  );
}

export function cappedToolResult(
  message: ToolResultMessage,
  capTokens: number,
): ToolResultMessage | undefined {
  if (message.toolName === TOOL_RESULT_RECALL_TOOL_NAME || !Array.isArray(message.content))
    return undefined;
  const segments = textSegments(resultText(message.content), capTokens);
  const [first] = segments;
  if (segments.length <= 1 || first === undefined) return undefined;
  return {
    ...message,
    content: [
      { type: "text", text: first },
      ...images(message.content),
      {
        type: "text",
        text: renderPrompt(TOOL_RESULT_TRUNCATED_NOTE, {
          toolName: message.toolName,
          toolCallId: message.toolCallId,
          segments: String(segments.length),
        }),
      },
    ],
  };
}

export function capToolResults<T extends { readonly role: string }>(
  messages: readonly T[],
  capTokens: number,
): T[] | undefined {
  let changed = false;
  const result = messages.map((message) => {
    if (message.role !== "toolResult") return message;
    const capped = cappedToolResult(message as unknown as ToolResultMessage, capTokens);
    if (!capped) return message;
    changed = true;
    return capped as unknown as T;
  });
  return changed ? result : undefined;
}

export function toolResultSegment(
  found: ToolResultMessage,
  segment: number,
  capTokens: number,
): { readonly content: Block[]; readonly found: boolean } {
  const segments = textSegments(resultText(found.content), capTokens);
  if (segments.length <= 1 && segment === 1)
    return { content: structuredClone(found.content), found: true };
  const values = {
    toolCallId: found.toolCallId,
    segment: String(segment),
    segments: String(segments.length),
  };
  const text = segments[segment - 1];
  if (text === undefined)
    return {
      content: [{ type: "text", text: renderPrompt(TOOL_RESULT_SEGMENT_MISSING, values) }],
      found: false,
    };
  return {
    content: [
      { type: "text", text },
      ...(segment === 1 ? images(found.content) : []),
      { type: "text", text: renderPrompt(TOOL_RESULT_SEGMENT_NOTE, values) },
    ],
    found: true,
  };
}
