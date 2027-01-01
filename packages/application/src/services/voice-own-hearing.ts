import type { VoiceClock, VoiceEar, VoiceEarPort } from "../ports/voice-call.js";
import { spokenLetters, type VoiceHeardPiece } from "./voice-hearing.js";

export interface VoiceOwnHearingPace {
  readonly blockMs: number;
  readonly speechMs: number;
  readonly pauseMs: number;
  readonly againMs: number;
  readonly waitForPhoneMs: number;
  readonly phoneMissesMs: number;
  readonly longestMs: number;
  readonly leadMs: number;
  readonly quietestSpeech: number;
  readonly aboveNoise: number;
}

export interface VoiceOwnHearingOptions {
  readonly ear: VoiceEarPort | null;
  readonly bytesPerMs: number;
  readonly pace: VoiceOwnHearingPace;
  readonly clock: VoiceClock;
  readonly himawariSpeaks: () => boolean;
  readonly onPiece: (piece: VoiceHeardPiece) => void;
  readonly onSpeaking: () => void;
  readonly onWritten: () => void;
  readonly onFailure: (error: unknown) => void;
}

export interface VoiceOwnHearingReport {
  readonly micMs: number;
  readonly silentMs: number;
  readonly speechMs: number;
  readonly loudest: number;
  readonly phonePieces: number;
  readonly ownPieces: number;
  readonly withheldPieces: number;
  readonly slowestWritingMs: number;
}

interface Range {
  readonly fromMs: number;
  readonly toMs: number;
}

interface Stretch {
  readonly fromMs: number;
  toMs: number;
  blocks: Uint8Array[];
  loudMs: number;
  writtenLoudMs: number;
  writtenMs: number;
  told: boolean;
  over: boolean;
  failed: boolean;
  readyAt: number;
}

const FULL_SCALE = 32_768;
const SILENT = 0.0001;
const NOISE_RISES = 1.005;
const NOISE_RISES_UNDER_SPEECH = 1.001;
const JUMP_BLOCKS = 5;

function loudness(block: Uint8Array): number {
  const samples = new DataView(block.buffer, block.byteOffset, block.byteLength);
  const count = block.byteLength >> 1;
  let energy = 0;
  for (let index = 0; index < count; index += 1)
    energy += (samples.getInt16(index * 2, true) / FULL_SCALE) ** 2;
  return Math.sqrt(energy / count);
}

function joined(blocks: readonly Uint8Array[]): Uint8Array {
  const sound = new Uint8Array(blocks.reduce((sum, { byteLength }) => sum + byteLength, 0));
  let at = 0;
  for (const block of blocks) {
    sound.set(block, at);
    at += block.byteLength;
  }
  return sound;
}

function overlap(one: Range, other: Range): boolean {
  return one.fromMs < other.toMs && other.fromMs < one.toMs;
}

export class VoiceOwnHearing {
  readonly #options: VoiceOwnHearingOptions;
  readonly #waiting: Stretch[] = [];
  readonly #written: Range[] = [];
  readonly #idle = new Set<() => void>();
  #ear: VoiceEar | null = null;
  #rest: Uint8Array = new Uint8Array();
  #atMs = 0;
  #lead: Uint8Array[] = [];
  #loudMs = 0;
  #quietMs = 0;
  #noise = Number.POSITIVE_INFINITY;
  #stretch: Stretch | null = null;
  #phoneThrough: Range | null = null;
  #phoneListens = false;
  #phoneMissedMs = 0;
  #writing: Stretch | null = null;
  #wake: (() => void) | null = null;
  #closed = false;
  #micMs = 0;
  #silentMs = 0;
  #speechMs = 0;
  #loudest = 0;
  #phonePieces = 0;
  #ownPieces = 0;
  #withheldPieces = 0;
  #slowestWritingMs = 0;

  constructor(options: VoiceOwnHearingOptions) {
    this.#options = options;
  }

