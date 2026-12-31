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
  CHAT_SPEAK_FIRST_REMINDER,
  CHAT_SPEAK_FIRST_REMINDER_MARKER,
  CONVERSATION_RECALL_LINE_DAY,
  CONVERSATION_RECALL_MORE,
  CONVERSATION_RECALL_TURN,
  CONVERSATION_RECALL_UNFINISHED,
  type PromptEntry,
  RECALL_ARRIVED,
  RECALLED_CONVERSATIONS_CLEARED,
  RECALLED_LINES_ALREADY_ATTACHED,
  renderPrompt,
} from "@himawari-agent/prompt-catalog";
import { clearedBefore } from "./cleared-in-history.js";
import { CONTEXT_MARKER_PREFIXES, contextBlockMarker } from "./runtime-environment-block.js";

type ContextBlock = RuntimeProjection["contextBlocks"][number];

const CONTEXT_OPEN = "<himawari-context>\n";
const CONTEXT_CLOSE = "\n</himawari-context>\n";
type TemplatePrompt = Pick<PromptEntry, "id" | "segments">;

export const RECALL_ARRIVED_MESSAGE_TYPE = "himawari.recall.arrived";

const RECALLED_KIND: ContextBlock["kind"] = "conversation-recall";

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function textOf(item: unknown): string | undefined {
  return record(item) && item["type"] === "text" && typeof item["text"] === "string"
    ? item["text"]
    : undefined;
}

function carriesMaterial(message: Record<string, unknown>): boolean {
  return (
    message["role"] === "user" ||
    (message["role"] === "custom" && message["customType"] === RECALL_ARRIVED_MESSAGE_TYPE)
  );
}

