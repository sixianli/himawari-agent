import { clipSpokenText, plainSpokenText, SPOKEN_LETTERS } from "./voice-spoken-text.js";

const SENTENCE = /[。！？\n]|[!?](?=\s)|(?<=\p{L})\.(?=\s)/gu;
const NOT_SAID = /[\s\p{P}\p{S}]/u;

interface Part {
  readonly id: string;
  read: number;
  raw: string;
  said: string;
  letters: number;
  full: boolean;
  stopped: boolean;
}

function saidLetters(words: string): string {
  return [...words].filter((letter) => !NOT_SAID.test(letter)).join("");
}

function closedHere(before: string): boolean {
  if (before.split("```").length % 2 === 0) return false;
  const line = before.trimEnd().split("\n").at(-1) ?? "";
  return line.lastIndexOf("[") <= line.lastIndexOf("]") && !/\]\([^)]*$/u.test(line);
}

function endOfSentences(text: string, from: number, over: boolean): number {
  const ends = [...text.slice(from).matchAll(SENTENCE)].map(
    ({ index, 0: mark }) => from + index + mark.length,
  );
  return (
    ends.findLast(
      (end) => (over || saidLetters(text.slice(end)) !== "") && closedHere(text.slice(0, end)),
    ) ?? from
  );
}

function after(words: string, said: string): number | null {
  let at = 0;
  for (const letter of said) {
    while (at < words.length && NOT_SAID.test(words[at] as string)) at += 1;
    if (!words.startsWith(letter, at)) return null;
    at += letter.length;
  }
  while (said !== "" && at < words.length && NOT_SAID.test(words[at] as string)) at += 1;
  return at;
}

function withoutQuotedLines(text: string): string {
  return text.replace(/^[ \t]{0,3}>.*(?:\n|$)/gmu, "");
}

export class VoiceAnswerReader {
  readonly #restIsWritten: string;
  readonly #quotedIsWritten: string | null;
  readonly #parts: Part[] = [];
  #endsIn: Part | null = null;

  constructor(restIsWritten: string, quotedIsWritten: string | null = null) {
    this.#restIsWritten = restIsWritten;
    this.#quotedIsWritten = quotedIsWritten;
  }

  get begun(): boolean {
    return this.#parts.some(({ said }) => said !== "");
  }

  get stoppedInAnswer(): boolean {
    return this.#endsIn?.stopped ?? false;
  }

  writing(partId: string, written: string, over: boolean): string {
    const soFar = this.#aloud(written);
    const part = this.#part(partId);
    const changed = !soFar.startsWith(part.raw.slice(0, part.read));
    part.raw = soFar;
    if (part.stopped || part.full || changed) return "";
    const end = endOfSentences(soFar, part.read, over);
    const sentences = soFar.slice(part.read, end);
    const words = plainSpokenText(sentences);
    if (saidLetters(words) === "") return "";
    part.read = end;
    return this.#clip(part, sentences.endsWith("\n") ? `${words}\n` : words);
  }

  stop(partId?: string): void {
    for (const part of this.#parts) part.stopped ||= partId === undefined || part.id === partId;
  }

  written(answer: string): { readonly partId: string; readonly text: string } {
    const aloud = plainSpokenText(this.#aloud(answer));
    const onlyQuoted = saidLetters(aloud) === "" && saidLetters(answer) !== "" && !this.begun;
    const words = onlyQuoted ? (this.#quotedIsWritten ?? aloud) : aloud;
    let at = 0;
    let last: Part | null = null;
    for (const part of this.#parts) {
      const next = part.said === "" ? null : after(words.slice(at), part.said);
      if (next === null) continue;
      at += next;
      last = part;
    }
    const newest = this.#parts.at(-1);
    const goesOn = last?.stopped && newest && newest !== last && newest.said === "";
    const part = goesOn ? newest : (last ?? this.#part("answer"));
    this.#endsIn = part;
    const rest = goesOn ? plainSpokenText(newest.raw) : words.slice(at);
    const read = part.stopped || part.full || saidLetters(rest) === "";
    return { partId: part.id, text: read ? "" : this.#clip(part, rest) };
  }

  #aloud(text: string): string {
    return this.#quotedIsWritten === null ? text : withoutQuotedLines(text);
  }

  #part(id: string): Part {
    const last = this.#parts.at(-1);
    if (last?.id === id) return last;
    const part = { id, read: 0, raw: "", said: "", letters: 0, full: false, stopped: false };
    this.#parts.push(part);
    return part;
  }

  #clip(part: Part, words: string): string {
    const left = SPOKEN_LETTERS - part.letters;
    part.said += saidLetters(words);
    part.letters += [...words].length;
    if (part.letters <= SPOKEN_LETTERS) return words;
    part.full = true;
    return clipSpokenText(
      words,
      Math.max(left, [...this.#restIsWritten].length),
      this.#restIsWritten,
    );
  }
}
