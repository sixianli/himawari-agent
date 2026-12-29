import type { VoiceBrainAnswer } from "../ports/voice-call.js";

const SENTENCE_END = /[。！？!?\n]/u;

export function plainSpokenText(text: string): string {
  return text
    .replace(/```[\s\S]*?(?:```|$)/gu, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/gu, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/gu, "$1")
    .replace(/https?:\/\/[^\s)）」】]+/gu, " ")
    .replace(/^\s{0,3}(?:#{1,6}|>|[-*+]|\d+[.)])\s+/gmu, "")
    .replace(/^\s*\|?[\s:|-]+\|?\s*$/gmu, "")
    .replace(/[*_`~|]/gu, " ")
    .replace(/</gu, "〈")
    .replace(/>/gu, "〉")
    .replace(/[ \t]+/gu, " ")
    .replace(/\s*\n\s*/gu, "\n")
    .trim();
}

export function clipSpokenText(text: string, limit: number, rest: string): string {
  const letters = [...text];
  if (letters.length <= limit) return text;
  const room = limit - [...rest].length;
  let end = room;
  while (end > 0 && !SENTENCE_END.test(letters[end - 1] as string)) end -= 1;
  return `${letters
    .slice(0, end > 0 ? end : room)
    .join("")
    .trim()}${rest}`;
}

export interface VoiceSpokenWords {
  readonly restIsWritten: string;
  readonly failed: string;
}

export const SPOKEN_LETTERS = 600;

export function spokenAnswer(answer: VoiceBrainAnswer, words: VoiceSpokenWords): string {
  if (answer.outcome === "stopped") return "";
  const plain = answer.outcome === "failed" ? words.failed : plainSpokenText(answer.text);
  return clipSpokenText(plain, SPOKEN_LETTERS, words.restIsWritten);
}
