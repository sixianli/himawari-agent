import type { CallPicture } from "../ports/voice-sight.js";

export interface CallViewOptions {
  readonly keepMs: number;
  readonly keepPictures: number;
  readonly now: () => number;
}

const STILL_ON_THE_WAY_MS = 3_000;

export type CallSight = "off" | "on_its_way" | "shown";

export interface CallSightTally {
  readonly pictures: number;
  readonly wordsWithPicture: number;
  readonly wordsWithoutPicture: number;
}

interface Kept {
  readonly picture: CallPicture;
  readonly arrivedAt: number;
}

export class CallView {
  readonly #options: CallViewOptions;
  #kept: Kept[] = [];
  #confirmedAt = Number.NEGATIVE_INFINITY;
  #turnedOffUntil = Number.NEGATIVE_INFINITY;
  #open = false;
  #tally: CallSightTally = { pictures: 0, wordsWithPicture: 0, wordsWithoutPicture: 0 };
  readonly #waiting = new Set<() => void>();
  readonly #words = new Map<string, Kept | null>();
  #looked: CallPicture | null = null;
  #read: { readonly takenAtMs: number; readonly words: string } | null = null;

  constructor(options: CallViewOptions) {
    this.#options = options;
  }

  read(takenAtMs: number, words: string): void {
    if (this.#options.now() < this.#turnedOffUntil) return;
    this.#open = true;
    this.#read = { takenAtMs, words };
  }

  opened(): void {
    this.#turnedOffUntil = Number.NEGATIVE_INFINITY;
    this.#open = true;
  }

  tally(): CallSightTally {
    return this.#tally;
  }

  state(): CallSight {
    if (this.latest(1).length > 0) return "shown";
    return this.#open ? "on_its_way" : "off";
  }

  arrived(withinMs: number): Promise<void> {
    if (this.state() !== "on_its_way") return Promise.resolve();
    return new Promise((resolve) => {
      const over = () => {
        clearTimeout(tooLate);
        this.#waiting.delete(over);
        resolve();
      };
      const tooLate = setTimeout(over, withinMs);
      this.#waiting.add(over);
    });
  }

  show(shown: CallPicture): void {
    const arrivedAt = this.#options.now();
    const read = this.#read;
    this.#read = null;
    const picture =
      read?.words && read.takenAtMs === shown.takenAtMs ? { ...shown, words: read.words } : shown;
    if (arrivedAt < this.#turnedOffUntil) return;
    this.#dropOld();
    const newest = this.#kept.at(-1);
    if (newest && picture.takenAtMs <= newest.picture.takenAtMs) return;
    this.#kept.push({ picture, arrivedAt });
    this.#kept = this.#kept.slice(-this.#options.keepPictures);
    this.#confirmedAt = arrivedAt;
    this.#open = true;
    this.#count("pictures");
    this.#stopWaiting();
  }

  unchanged(): void {
    this.#dropOld();
    if (this.#kept.length > 0) this.#confirmedAt = this.#options.now();
  }

  close(): void {
    this.#turnedOffUntil = Number.NEGATIVE_INFINITY;
    this.#shut();
  }

  turnOff(): boolean {
    const shown = this.latest(1).length > 0;
    this.#turnedOffUntil = this.#options.now() + STILL_ON_THE_WAY_MS;
    this.#shut();
    return shown;
  }

  latest(count: number): readonly CallPicture[] {
    this.#dropOld();
    return this.#kept.slice(-count).map(({ picture }) => picture);
  }

  goesWith(messageId: string, picture: CallPicture): void {
    this.#words.set(messageId, { picture, arrivedAt: this.#options.now() });
  }

  wentWith(messageIds: readonly string[]): CallPicture | undefined {
    this.#dropOld();
    const last = messageIds.findLast((id) => this.#words.has(id));
    const went = last === undefined ? undefined : this.#words.get(last);
    const picture = went?.picture ?? this.latest(1)[0];
    if (picture) this.#count("wordsWithPicture");
    else if (this.#open) this.#count("wordsWithoutPicture");
    return this.#lookedAt(picture);
  }

  look(): CallPicture | undefined {
    return this.#lookedAt(this.latest(1)[0]);
  }

  lastLooked(): CallPicture | undefined {
    this.#dropOld();
    return this.#looked ?? this.latest(1)[0];
  }

  #lookedAt(picture: CallPicture | undefined): CallPicture | undefined {
    if (picture) this.#looked = picture;
    return picture;
  }

  #count(what: keyof CallSightTally): void {
    this.#tally = { ...this.#tally, [what]: this.#tally[what] + 1 };
  }

  #shut(): void {
    this.#open = false;
    this.#forget();
    this.#stopWaiting();
  }

  #stopWaiting(): void {
    for (const over of [...this.#waiting]) over();
  }

  #forget(): void {
    this.#kept = [];
    this.#read = null;
    this.#words.clear();
    this.#looked = null;
    this.#confirmedAt = Number.NEGATIVE_INFINITY;
  }

  #dropOld(): void {
    const { keepMs, now } = this.#options;
    const oldest = now() - keepMs;
    if (this.#confirmedAt < oldest) {
      this.#forget();
      return;
    }
    for (const [id, went] of this.#words)
      if (went && went.arrivedAt < oldest) this.#words.set(id, null);
    const newest = this.#kept.at(-1);
    this.#kept = this.#kept.filter((kept) => kept === newest || kept.arrivedAt >= oldest);
  }
}
