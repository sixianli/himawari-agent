export interface VoiceHeardPiece {
  readonly fromMs: number;
  readonly toMs: number;
  readonly text: string;
  readonly final: boolean;
}

export function middleOf(piece: VoiceHeardPiece): number {
  return (piece.fromMs + piece.toMs) / 2;
}

function joined(pieces: readonly VoiceHeardPiece[]): string {
  return pieces
    .map((piece) => piece.text)
    .join("")
    .trim();
}

export class VoicePhoneHearing {
  #settled: VoiceHeardPiece[] = [];
  #unsettled: VoiceHeardPiece | null = null;
  #takenThroughMs = 0;

  hear(piece: VoiceHeardPiece): void {
    if (piece.final) {
      if (this.#unsettled && piece.toMs > this.#unsettled.fromMs) this.#unsettled = null;
      const again = this.#settled.some(
        ({ fromMs, toMs }) => fromMs === piece.fromMs && toMs === piece.toMs,
      );
      if (!again && middleOf(piece) > this.#takenThroughMs) this.#settled.push(piece);
    } else this.#unsettled = piece;
  }

  waiting(): string {
    const unsettled = this.#unsettled;
    return joined([
      ...this.#settled,
      ...(unsettled && middleOf(unsettled) > this.#takenThroughMs ? [unsettled] : []),
    ]);
  }

  take(throughMs: number): string {
    const taken = this.#settled.filter((piece) => middleOf(piece) <= throughMs);
    this.#settled = this.#settled.filter((piece) => middleOf(piece) > throughMs);
    const unsettled = this.#unsettled;
    if (unsettled && middleOf(unsettled) <= throughMs && middleOf(unsettled) > this.#takenThroughMs)
      taken.push(unsettled);
    this.#takenThroughMs = Math.max(this.#takenThroughMs, throughMs);
    return joined(taken);
  }
}

const SILENT_LETTERS = /[\s\p{P}\p{S}]/u;

export function spokenLetters(text: string): number {
  return [...text].filter((letter) => !SILENT_LETTERS.test(letter)).length;
}

export function sameSpokenLetters(one: string, other: string): boolean {
  const letters = (text: string) =>
    [...text].filter((letter) => !SILENT_LETTERS.test(letter)).join("");
  return letters(one) === letters(other);
}

export function firstSpokenLetters(text: string, count: number): string {
  let left = Math.max(0, Math.floor(count));
  let kept = "";
  let gap = "";
  for (const letter of text) {
    if (SILENT_LETTERS.test(letter)) {
      gap += letter;
      continue;
    }
    if (left === 0) break;
    kept += gap + letter;
    gap = "";
    left -= 1;
  }
  return kept.trim();
}

export function lastSpokenLetters(text: string, count: number): string {
  const letters = [...text];
  let left = count;
  let start = letters.length;
  while (start > 0 && left > 0) {
    start -= 1;
    if (!SILENT_LETTERS.test(letters[start] as string)) left -= 1;
  }
  return letters.slice(start).join("").trim();
}

export class VoiceSpeakingPace {
  #millisecondsPerLetter: number;

  constructor(startingMillisecondsPerLetter: number) {
    this.#millisecondsPerLetter = startingMillisecondsPerLetter;
  }

  finished(text: string, milliseconds: number, leastLetters: number): void {
    const letters = spokenLetters(text);
    if (letters >= leastLetters) this.#millisecondsPerLetter = milliseconds / letters;
  }

  heardPart(text: string, playedMilliseconds: number): string {
    return firstSpokenLetters(text, playedMilliseconds / this.#millisecondsPerLetter);
  }
}
