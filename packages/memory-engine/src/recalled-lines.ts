import { CONVERSATION_RECALL_MORE, renderPrompt } from "@himawari-agent/prompt-catalog";

export const CONVERSATION_RECALL_TOKENS = 9_000;
export const ANSWER_OPENING_TOKENS = 80;

const CONVERSATION_RECALL_WINDOW_SHARE = 0.02;
const ASCII_CHARACTERS_PER_TOKEN = 4.4;

interface RecalledLine {
  readonly role: "owner" | "agent";
  readonly sequence: number;
  readonly text: string;
}

export function conversationRecallTokens(contextWindow: number | undefined): number {
  return contextWindow === undefined || !(contextWindow > 0)
    ? CONVERSATION_RECALL_TOKENS
    : Math.min(
        CONVERSATION_RECALL_TOKENS,
        Math.floor(contextWindow * CONVERSATION_RECALL_WINDOW_SHARE),
      );
}

function characterTokens(character: string): number {
  return character.charCodeAt(0) < 128 ? 1 / ASCII_CHARACTERS_PER_TOKEN : 1;
}

export function recalledTokens(text: string): number {
  let tokens = 0;
  for (const character of text) tokens += characterTokens(character);
  return tokens;
}

export function withinTokens(text: string, maximum: number): string {
  let tokens = 0;
  let kept = 0;
  for (const character of text) {
    tokens += characterTokens(character);
    if (tokens > maximum) return text.slice(0, kept);
    kept += character.length;
  }
  return text;
}

export function openingOf<Line extends RecalledLine>(line: Line, maximum: number): Line {
  if (line.role === "owner") return line;
  const opening = withinTokens(line.text, maximum);
  if (opening === line.text) return line;
  const shortened = `${opening.trimEnd()}${renderPrompt(CONVERSATION_RECALL_MORE, {
    sequence: String(line.sequence),
  })}`;
  return shortened.length < line.text.length ? { ...line, text: shortened } : line;
}
