import {
  localizeUtcInstants,
  memoryDateNote,
  type RuntimeProjection,
  TURN_SEARCH_RESULT_KINDS,
} from "@himawari-agent/application/runtime-port";
import {
  CHAT_CONTEXT_MATERIAL_MARKER,
  CHAT_MATERIAL_NOW_EMPTY,
  CHAT_OWNER_RULES_MARKER,
  type PromptEntry,
} from "@himawari-agent/prompt-catalog";
import { CONTEXT_MARKER_PREFIXES, contextBlockMarker } from "./runtime-environment-block.js";

type ContextBlock = RuntimeProjection["contextBlocks"][number];

const CONTEXT_OPEN = "<himawari-context>\n";
const CONTEXT_CLOSE = "\n</himawari-context>\n";

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function userTexts(message: Record<string, unknown>): string[] {
  const content = message["content"];
  if (typeof content === "string") return [content];
  if (!Array.isArray(content)) return [];
  return content.flatMap((item) =>
    record(item) && item["type"] === "text" && typeof item["text"] === "string"
      ? [item["text"]]
      : [],
  );
}

function generationStart(messages: readonly unknown[]): number {
  let start = 0;
  messages.forEach((message, index) => {
    if (
      record(message) &&
      (message["role"] === "compactionSummary" || message["role"] === "branchSummary")
    )
      start = index + 1;
  });
  return start;
}

function contextSegment(text: string): string | undefined {
  if (!text.startsWith(CONTEXT_OPEN)) return undefined;
  const end = text.indexOf(CONTEXT_CLOSE, CONTEXT_OPEN.length - 1);
  return end < 0 ? undefined : text.slice(CONTEXT_OPEN.length - 1, end);
}

function blocksIn(segment: string): string[] {
  const starts: number[] = [];
  for (const prefix of CONTEXT_MARKER_PREFIXES) {
    for (
      let index = segment.indexOf(prefix);
      index >= 0;
      index = segment.indexOf(prefix, index + 1)
    )
      starts.push(index);
  }
  starts.sort((left, right) => left - right);
  return starts.map((start, position) =>
    segment.slice(start + 1, starts[position + 1] ?? segment.length),
  );
}

function identityOf(sent: string): string {
  const end = sent.indexOf("\n");
  return end < 0 ? sent : sent.slice(0, end);
}

function markerTexts(entry: Pick<PromptEntry, "id" | "segments">): readonly [string, string] {
  const texts = entry.segments.flatMap((segment) =>
    segment.kind === "text" ? [segment.text] : [],
  );
  const [before, after] = texts;
  if (before === undefined || after === undefined)
    throw new Error(`PROMPT_MARKER_SHAPE_INVALID ${entry.id}`);
  return [before, after];
}

const METADATA_MARKERS = [CHAT_CONTEXT_MATERIAL_MARKER, CHAT_OWNER_RULES_MARKER].map(markerTexts);

function kindOf(identity: string): string | undefined {
  for (const [before, after] of METADATA_MARKERS) {
    if (!identity.startsWith(before) || !identity.endsWith(after)) continue;
    try {
      const metadata = JSON.parse(identity.slice(before.length, identity.length - after.length));
      return record(metadata) && typeof metadata["kind"] === "string"
        ? metadata["kind"]
        : undefined;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

export function sentMaterial(block: ContextBlock, timeZone: string): string {
  const dated = block.dates ? memoryDateNote(block.dates, timeZone) : "";
  return `${contextBlockMarker(block)}\n${localizeUtcInstants(block.content, timeZone)}${dated}`;
}

export function attachedMaterial(messages: readonly unknown[]): ReadonlyMap<string, string> {
  const latest = new Map<string, string>();
  for (const message of messages.slice(generationStart(messages))) {
    if (!record(message) || message["role"] !== "user") continue;
    for (const text of userTexts(message)) {
      const segment = contextSegment(text);
      if (segment === undefined) continue;
      for (const sent of blocksIn(segment)) latest.set(identityOf(sent), sent);
    }
  }
  return latest;
}

export function materialToAttach(
  blocks: readonly ContextBlock[],
  messages: readonly unknown[],
  timeZone: string,
): string[] {
  const attached = attachedMaterial(messages);
  const sent = blocks.map((block) => sentMaterial(block, timeZone));
  const present = new Set(sent.map(identityOf));
  const emptied = [...attached].flatMap(([identity, last]) => {
    const kind = kindOf(identity);
    if (kind === undefined || present.has(identity) || TURN_SEARCH_RESULT_KINDS.has(kind))
      return [];
    const notice = `${identity}\n${CHAT_MATERIAL_NOW_EMPTY.text}`;
    return last === notice ? [] : [notice];
  });
  return [...sent.filter((text) => attached.get(identityOf(text)) !== text), ...emptied];
}
