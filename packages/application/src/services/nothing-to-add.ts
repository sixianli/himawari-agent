import { RUN_GO_ON_NOTHING_TO_ADD } from "@himawari-agent/prompt-catalog";

function lettersOf(words: string): string {
  return words.replace(/[\s\p{P}]/gu, "");
}

export function saysNothingToAdd(words: string): boolean {
  return lettersOf(words) === RUN_GO_ON_NOTHING_TO_ADD;
}

export function maySayNothingToAdd(soFar: string): boolean {
  const letters = lettersOf(soFar);
  return letters !== "" && RUN_GO_ON_NOTHING_TO_ADD.startsWith(letters);
}

export function wordsWorthShowing<Words extends { readonly text: string }>(
  words: readonly Words[],
): readonly Words[] {
  const worth = words.filter(({ text }) => !saysNothingToAdd(text));
  return worth.some(({ text }) => text.trim() !== "") ? worth : words;
}
