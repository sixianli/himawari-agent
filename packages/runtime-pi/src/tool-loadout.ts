import type { Message, SystemMessage } from "@earendil-works/pi-ai";
import { getCurrentTools } from "@earendil-works/pi-ai";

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

function names(message: SystemMessage): string {
  return JSON.stringify((message.toolsAdded ?? []).map(({ name }) => name));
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

export function requestTranscript<T extends Entry>(
  messages: readonly T[],
  head: SystemMessage,
): (T | SystemMessage)[] | undefined {
  const [first, ...rest] = messages;
  if (!first || !isSystem(first) || names(first) !== names(head)) return undefined;
  const runnable = new Set(
    getCurrentTools(messages as unknown as Message[]).map(({ name }) => name),
  );
  const declared = headNames(head);
  if ([...declared].some((name) => !runnable.has(name))) return undefined;
  const sent = [head, ...toolChangesOnly(rest, declared)];
  if (declared.size !== runnable.size || [...runnable].some((name) => !declared.has(name)))
    return undefined;
  return sent;
}

export function withoutRequestHead<T extends Entry>(messages: readonly T[]): (T | SystemMessage)[] {
  const [first, ...rest] = messages;
  return first && isSystem(first)
    ? toolChangesOnly(rest, headNames(first))
    : toolChangesOnly(messages, new Set());
}

export function toolsDeclaredSinceCompaction(history: readonly Entry[]): string[] {
  const start = history.findLastIndex(({ role }) => role === "compactionSummary") + 1;
  return getCurrentTools(history.slice(start).filter(isToolChange) as Message[]).map(
    ({ name }) => name,
  );
}
