export interface JsonString {
  readonly start: number;
  readonly end: number;
  readonly value: string;
  readonly closed: boolean;
  readonly key: string | null;
  readonly container: number;
  readonly inArray: boolean;
}

export interface JsonNumber {
  readonly start: number;
  readonly end: number;
  readonly key: string | null;
}

export interface JsonDocument {
  readonly start: number;
  readonly end: number;
  readonly strings: readonly JsonString[];
  readonly numbers: readonly JsonNumber[];
}

const DEEPEST = 64;
const SCAN_FACTOR = 4;
const SCAN_ALLOWANCE = 10_000;
const NUMBER = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/uy;
const WORD = /true|false|null/uy;
const OPENING = /\{(?=\s*")|\[(?=\s*["[{\d-])/gu;

class NotJson extends Error {}
class CutShort extends Error {}

interface Place {
  readonly key: string | null;
  readonly container: number;
  readonly inArray: boolean;
}

class Reader {
  readonly #text: string;
  #at: number;
  #containers = 0;
  readonly strings: JsonString[] = [];
  readonly numbers: JsonNumber[] = [];

  constructor(text: string, start: number) {
    this.#text = text;
    this.#at = start;
  }

  get at(): number {
    return this.#at;
  }

  document(): boolean {
    try {
      this.#value({ key: null, container: 0, inArray: false }, 0);
      return true;
    } catch (error) {
      if (error instanceof CutShort) return this.strings.length > 0;
      if (error instanceof NotJson) return false;
      throw error;
    }
  }

  #space(): string {
    for (;;) {
      const character = this.#text[this.#at];
      if (character === undefined) throw new CutShort();
      if (character !== " " && character !== "\n" && character !== "\t" && character !== "\r")
        return character;
      this.#at += 1;
    }
  }

  #string(): { start: number; end: number; value: string; closed: boolean } {
    const start = this.#at;
    let end = start + 1;
    for (;;) {
      const code = this.#text.charCodeAt(end);
      if (Number.isNaN(code) || code < 0x20) break;
      if (code === 0x22) {
        this.#at = end + 1;
        return {
          start,
          end: end + 1,
          value: this.#decoded(this.#text.slice(start, end + 1)),
          closed: true,
        };
      }
      end += code === 0x5c ? 2 : 1;
    }
    end = Math.min(end, this.#text.length);
    this.#at = end;
    const raw = this.#text.slice(start, end).replace(/\\(?:u[0-9a-fA-F]{0,3})?$/u, "");
    return {
      start,
      end: start + raw.length,
      value: this.#decoded(`${raw}"`),
      closed: false,
    };
  }

  #decoded(literal: string): string {
    try {
      return JSON.parse(literal) as string;
    } catch {
      throw new NotJson();
    }
  }

  #value(place: Place, depth: number): void {
    if (depth > DEEPEST) throw new NotJson();
    const character = this.#space();
    if (character === "{") this.#object(depth);
    else if (character === "[") this.#array(place.key, depth);
    else if (character === '"') {
      const read = this.#string();
      this.strings.push({ ...read, ...place });
      if (!read.closed) throw new CutShort();
    } else {
      const start = this.#at;
      if (this.#sticky(NUMBER)) this.numbers.push({ start, end: this.#at, key: place.key });
      else if (!this.#sticky(WORD)) throw new NotJson();
    }
  }

  #sticky(pattern: RegExp): boolean {
    pattern.lastIndex = this.#at;
    const match = pattern.exec(this.#text);
    if (match === null) return false;
    this.#at += match[0].length;
    return true;
  }

  #object(depth: number): void {
    this.#containers += 1;
    const container = this.#containers;
    this.#at += 1;
    if (this.#space() === "}") {
      this.#at += 1;
      return;
    }
    for (;;) {
      if (this.#space() !== '"') throw new NotJson();
      const key = this.#string();
      if (!key.closed) throw new CutShort();
      if (this.#space() !== ":") throw new NotJson();
      this.#at += 1;
      this.#value({ key: key.value, container, inArray: false }, depth + 1);
      if (this.#ends("}")) return;
    }
  }

  #array(key: string | null, depth: number): void {
    this.#containers += 1;
    const container = this.#containers;
    this.#at += 1;
    if (this.#space() === "]") {
      this.#at += 1;
      return;
    }
    for (;;) {
      this.#value({ key, container, inArray: true }, depth + 1);
      if (this.#ends("]")) return;
    }
  }

  #ends(closing: string): boolean {
    const character = this.#space();
    this.#at += 1;
    if (character === closing) return true;
    if (character !== ",") throw new NotJson();
    return false;
  }
}

export function jsonDocuments(text: string): readonly JsonDocument[] {
  const documents: JsonDocument[] = [];
  let allowance = text.length * SCAN_FACTOR + SCAN_ALLOWANCE;
  OPENING.lastIndex = 0;
  for (;;) {
    const opening = OPENING.exec(text);
    if (opening === null || allowance <= 0) return documents;
    const start = opening.index;
    const reader = new Reader(text, start);
    const read = reader.document();
    allowance -= reader.at - start + 1;
    if (!read) {
      OPENING.lastIndex = start + 1;
      continue;
    }
    OPENING.lastIndex = Math.max(reader.at, start + 1);
    if (reader.strings.length === 0 && reader.numbers.every(({ key }) => key === null)) continue;
    documents.push({
      start,
      end: reader.at,
      strings: reader.strings,
      numbers: reader.numbers,
    });
  }
}
