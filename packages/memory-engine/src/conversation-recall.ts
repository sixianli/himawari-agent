import type { OwnerTimeZoneReader } from "@himawari-agent/application";
import {
  type DataClassification,
  highestClassification,
  type ShownMessageFile,
  shownMessageText,
} from "@himawari-agent/application";
import {
  CONVERSATION_RECALL_HEADER,
  CONVERSATION_RECALL_LINE_DAY,
  CONVERSATION_RECALL_TURN,
  CONVERSATION_RECALL_UNFINISHED,
  renderPrompt,
} from "@himawari-agent/prompt-catalog";
import { conversationSpeaker } from "./conversation-speaker.js";
import type { ConversationLine, ConversationTurnHit } from "./conversation-turns.js";
import { localDay } from "./episodes.js";
import {
  ANSWER_OPENING_TOKENS,
  openingOf,
  recalledTokens,
  withinTokens,
} from "./recalled-lines.js";

export interface RecalledConversationTurn {
  readonly conversationId: string;
  readonly sequence: number;
  readonly shownFrom?: number;
  readonly day: string;
  readonly startedAt: string;
  readonly preview: string;
  readonly text: string;
  readonly files: readonly ShownMessageFile[];
}

export interface ConversationRecallText {
  readonly text: string;
  readonly dataClassification: DataClassification;
  readonly turns: readonly RecalledConversationTurn[];
}

const PREVIEW_CHARACTERS = 80;
const PASSAGE_GAP_TOKENS = 1;

function lineKey({ turn }: ConversationTurnHit, line: ConversationLine): string {
  return `${turn.threadId}\u0000${line.sequence}`;
}

function clipped(text: string, maximum: number): string {
  const all = [...text];
  return all.length <= maximum ? text : `${all.slice(0, Math.max(0, maximum - 1)).join("")}…`;
}

function clippedToTokens(text: string, maximum: number): string {
  const kept = withinTokens(text, maximum);
  return kept === text ? text : `${withinTokens(text, Math.max(0, maximum - 1))}…`;
}

function speaker(line: ConversationLine): string {
  return conversationSpeaker(line);
}

function turnText(
  threadId: string,
  lines: readonly ConversationLine[],
  room: number,
  timeZone: OwnerTimeZoneReader,
): string | undefined {
  const first = lines[0];
  if (!first) return undefined;
  const day = localDay(first.committedAt, timeZone);
  const head = renderPrompt(CONVERSATION_RECALL_TURN, {
    day,
    conversationId: threadId,
    sequence: String(first.sequence),
  });
  const body = lines
    .map((line) => {
      const own = localDay(line.committedAt, timeZone);
      const said = `${speaker(line)}：${line.text}`;
      return own === day
        ? said
        : `${renderPrompt(CONVERSATION_RECALL_LINE_DAY, { day: own })}${said}`;
    })
    .join("\n");
  const whole = `${head}\n${body}`;
  if (recalledTokens(whole) <= room) return whole;
  const left = room - recalledTokens(head) - PASSAGE_GAP_TOKENS;
  return left > 0 ? `${head}\n${clippedToTokens(body, left)}` : undefined;
}

