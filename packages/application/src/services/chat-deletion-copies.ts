import { shownMessageText } from "./attachment-tags.js";

const OPENING_CHARACTERS = 24;
const SHORTEST_MEMORY = 6;
const TAG = /<[^<>]*>/gu;
const ESCAPED_WHEN_STORED = /[\p{Cc}"\\]/u;

export interface DeletedWords {
  readonly threadIds: readonly string[];
  readonly messages: readonly string[];
  readonly memories: readonly string[];
}

function firstPiece(text: string): readonly string[] {
  const piece = text
    .split(ESCAPED_WHEN_STORED)
    .map((part) => part.trim())
    .find((part) => part.length > 0);
  return piece === undefined ? [] : [piece];
}

function openings(message: string): readonly string[] {
  const shown = shownMessageText(message);
  const words = [...firstPiece(message.replace(TAG, "\n")), ...firstPiece(shown.text)];
  return (words.length > 0 ? words : shown.files.flatMap(({ name }) => firstPiece(name))).map(
    (piece) => [...piece].slice(0, OPENING_CHARACTERS).join(""),
  );
}

export function copyFinder(deleted: DeletedWords): (text: string) => boolean {
  const said = [...new Set(deleted.messages.flatMap(openings))];
  const remembered = deleted.memories
    .flatMap(firstPiece)
    .filter((piece) => [...piece].length >= SHORTEST_MEMORY);
  return (text) =>
    remembered.some((memory) => text.includes(memory)) ||
    (deleted.threadIds.some((threadId) => text.includes(threadId)) &&
      said.some((words) => text.includes(words)));
}
