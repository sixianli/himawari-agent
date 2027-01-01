import type { AssistantMessage } from "@earendil-works/pi-ai";
import {
  type RuntimeMessageProgress,
  UNLISTED_TOOLS,
} from "@himawari-agent/application/runtime-port";
import {
  TOOL_ACTIVITY_ICON_PARAMETER_NAME,
  TOOL_ACTIVITY_PARAMETER_NAME,
} from "@himawari-agent/prompt-catalog";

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