  get report(): VoiceOwnHearingReport {
    return {
      micMs: this.#micMs,
      silentMs: this.#silentMs,
      speechMs: this.#speechMs,
      loudest: this.#loudest,
      phonePieces: this.#phonePieces,
      ownPieces: this.#ownPieces,
      withheldPieces: this.#withheldPieces,
      slowestWritingMs: this.#slowestWritingMs,
    };
  }

  sound(sound: Uint8Array, endsAtMs: number): void {
    if (this.#closed) return;
    const { bytesPerMs, pace } = this.#options;
    const startsAtMs = endsAtMs - sound.byteLength / bytesPerMs;
    const expectedMs = this.#atMs + this.#rest.byteLength / bytesPerMs;
    if (Math.abs(startsAtMs - expectedMs) > JUMP_BLOCKS * pace.blockMs) {
      this.#endStretch();
      this.#rest = new Uint8Array();
      this.#lead = [];
      this.#atMs = startsAtMs;
    }
    const blockBytes = pace.blockMs * bytesPerMs;
    const all = joined([this.#rest, sound]);
    let at = 0;
    for (; at + blockBytes <= all.byteLength; at += blockBytes)
      this.#block(all.slice(at, at + blockBytes));
    this.#rest = all.slice(at);
    this.#write();
  }

  phoneListens(listens: boolean): void {
    this.#phoneListens = listens;
  }

  phoneHeard(piece: VoiceHeardPiece): boolean {
    if (piece.text.trim() === "") return true;
    const middle = (piece.fromMs + piece.toMs) / 2;
    if (this.#written.some(({ fromMs, toMs }) => middle > fromMs && middle < toMs)) return false;
    this.#phonePieces += 1;
    this.#phoneMissedMs = 0;
    this.#phoneThrough = {
      fromMs: Math.min(piece.fromMs, this.#phoneThrough?.fromMs ?? piece.fromMs),
      toMs: Math.max(piece.toMs, this.#phoneThrough?.toMs ?? piece.toMs),
    };
    return true;
  }

  stillWriting(throughMs: number): boolean {
    if (this.#phoneComesFirst()) return false;
    return [this.#writing, ...this.#waiting].some(
      (stretch) =>
        stretch !== null &&
        stretch.fromMs < throughMs &&
        stretch.loudMs - stretch.writtenLoudMs >= this.#options.pace.speechMs,
    );
  }

  paused(): void {
    this.#endStretch();
    this.#write();
  }

  async finish(): Promise<void> {
    this.#endStretch();
    for (const stretch of this.#waiting) stretch.readyAt = 0;
    this.#write();
    while (this.#writing) await new Promise<void>((resolve) => this.#idle.add(resolve));
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#wake?.();
    this.#wake = null;
    this.#waiting.length = 0;
    this.#stretch = null;
    this.#ear?.close();
    this.#ear = null;
  }

  #block(block: Uint8Array): void {
    const { pace, ear } = this.#options;
    const { blockMs } = pace;
    const level = loudness(block);
    this.#micMs += blockMs;
    this.#atMs += blockMs;
    this.#loudest = Math.max(this.#loudest, level);
    if (level < SILENT) this.#silentMs += blockMs;
    const echo = this.#phoneListens && this.#options.himawariSpeaks();
    const loud = !echo && level >= Math.max(pace.quietestSpeech, this.#noise * pace.aboveNoise);
    const rises = this.#stretch ? NOISE_RISES_UNDER_SPEECH : NOISE_RISES;
    this.#noise = Math.min(
      Number.isFinite(this.#noise) ? Math.max(this.#noise, SILENT) * rises : pace.quietestSpeech,
      Math.max(level, SILENT),
    );
    this.#loudMs = loud ? this.#loudMs + blockMs : 0;
    this.#quietMs = loud ? 0 : this.#quietMs + blockMs;
    if (loud) this.#speechMs += blockMs;
    if (!ear) return;
    const stretch = this.#stretch;
    if (stretch) {
      if (loud) stretch.loudMs += blockMs;
      if (loud && !this.#phoneThrough) this.#options.onSpeaking();
      stretch.blocks.push(block);
      stretch.toMs = this.#atMs;
      if (this.#quietMs >= pace.pauseMs || stretch.toMs - stretch.fromMs >= pace.longestMs)
        this.#endStretch();
      return;
    }
    if (echo) {
      this.#lead = [];
      return;
    }
    this.#lead.push(block);
    if (this.#lead.length * blockMs > pace.leadMs + pace.speechMs) this.#lead.shift();
    if (this.#loudMs < pace.speechMs) return;
    this.#ear ??= ear.open();
    this.#stretch = {
      fromMs: this.#atMs - this.#lead.length * blockMs,
      toMs: this.#atMs,
      blocks: this.#lead,
      loudMs: this.#loudMs,
      writtenLoudMs: 0,
      writtenMs: 0,
      told: false,
      over: false,
      failed: false,
      readyAt: 0,
    };
    this.#lead = [];
  }

  #endStretch(): void {
    const stretch = this.#stretch;
    if (!stretch) return;
    const { clock, pace } = this.#options;
    this.#stretch = null;
    stretch.over = true;
    stretch.readyAt = this.#phoneComesFirst() ? clock.now() + pace.waitForPhoneMs : 0;
    this.#waiting.push(stretch);
  }

  #phoneComesFirst(): boolean {
    return this.#phoneListens || this.#phoneThrough !== null;
  }

  #phoneMissed({ loudMs }: Stretch): boolean {
    if (!this.#phoneListens || !this.#phoneThrough) return true;
    this.#phoneMissedMs += loudMs;
    return this.#phoneMissedMs >= this.#options.pace.phoneMissesMs;
  }

  #phoneHas(stretch: Stretch): boolean {
    return this.#phoneThrough !== null && overlap(this.#phoneThrough, stretch);
  }

  #next(): Stretch | null {
    while (this.#waiting[0] && this.#phoneHas(this.#waiting[0])) this.#waiting.shift();
    const over = this.#waiting[0];
    if (over) {
      const waitMs = over.readyAt - this.#options.clock.now();
      if (waitMs <= 0) return this.#waiting.shift() ?? null;
      this.#wake ??= this.#options.clock.after(waitMs, () => {
        this.#wake = null;
        this.#write();
      });
      return null;
    }
    const now = this.#stretch;
    if (!now || this.#phoneComesFirst()) return null;
    return now.toMs - Math.max(now.fromMs, now.writtenMs) >= this.#options.pace.againMs
      ? now
      : null;
  }

  #write(): void {
    if (this.#writing || this.#closed) return;
    const stretch = this.#next();
    if (!stretch || !this.#ear) return;
    this.#writing = stretch;
    void this.#writeDown(stretch, this.#ear)
      .catch((error: unknown) => {
        if (this.#closed) return;
        this.#options.onFailure(error);
        if (!stretch.over || stretch.failed) return;
        stretch.failed = true;
        if (!this.#waiting.includes(stretch)) this.#waiting.unshift(stretch);
      })
      .finally(() => {
        this.#writing = null;
        if (!this.#closed) this.#options.onWritten();
        this.#write();
        if (this.#writing) return;
        for (const resolve of [...this.#idle]) resolve();
        this.#idle.clear();
      });
  }

  async #writeDown(stretch: Stretch, ear: VoiceEar): Promise<void> {
    const { clock, onPiece } = this.#options;
    const final = stretch.over;
    const { fromMs, toMs, loudMs } = stretch;
    stretch.writtenMs = toMs;
    const startedAt = clock.now();
    const written = await ear.writeDown(joined(stretch.blocks));
    stretch.writtenLoudMs = loudMs;
    this.#slowestWritingMs = Math.max(this.#slowestWritingMs, clock.now() - startedAt);
    if (this.#closed || this.#phoneHas(stretch)) return;
    const text = spokenLetters(written) === 0 ? "" : written;
    if (text === "" && !stretch.told) return;
    if (final && text !== "" && !stretch.told && !this.#phoneMissed(stretch)) {
      this.#withheldPieces += 1;
      return;
    }
    stretch.told = true;
    if (final && text !== "") {
      this.#ownPieces += 1;
      this.#written.push({ fromMs, toMs });
    }
    onPiece({ fromMs, toMs, text, final });
  }
}
