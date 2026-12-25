import type { OwnerTimeZoneReader } from "@himawari-agent/application";
import {
  type DataClassification,
  highestClassification,
  type ShownMessageFile,
  shownMessageText,
  tappedOption,
} from "@himawari-agent/application";
import {
  CONVERSATION_RECALL_HEADER,
  CONVERSATION_RECALL_LINE_DAY,
  CONVERSATION_RECALL_TURN,
  CONVERSATION_TAPPED_OPTION_SPEAKER,
  renderPrompt,
} from "@himawari-agent/prompt-catalog";
import type { ConversationLine, ConversationTurnHit } from "./conversation-turns.js";
import { localDay } from "./episodes.js";

export interface RecalledConversationTurn {
  readonly conversationId: string;
  readonly sequence: number;
  readonly shownFrom?: number;
  readonly day: string;
  readonly startedAt: string;
  readonly preview: string;
  readonly files: readonly ShownMessageFile[];
}

export interface ConversationRecallText {
  readonly text: string;
  readonly dataClassification: DataClassification;
  readonly turns: readonly RecalledConversationTurn[];
}

const PREVIEW_CHARACTERS = 80;

function characters(text: string): number {
  return [...text].length;
}

function clipped(text: string, maximum: number): string {
  const all = [...text];
  return all.length <= maximum ? text : `${all.slice(0, Math.max(0, maximum - 1)).join("")}…`;
}

export function conversationSpeaker(line: Pick<ConversationLine, "role" | "messageId">): string {
  if (line.role !== "owner") return "你";
  return tappedOption(line.messageId) ? CONVERSATION_TAPPED_OPTION_SPEAKER.text : "用户";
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
      const said = `${conversationSpeaker(line)}：${line.text}`;
      return own === day
        ? said
        : `${renderPrompt(CONVERSATION_RECALL_LINE_DAY, { day: own })}${said}`;
    })
    .join("\n");
  const whole = `${head}\n${body}`;
  if (characters(whole) <= room) return whole;
  const left = room - characters(head) - 1;
  return left > 0 ? `${head}\n${clipped(body, left)}` : undefined;
}

export function conversationRecallText(
  hits: readonly ConversationTurnHit[],
  options: { readonly maximumCharacters: number; readonly timeZone: OwnerTimeZoneReader },
): ConversationRecallText | undefined {
  const header = CONVERSATION_RECALL_HEADER.text;
  let room = options.maximumCharacters - characters(header);
  const chosen: {
    hit: ConversationTurnHit;
    day: string;
    lines: readonly ConversationLine[];
    limit: number;
  }[] = [];
  for (const hit of hits) {
    const whole = turnText(
      hit.turn.threadId,
      hit.lines,
      Number.POSITIVE_INFINITY,
      options.timeZone,
    );
    if (whole === undefined) continue;
    const fits = characters(whole) + 2 <= room;
    if (!fits && chosen.length > 0) continue;
    const text = fits ? whole : turnText(hit.turn.threadId, hit.lines, room - 2, options.timeZone);
    if (text === undefined) continue;
    chosen.push({
      hit,
      day: localDay(hit.turn.startedAt, options.timeZone),
      lines: hit.lines,
      limit: fits ? Number.POSITIVE_INFINITY : room - 2,
    });
    room -= characters(text) + 2;
    if (!fits) room = 0;
  }
  if (chosen.length === 0) return undefined;
  const rendered = (lines: readonly ConversationLine[], threadId: string) =>
    characters(turnText(threadId, lines, Number.POSITIVE_INFINITY, options.timeZone) ?? "");
  for (const entry of chosen) {
    const before = entry.hit.before ?? [];
    const after = entry.hit.after ?? [];
    if ((before.length === 0 && after.length === 0) || entry.limit !== Number.POSITIVE_INFINITY)
      continue;
    const widened = [...before, ...entry.lines, ...after];
    const grows =
      rendered(widened, entry.hit.turn.threadId) - rendered(entry.lines, entry.hit.turn.threadId);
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
  const blocks = chosen.flatMap(({ hit, lines, limit }) => {
    const fresh = lines.filter((line) => {
      const key = `${hit.turn.threadId}\u0000${line.sequence}`;
      if (shownLines.has(key)) return false;
      shownLines.add(key);
      return true;
    });
    const text = turnText(hit.turn.threadId, fresh, limit, options.timeZone);
    const head = fresh[0]?.sequence;
    if (text !== undefined && head !== undefined)
      for (const line of fresh) shownUnder.set(`${hit.turn.threadId}\u0000${line.sequence}`, head);
    return text === undefined ? [] : [text];
  });
  return Object.freeze({
    text: [header, ...blocks].join("\n\n"),
    dataClassification: highestClassification(
      "private",
      chosen.flatMap(({ lines }) => lines.map((line) => line.dataClassification)),
    ),
    turns: Object.freeze(
      chosen.map(({ hit, day }) => {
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
          files: Object.freeze(shown.files.map((file) => Object.freeze({ ...file }))),
        });
      }),
    ),
  });
}
