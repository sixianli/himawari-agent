import type { CallPicture } from "../ports/voice-sight.js";

export interface CallViewOptions {
  readonly keepMs: number;
  readonly keepPictures: number;
  readonly now: () => number;
}

interface Kept {
  readonly picture: CallPicture;
  readonly arrivedAt: number;
}

export class CallView {
  readonly #options: CallViewOptions;
  #kept: Kept[] = [];
  #confirmedAt = Number.NEGATIVE_INFINITY;

  constructor(options: CallViewOptions) {
    this.#options = options;
  }

  show(picture: CallPicture): void {
    const arrivedAt = this.#options.now();
    this.#dropOld();
    const newest = this.#kept.at(-1);
    if (newest && picture.takenAtMs <= newest.picture.takenAtMs) return;
    this.#kept.push({ picture, arrivedAt });
    this.#kept = this.#kept.slice(-this.#options.keepPictures);
    this.#confirmedAt = arrivedAt;
  }

  unchanged(): void {
    this.#dropOld();
    if (this.#kept.length > 0) this.#confirmedAt = this.#options.now();
  }

  close(): void {
    this.#kept = [];
    this.#confirmedAt = Number.NEGATIVE_INFINITY;
  }

  latest(count: number): readonly CallPicture[] {
    this.#dropOld();
    return this.#kept.slice(-count).map(({ picture }) => picture);
  }

  #dropOld(): void {
    const { keepMs, now } = this.#options;
    const oldest = now() - keepMs;
    if (this.#confirmedAt < oldest) {
      this.close();
      return;
    }
    const newest = this.#kept.at(-1);
    this.#kept = this.#kept.filter((kept) => kept === newest || kept.arrivedAt >= oldest);
  }
}
