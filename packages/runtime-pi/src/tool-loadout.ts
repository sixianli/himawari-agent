import type { Message, SystemMessage } from "@earendil-works/pi-ai";
import { getCurrentTools } from "@earendil-works/pi-ai";
import { summaryPoint } from "./history-kept-since.js";

type Entry = { readonly role: string };

function isSystem(message: Entry): message is SystemMessage {
  return message.role === "system";
}

export function isToolChange(message: Entry): boolean {
  if (!isSystem(message)) return false;
  const text = typeof message.content === "string" ? message.content : "";
  return (
    text === "" &&
    message.sections === undefined &&
    (message.toolsAdded !== undefined || message.toolsRemoved !== undefined)
  );
}

function toolChangesOnly<T extends Entry>(
  messages: readonly T[],
  declared: Set<string>,
): (T | SystemMessage)[] {
  return messages.flatMap((message): (T | SystemMessage)[] => {
    if (!isSystem(message)) return [message];
    const redefined = new Set(
      (message.toolsAdded ?? [])
        .map(({ name }) => name)
        .filter((name) => (message.toolsRemoved ?? []).some((tool) => tool.name === name)),
    );
    const toolsRemoved = (message.toolsRemoved ?? []).filter(
      ({ name }) => !redefined.has(name) && declared.has(name),
    );
    const toolsAdded = (message.toolsAdded ?? []).filter(
      ({ name }) => !redefined.has(name) && !declared.has(name),
    );
    for (const { name } of toolsRemoved) declared.delete(name);
    for (const { name } of toolsAdded) declared.add(name);
    if (toolsAdded.length === 0 && toolsRemoved.length === 0) return [];
    return [
      {
        role: "system",
        content: "",
        ...(toolsAdded.length === 0 ? {} : { toolsAdded }),
        ...(toolsRemoved.length === 0 ? {} : { toolsRemoved }),
        timestamp: message.timestamp,
      },
    ];
  });
}

function headNames(message: SystemMessage): Set<string> {
  return new Set((message.toolsAdded ?? []).map(({ name }) => name));
}

function reopenedAfterCompaction<T extends Entry>(
  first: SystemMessage,
  rest: readonly T[],
  head: SystemMessage,
): (T | SystemMessage)[] | undefined {
  const frozen = headNames(head);
  const loaded = (first.toolsAdded ?? []).filter(({ name }) => !frozen.has(name));
  if (loaded.length === 0) return [...rest];
  const change: SystemMessage = {
    role: "system",
    content: "",
    toolsAdded: loaded,
    timestamp: first.timestamp,
  };
  const [summary, ...kept] = rest;
  return summary !== undefined && summaryPoint(summary) !== undefined
    ? [summary, change, ...kept]
    : undefined;
}

export function requestTranscript<T extends Entry>(
  messages: readonly T[],
  head: SystemMessage,
): (T | SystemMessage)[] | undefined {
  const [first, ...rest] = messages;
  if (!first || !isSystem(first)) return undefined;
  const opened = headNames(first);
  const declared = headNames(head);
  if ([...declared].some((name) => !opened.has(name))) return undefined;
  const runnable = new Set(
    getCurrentTools(messages as unknown as Message[]).map(({ name }) => name),
  );
  if ([...declared].some((name) => !runnable.has(name))) return undefined;
  const reopened = reopenedAfterCompaction(first, rest, head);
  if (reopened === undefined) return undefined;
  const sent = [head, ...toolChangesOnly(reopened, declared)];
  if (declared.size !== runnable.size || [...runnable].some((name) => !declared.has(name)))
    return undefined;
  return sent;
}

export function withoutRequestHead<T extends Entry>(
  messages: readonly T[],
  head?: SystemMessage,
): (T | SystemMessage)[] {
  const [first, ...rest] = messages;
  if (!first || !isSystem(first)) return toolChangesOnly(messages, new Set());
  const reopened = head && reopenedAfterCompaction(first, rest, head);
  return reopened
    ? toolChangesOnly(reopened, headNames(head))
    : toolChangesOnly(rest, headNames(first));
}

function keptThroughCompaction(messages: readonly Entry[], index: number): boolean {
  const message = messages[index];
  return (
    message !== undefined &&
    isToolChange(message) &&
    index > 0 &&
    summaryPoint(messages[index - 1]) !== undefined
  );
}

export function withoutToolsKeptThroughCompaction<T extends Entry>(messages: readonly T[]): T[] {
  return messages.filter((_message, index) => !keptThroughCompaction(messages, index));
}

export function toolLoadsIn(messages: readonly Entry[]): number {
  return withoutToolsKeptThroughCompaction(messages.slice(1)).filter(isToolChange).length;
}

export function toolsDeclaredSinceCompaction(history: readonly Entry[]): string[] {
  const start = history.findLastIndex((message) => summaryPoint(message) !== undefined) + 1;
  return getCurrentTools(history.slice(start).filter(isToolChange) as Message[]).map(
    ({ name }) => name,
  );
}