export function conversationRecallText(
  hits: readonly ConversationTurnHit[],
  options: {
    readonly maximumTokens: number;
    readonly answerOpeningTokens?: number;
    readonly timeZone: OwnerTimeZoneReader;
    readonly unfinished?: boolean;
  },
): ConversationRecallText | undefined {
  const unfinished = options.unfinished === true ? [CONVERSATION_RECALL_UNFINISHED.text] : [];
  const header = [CONVERSATION_RECALL_HEADER.text, ...unfinished].join("\n\n");
  const openingTokens = options.answerOpeningTokens ?? ANSWER_OPENING_TOKENS;
  const opened = (lines: readonly ConversationLine[]) =>
    lines.map((line) => openingOf(line, openingTokens));
  const written = (
    { turn }: ConversationTurnHit,
    lines: readonly ConversationLine[],
    room = Number.POSITIVE_INFINITY,
  ) => turnText(turn.threadId, lines, room, options.timeZone);
  const size = (hit: ConversationTurnHit, lines: readonly ConversationLine[]) =>
    recalledTokens(written(hit, lines) ?? "") + PASSAGE_GAP_TOKENS;
  let room = options.maximumTokens - recalledTokens(header);
  const chosen: {
    hit: ConversationTurnHit;
    day: string;
    lines: readonly ConversationLine[];
    limit: number;
  }[] = [];
  const inFull = new Map<string, ConversationLine>();
  for (const hit of hits) {
    if (hit.lines.length === 0) continue;
    const closest = chosen.length === 0;
    const whole = closest && size(hit, hit.lines) <= room;
    const lines = whole ? hit.lines : opened(hit.lines);
    const fits = size(hit, lines) <= room;
    if (!fits && !closest) continue;
    const limit = fits ? Number.POSITIVE_INFINITY : room - PASSAGE_GAP_TOKENS;
    if (written(hit, lines, limit) === undefined) continue;
    if (whole) for (const line of lines) inFull.set(lineKey(hit, line), line);
    chosen.push({ hit, day: localDay(hit.turn.startedAt, options.timeZone), lines, limit });
    room = fits ? room - size(hit, lines) : 0;
  }
  if (chosen.length === 0)
    return unfinished.length === 0
      ? undefined
      : Object.freeze({
          text: CONVERSATION_RECALL_UNFINISHED.text,
          dataClassification: "private" as const,
          turns: Object.freeze([]),
        });
  for (const entry of chosen) {
    const before = opened(entry.hit.before ?? []);
    const after = opened(entry.hit.after ?? []);
    if ((before.length === 0 && after.length === 0) || entry.limit !== Number.POSITIVE_INFINITY)
      continue;
    const widened = [...before, ...entry.lines, ...after];
    const grows = size(entry.hit, widened) - size(entry.hit, entry.lines);
    if (grows > room) continue;
    entry.lines = widened;
    room -= grows;
  }
  chosen.sort(
    (left, right) =>
      left.hit.turn.startedAt.localeCompare(right.hit.turn.startedAt) ||
      left.hit.turn.id.localeCompare(right.hit.turn.id),
  );
  const shownLines = new Set<string>();
  const shownUnder = new Map<string, number>();
  const passages = chosen.map(({ hit, lines, limit }) => {
    const fresh = lines
      .filter((line) => {
        const key = lineKey(hit, line);
        if (shownLines.has(key)) return false;
        shownLines.add(key);
        return true;
      })
      .map((line) => inFull.get(lineKey(hit, line)) ?? line);
    const text = turnText(hit.turn.threadId, fresh, limit, options.timeZone);
    const head = fresh[0]?.sequence;
    if (text !== undefined && head !== undefined)
      for (const line of fresh) shownUnder.set(lineKey(hit, line), head);
    return text;
  });
  return Object.freeze({
    text: [header, ...passages.filter((text) => text !== undefined)].join("\n\n"),
    dataClassification: highestClassification(
      "private",
      chosen.flatMap(({ lines }) => lines.map((line) => line.dataClassification)),
    ),
    turns: Object.freeze(
      chosen.map(({ hit, day }, index) => {
        const shown = shownMessageText(
          (hit.lines.find((line) => line.role === "owner") ?? hit.lines[0])?.text ?? "",
        );
        const from = shownUnder.get(`${hit.turn.threadId}\u0000${hit.turn.firstSequence}`);
        return Object.freeze({
          conversationId: hit.turn.threadId,
          sequence: hit.turn.firstSequence,
          ...(from !== undefined && from !== hit.turn.firstSequence ? { shownFrom: from } : {}),
          day,
          startedAt: hit.turn.startedAt,
          preview: clipped(shown.text, PREVIEW_CHARACTERS),
          text: passages[index] ?? "",
          files: Object.freeze(shown.files.map((file) => Object.freeze({ ...file }))),
        });
      }),
    ),
  });
}