function userTexts(message: Record<string, unknown>): string[] {
  const content = message["content"];
  if (typeof content === "string") return [content];
  if (!Array.isArray(content)) return [];
  return content.flatMap((item) => textOf(item) ?? []);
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

export function sentSinceSummary(messages: readonly unknown[]): string[] {
  return messages
    .slice(generationStart(messages))
    .flatMap((message) =>
      record(message) && (message["role"] === "user" || message["role"] === "custom")
        ? userTexts(message)
        : [],
    );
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

function markerTexts(entry: TemplatePrompt): readonly [string, string] {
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
    if (!record(message) || !carriesMaterial(message)) continue;
    for (const text of userTexts(message)) {
      const segment = contextSegment(text);
      if (segment === undefined) continue;
      for (const sent of blocksIn(segment)) latest.set(identityOf(sent), sent);
    }
  }
  return latest;
}

const OWNER_ASKED = "\n<owner-message>\n";
const OUTSIDE_CAME = "\n<outside-events>\n";

type FirstMove = "spoke" | "used_tool" | undefined;

function firstMove(content: unknown): FirstMove {
  if (!Array.isArray(content)) return undefined;
  for (const block of content) {
    if (!record(block)) continue;
    if (block["type"] === "toolCall") return "used_tool";
    if ((textOf(block) ?? "").trim().length > 0) return "spoke";
  }
  return undefined;
}

function hasSilentStart(messages: readonly unknown[]): boolean {
  let ownerIsWaiting = false;
  for (const message of messages) {
    if (!record(message)) continue;
    if (message["role"] === "user") {
      const texts = userTexts(message);
      if (texts.some((text) => text.includes(OWNER_ASKED))) ownerIsWaiting = true;
      else if (texts.some((text) => text.includes(OUTSIDE_CAME))) ownerIsWaiting = false;
    }
    if (message["role"] !== "assistant" || !ownerIsWaiting) continue;
    const move = firstMove(message["content"]);
    if (move === "used_tool") return true;
    if (move === "spoke") ownerIsWaiting = false;
  }
  return false;
}

export function speakFirstReminder(messages: readonly unknown[]): string | undefined {
  return hasSilentStart(messages.slice(generationStart(messages)))
    ? `${CHAT_SPEAK_FIRST_REMINDER_MARKER.text}\n${CHAT_SPEAK_FIRST_REMINDER.text}`
    : undefined;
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
  return [...onlyFresh(sent, messages), ...emptied];
}

export function recallArrivedMessage(material: readonly string[]) {
  return {
    customType: RECALL_ARRIVED_MESSAGE_TYPE,
    content: `${CONTEXT_OPEN}${material.join("\n")}${CONTEXT_CLOSE}${RECALL_ARRIVED.text}`,
    display: false,
    details: {},
  };
}

export function recallToAttach(
  blocks: readonly ContextBlock[],
  messages: readonly unknown[],
  timeZone: string,
): string[] {
  return onlyFresh(
    blocks.map((block) => sentMaterial(block, timeZone)),
    messages,
  );
}

function onlyFresh(sent: readonly string[], messages: readonly unknown[]): string[] {
  const attached = attachedMaterial(messages);
  return sent
    .filter((text) => attached.get(identityOf(text)) !== text || saysOnlyThisTurn(text))
    .map((text) =>
      kindOf(identityOf(text)) === RECALLED_KIND ? onlyNewRecalledLines(text, messages) : text,
    );
}

function slotsIn(
  line: string,
  prompt: TemplatePrompt,
): Readonly<Record<string, string>> | undefined {
  const values: Record<string, string> = {};
  let from = 0;
  let open: string | undefined;
  for (const segment of prompt.segments) {
    if (segment.kind === "slot") {
      open = segment.name;
      continue;
    }
    const at = open === undefined ? from : line.indexOf(segment.text, from + 1);
    if (at < 0 || !line.startsWith(segment.text, at)) return undefined;
    if (open !== undefined) values[open] = line.slice(from, at);
    open = undefined;
    from = at + segment.text.length;
  }
  return from === line.length ? values : undefined;
}

interface RecalledTurn {
  readonly head: string;
  readonly conversationId: string;
  readonly sequence: string;
  readonly lines: readonly string[];
}

function recalledTurns(block: string): {
  readonly before: readonly string[];
  readonly turns: readonly RecalledTurn[];
} {
  const before: string[] = [];
  const turns: (RecalledTurn & { readonly lines: string[] })[] = [];
  for (const line of block.split("\n")) {
    const { conversationId, sequence } = slotsIn(line, CONVERSATION_RECALL_TURN) ?? {};
    if (conversationId !== undefined && sequence !== undefined)
      turns.push({ head: line, conversationId, sequence, lines: [] });
    else (turns.at(-1)?.lines ?? before).push(line);
  }
  return { before, turns };
}

function turnKey(conversationId: string, sequence: string): string {
  return `${conversationId}\u0000${sequence}`;
}

function pointedSequence(line: string): string | undefined {
  return slotsIn(line, RECALLED_LINES_ALREADY_ATTACHED)?.["sequence"];
}

function withoutOwnDay(line: string): string {
  const [before, after] = markerTexts(CONVERSATION_RECALL_LINE_DAY);
  if (!line.startsWith(before)) return line;
  const end = line.indexOf(after, before.length);
  return end < 0 ? line : line.slice(end + after.length);
}

function openingOnly(line: string): string | undefined {
  const [before, after] = markerTexts(CONVERSATION_RECALL_MORE);
  const end = line.endsWith(after) ? line.lastIndexOf(before) : -1;
  return end < 0 ? undefined : line.slice(0, end);
}

function alreadySays(attached: string | undefined, wanted: string | undefined): boolean {
  if (attached === undefined || wanted === undefined) return false;
  if (attached === wanted) return true;
  const opening = openingOnly(wanted);
  return (
    opening !== undefined && openingOnly(attached) === undefined && attached.startsWith(opening)
  );
}

function saysOnlyThisTurn(sent: string): boolean {
  return (
    kindOf(identityOf(sent)) === RECALLED_KIND && sent.includes(CONVERSATION_RECALL_UNFINISHED.text)
  );
}

function recallBlocks(message: unknown): string[] {
  if (!record(message) || !carriesMaterial(message)) return [];
  return userTexts(message).flatMap((text) =>
    blocksIn(contextSegment(text) ?? "").filter(
      (sent) => kindOf(identityOf(sent)) === RECALLED_KIND,
    ),
  );
}

function longestAttachedRun(
  lines: readonly string[],
  from: number,
  attached: readonly RecalledTurn[],
): { readonly length: number; readonly sequence: string } | undefined {
  let best: { readonly length: number; readonly sequence: string } | undefined;
  for (const { lines: source, sequence } of attached) {
    for (let start = 0; start < source.length; start++) {
      let length = 0;
      while (
        from + length < lines.length &&
        start + length < source.length &&
        alreadySays(source[start + length], lines[from + length])
      )
        length++;
      if (length > (best?.length ?? 0)) best = { length, sequence };
    }
  }
  return best;
}

function onlyNewRecalledLines(sent: string, messages: readonly unknown[]): string {
  const attached = new Map<string, RecalledTurn[]>();
  for (const message of messages.slice(generationStart(messages))) {
    if (clearedBefore(message)) continue;
    for (const block of recallBlocks(message))
      for (const turn of recalledTurns(block).turns) {
        const known = attached.get(turn.conversationId) ?? [];
        known.push({ ...turn, lines: turn.lines.map(withoutOwnDay) });
        attached.set(turn.conversationId, known);
      }
  }
  const { before, turns } = recalledTurns(sent);
  const kept = turns.flatMap((turn) => {
    const known = attached.get(turn.conversationId) ?? [];
    const compared = turn.lines.map(withoutOwnDay);
    const lines: string[] = [];
    for (let at = 0; at < turn.lines.length; ) {
      const run = longestAttachedRun(compared, at, known);
      const note = run
        ? renderPrompt(RECALLED_LINES_ALREADY_ATTACHED, { sequence: run.sequence })
        : "";
      const repeated = run ? turn.lines.slice(at, at + run.length).join("\n") : "";
      if (run && note.length < repeated.length) {
        lines.push(note);
        at += run.length;
      } else {
        lines.push(turn.lines[at] ?? "");
        at++;
      }
    }
    return [turn.head, ...lines];
  });
  return [...before, ...kept].join("\n");
}

export interface RecalledConversations {
  readonly sent: string;
  readonly note: string;
  readonly turns: readonly string[];
  readonly pointsAt: readonly string[];
}

function recalledIn(text: string): RecalledConversations | undefined {
  const segment = contextSegment(text);
  if (segment === undefined) return undefined;
  for (const sent of blocksIn(segment)) {
    const identity = identityOf(sent);
    if (kindOf(identity) !== RECALLED_KIND) continue;
    const { turns } = recalledTurns(sent);
    if (turns.length === 0) return undefined;
    const heads = turns.map(({ head }) => head.slice(1, -1)).join("；");
    return {
      sent,
      note: `${identity}\n${renderPrompt(RECALLED_CONVERSATIONS_CLEARED, { turns: heads })}`,
      turns: turns.map(({ conversationId, sequence }) => turnKey(conversationId, sequence)),
      pointsAt: turns.flatMap(({ conversationId, lines }) =>
        lines.flatMap((line) => {
          const sequence = pointedSequence(line);
          return sequence === undefined ? [] : [turnKey(conversationId, sequence)];
        }),
      ),
    };
  }
  return undefined;
}

export function recalledConversations(message: unknown): RecalledConversations | undefined {
  if (!record(message) || !carriesMaterial(message)) return undefined;
  for (const text of userTexts(message)) {
    const recalled = recalledIn(text);
    if (recalled) return recalled;
  }
  return undefined;
}

function withRecallNote(text: string): string {
  const recalled = recalledIn(text);
  if (!recalled) return text;
  const at = text.indexOf(recalled.sent);
  return `${text.slice(0, at)}${recalled.note}${text.slice(at + recalled.sent.length)}`;
}

export function clearRecalledConversations<T>(message: T): T {
  if (!record(message)) return message;
  const content = message["content"];
  if (typeof content === "string") return { ...message, content: withRecallNote(content) };
  if (!Array.isArray(content)) return message;
  return {
    ...message,
    content: content.map((item) => {
      const text = textOf(item);
      return text === undefined ? item : { ...item, text: withRecallNote(text) };
    }),
  };
}
