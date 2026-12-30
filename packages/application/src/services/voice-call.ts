import type {
  VoiceBrainNews,
  VoiceBrainPort,
  VoiceCallEndReason,
  VoiceCallReport,
  VoiceCallState,
  VoiceClock,
  VoiceEarPort,
  VoiceFront,
  VoiceFrontEvent,
  VoiceFrontGoneReason,
  VoiceFrontPort,
  VoiceInUse,
  VoiceNote,
  VoiceOwnerWords,
  VoicePhone,
  VoiceTranscriptPort,
  VoiceTurnBefore,
  VoiceTurnJudgePort,
  VoiceTurnMeaning,
} from "../ports/voice-call.js";
import type { VoiceSightLook, VoiceSightPort } from "../ports/voice-sight.js";
import { VoiceAnswerReader } from "./voice-answer-reader.js";
import {
  lastSpokenLetters,
  type VoiceHeardPiece,
  VoicePhoneHearing,
  VoiceSpeakingPace,
} from "./voice-hearing.js";
import { VoiceOwnHearing, type VoiceOwnHearingPace } from "./voice-own-hearing.js";
import type { VoiceSpokenWords } from "./voice-spoken-text.js";

export const VOICE_MIC_RATE = 16_000;
export const VOICE_SOUND_RATE = 48_000;
const BYTES_PER_SAMPLE = 2;
const MIC_BYTES_PER_MS = (VOICE_MIC_RATE * BYTES_PER_SAMPLE) / 1000;
const SOUND_BYTES_PER_MS = (VOICE_SOUND_RATE * BYTES_PER_SAMPLE) / 1000;

export interface VoiceCallPace {
  readonly beatMs: number;
  readonly micSlackMs: number;
  readonly settleMs: number;
  readonly noReplyMs: number;
  readonly pauseBeforeFrontMs: number;
  readonly stopReportMs: number;
  readonly quietMs: number;
  readonly phoneGoneMs: number;
  readonly millisecondsPerLetter: number;
  readonly paceLetters: number;
  readonly lastWordsLetters: number;
  readonly rememberedExchanges: number;
  readonly rememberedLetters: number;
  readonly meaningMs: number;
  readonly own: VoiceOwnHearingPace;
}

export type VoiceCallFailureStage = "ask" | "judge" | "keep" | "front" | "hear";

export interface VoiceCallOptions {
  readonly id: string;
  readonly pace: VoiceCallPace;
  readonly phone: VoicePhone;
  readonly front: VoiceFrontPort;
  readonly brain: VoiceBrainPort;
  readonly judge: VoiceTurnJudgePort;
  readonly words: Pick<VoiceSpokenWords, "restIsWritten">;
  readonly transcript: VoiceTranscriptPort;
  readonly sight?: VoiceSightPort;
  readonly clock: VoiceClock;
  readonly ear?: VoiceEarPort | undefined;
  readonly onFailure: (stage: VoiceCallFailureStage, error: unknown) => void;
  readonly onEnded?: (reason: VoiceCallEndReason) => void;
  readonly onReport?: ((report: VoiceCallReport) => void) | undefined;
}

type SeenLook = Exclude<VoiceSightLook, { readonly kind: "elsewhere" }>;

interface Settled<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
}

function settled<T>(): Settled<T> {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

interface Said {
  readonly text: string;
  readonly cut: boolean;
}

interface Reply {
  readonly number: number;
  readonly reads: VoiceNote | null;
  readonly answersTurn: boolean;
  readonly played: Settled<number>;
  readonly finished: Settled<Said>;
  readonly byPhone: boolean;
  text: string;
  soundMs: number;
  firstSoundAt: number | null;
}

interface Reading {
  readonly reader: VoiceAnswerReader;
  messageId: string | null;
  heard: string | null;
}

interface Turn {
  readonly id: string;
  readonly decided: Settled<void>;
  readonly answered: Settled<void>;
  meaning: Promise<VoiceTurnMeaning | null | undefined>;
  frontText: string;
  handedOver: string | null;
  notForYou: boolean;
  reply: Reply | null;
  throughMs: number | null;
  look: Promise<SeenLook | null> | null;
  seen: boolean;
}

function ownerWords(phone: string, front: readonly (string | null)[]): VoiceOwnerWords {
  const others = [
    ...new Set(front.map((text) => text?.trim() ?? "").filter((text) => text.length > 0)),
  ];
  const text = phone.trim() || (others.at(-1) ?? "");
  return { text, alsoHeard: others.filter((other) => other !== text) };
}

function seconds(milliseconds: number): number {
  return Math.round(milliseconds / 100) / 10;
}

export class VoiceCall {
  readonly #options: VoiceCallOptions;
  readonly #hearing = new VoicePhoneHearing();
  readonly #own: VoiceOwnHearing;
  readonly #startedAt: number;
  readonly #speaking: Readonly<Record<VoiceInUse["voice"], VoiceSpeakingPace>>;
  readonly #silence: Uint8Array;
  readonly #timers = new Map<string, () => void>();
  readonly #settleWaits = new Set<() => void>();
  readonly #before: VoiceTurnBefore[] = [];
  readonly #working = new Map<string, string>();
  readonly #askedBeforeFront: string[] = [];
  readonly #heldNews: VoiceBrainNews[] = [];
  readonly #asked = new Set<string>();
  readonly #readings = new Map<string, Reading>();
  readonly #stopped = new Map<number, Reply>();
  readonly #finished = settled<VoiceCallEndReason>();
  #front: VoiceFront | null = null;
  #inUse: VoiceInUse | null = null;
  #closedThroughMs = 0;
  #frontReady = false;
  #frontListens = false;
  #phoneHere = true;
  #quiet = false;
  #dropping = false;
  #unclear: Turn | null = null;
  #held: (VoiceFrontEvent | Uint8Array)[] | null = null;
  #ended = false;
  #micMs = 0;
  #micFedUntil = 0;
  #open: Turn | null = null;
  #latest: Turn | null = null;
  #reply: Reply | null = null;
  #soundUntil = 0;
  #turns = 0;
  #replies = 0;
  #line: Promise<void> = Promise.resolve();
  #stopBrain: () => void = () => undefined;
  #firstWordsMs: number | null = null;
  #firstReplyMs: number | null = null;
  #phoneSpokeMs = 0;
  #machineMs: number | null = null;

  constructor(options: VoiceCallOptions) {
    this.#options = options;
    this.#startedAt = options.clock.now();
    this.#own = new VoiceOwnHearing({
      ear: options.ear ?? null,
      bytesPerMs: MIC_BYTES_PER_MS,
      pace: options.pace.own,
      clock: options.clock,
      himawariSpeaks: () => this.#himawariSpeaks(),
      onPiece: (piece) => {
        if (!this.#ended) this.#showHeard(piece);
        this.#heard(piece);
      },
      onSpeaking: () => this.#front?.ownerStillSpeaks?.(),
      onFailure: (error) => options.onFailure("hear", error),
    });
    const { millisecondsPerLetter } = options.pace;
    this.#speaking = {
      phone: new VoiceSpeakingPace(millisecondsPerLetter),
      machine: new VoiceSpeakingPace(millisecondsPerLetter),
    };
    this.#silence = new Uint8Array(options.pace.beatMs * MIC_BYTES_PER_MS);
  }

  get finished(): Promise<VoiceCallEndReason> {
    return this.#finished.promise;
  }

  start(): void {
    this.#tellState("connecting");
    this.#stopBrain = this.#options.brain.listen((news) => this.#hearFromBrain(news));
    this.#someoneSpoke();
    this.#openFront();
  }

  micAt(milliseconds: number): void {
    const { micSlackMs, pauseBeforeFrontMs } = this.#options.pace;
    const frontMissedSound = this.#frontListens && milliseconds - this.#micMs > micSlackMs;
    this.#micMs = milliseconds;
    if (frontMissedSound && !this.#phoneTalks())
      this.#after("missed", pauseBeforeFrontMs, () => {
        if (!this.#open) this.#handOverUnheard(milliseconds);
      });
  }

  micSound(sound: Uint8Array): void {
    if (this.#ended) return;
    const milliseconds = sound.byteLength / MIC_BYTES_PER_MS;
    this.#micMs += milliseconds;
    this.#own.sound(sound, this.#micMs);
    if (!this.#frontReady || !this.#frontListens) return;
    this.#front?.hear(sound);
    this.#micFedUntil += milliseconds;
  }

  phoneListens(listens: boolean): void {
    this.#own.phoneListens(listens);
  }

  phoneHeard(piece: VoiceHeardPiece): void {
    if (this.#ended) return;
    if (this.#own.phoneHeard(piece)) this.#heard(piece);
    else if (piece.final) this.phoneSettled(piece.toMs);
  }

  #showHeard({ fromMs, toMs, text, final }: VoiceHeardPiece): void {
    const from = Math.max(0, Math.round(fromMs));
    this.#options.phone.send({ type: "heard", from, to: Math.round(toMs), text, final });
  }

  #heard(piece: VoiceHeardPiece): void {
    this.#hearing.hear(piece);
    if (this.#ended) return;
    this.#checkSettled();
    this.#tellPhoneWords();
    if (piece.text.trim() === "") return;
    this.#firstWordsMs ??= this.#sinceStart();
    this.#someoneSpoke();
    if (!this.#frontListens) this.#waitForPause();
  }

  phoneSettled(throughMs: number): void {
    this.#hearing.settled(throughMs);
    this.#checkSettled();
  }

  phoneStopped(reply: number, playedMs: number): void {
    const stopped = this.#stopped.get(reply);
    if (stopped?.byPhone) this.#phoneSpokeMs += playedMs;
    stopped?.played.resolve(playedMs);
  }

  phonePlayed(reply: number, playedMs: number): void {
    if (this.#ended || this.#reply?.number !== reply || !this.#reply.byPhone) return;
    this.#reply.soundMs = playedMs;
    this.#phoneSpokeMs += playedMs;
    this.#someoneSpoke();
    this.#front?.phonePlayed?.();
  }

  phoneGone(): void {
    if (this.#ended) return;
    this.#phoneHere = false;
    this.#own.paused();
    this.#after("phone", this.#options.pace.phoneGoneMs, () => this.end("phone_gone"));
  }

  phoneBack(phone: VoicePhone): void {
    if (this.#ended) {
      phone.send({ type: "ended", reason: "phone_gone" });
      return;
    }
    this.#options.phone.leave();
    (this.#options as { phone: VoicePhone }).phone = phone;
    this.#phoneHere = true;
    this.#cancel("phone");
    this.#tellState(this.#frontListens ? "live" : "connecting");
    this.#tellHeldNews();
  }

  end(reason: VoiceCallEndReason): void {
    if (this.#ended) return;
    this.#endReply();
    this.#ended = true;
    for (const cancel of this.#timers.values()) cancel();
    this.#timers.clear();
    for (const reply of this.#stopped.values()) reply.played.resolve(this.#heardMs(reply));
    this.#stopBrain();
    this.#options.sight?.stop();
    this.#front?.close();
    this.#front = null;
    this.#latest?.decided.resolve();
    this.#latest?.answered.resolve();
    const unfinished = this.#open;
    this.#open = null;
    const throughMs = this.#micMs;
    const lastHeard = this.#lastHeard();
    this.#inOrder("keep", async () => {
      await lastHeard;
      await this.#keepLastWords(unfinished, throughMs);
    });
    const goodbye = () => this.#options.phone.send({ type: "ended", reason });
    const hungUp = reason === "owner" || reason === "microphone";
    if (!hungUp) goodbye();
    this.#options.onEnded?.(reason);
    const endedMs = this.#sinceStart();
    void lastHeard.then(() => this.#options.onReport?.(this.#report(reason, endedMs)));
    void this.#everythingKept().then(() => {
      if (hungUp) goodbye();
      this.#finished.resolve(reason);
    });
  }

  #sinceStart(): number {
    return Math.round(this.#options.clock.now() - this.#startedAt);
  }

  async #lastHeard(): Promise<void> {
    const { clock, pace } = this.#options;
    const waited = settled<void>();
    const cancel = clock.after(pace.settleMs, () => waited.resolve());
    await Promise.race([this.#own.finish(), waited.promise]);
    cancel();
    this.#own.close();
  }

  #report(reason: VoiceCallEndReason, endedMs: number): VoiceCallReport {
    const heard = this.#own.report;
    return {
      reason,
      seconds: seconds(endedMs),
      micSeconds: seconds(heard.micMs),
      silentSeconds: seconds(heard.silentMs),
      speechSeconds: seconds(heard.speechMs),
      loudestDecibels: heard.loudest > 0 ? Math.round(20 * Math.log10(heard.loudest)) : null,
      phonePieces: heard.phonePieces,
      ownPieces: heard.ownPieces,
      withheldPieces: heard.withheldPieces,
      slowestWritingMs: Math.round(heard.slowestWritingMs),
      firstWordsMs: this.#firstWordsMs,
      replies: this.#replies,
      firstReplyMs: this.#firstReplyMs,
      phoneSpokeSeconds: seconds(this.#phoneSpokeMs),
      machineMs: this.#machineMs,
    };
  }

  async #everythingKept(): Promise<void> {
    for (let line = this.#line; ; line = this.#line) {
      await line;
      if (line === this.#line) return;
    }
  }

  #openFront(): void {
    this.#front = this.#options.front.open(this.#options.id, {
      onConnected: () => this.#front?.begin([]),
      onReady: () => this.#frontIsReady(),
      onSound: (sound) => this.#play(sound),
      onEvent: (event) => this.#hearFromFront(event),
      onGone: (reason) => this.#frontIsGone(reason),
    });
  }

  #frontIsReady(): void {
    if (this.#ended) return;
    this.#frontReady = true;
    this.#micFedUntil = this.#options.clock.now();
    this.#beat();
    for (const text of this.#askedBeforeFront.splice(0)) this.#front?.alreadyAsked(text);
    this.#tellHeldNews();
    if (this.#phoneTalks() || this.#hearing.waiting() === "") this.#letFrontListen();
  }

  #frontIsGone(reason: VoiceFrontGoneReason): void {
    if (this.#ended) return;
    this.#options.onFailure("front", new Error(`VOICE_FRONT_${reason.toUpperCase()}`));
    this.end(reason === "credit" ? "credit" : "failed");
  }

  #tellState(state: VoiceCallState): void {
    this.#options.phone.send({ type: "state", state, ...this.#inUse });
  }

  #phoneTalks(): boolean {
    return this.#inUse?.voice === "phone";
  }

  #tellPhoneWords(): void {
    this.#front?.phoneWords?.(this.#hearing.waiting(this.#closedThroughMs));
  }

  #voiceChanged({ voice, why }: VoiceInUse): void {
    if (this.#inUse && this.#inUse.voice !== voice) this.#endReply();
    this.#inUse = { voice, why };
    if (voice === "machine") this.#machineMs ??= this.#sinceStart();
    if (this.#frontListens) this.#tellState("live");
    this.#tellPhoneWords();
  }

  #letFrontListen(): void {
    if (this.#frontListens || this.#ended) return;
    this.#frontListens = true;
    this.#tellState("live");
  }

  #beat(): void {
    const { pace, clock } = this.#options;
    this.#after("beat", pace.beatMs, () => {
      while (clock.now() - this.#micFedUntil > pace.micSlackMs) {
        this.#front?.hear(this.#silence);
        this.#micFedUntil += pace.beatMs;
      }
      this.#beat();
    });
  }

  #waitForPause(): void {
    this.#after("pause", this.#options.pace.pauseBeforeFrontMs, () =>
      this.#handOverUnheard(this.#micMs),
    );
  }

  #handOverUnheard(throughMs: number): void {
    this.#inOrder("ask", async () => {
      const text = await this.#phoneWords(throughMs);
      if (text !== "") {
        const owner = { text, alsoHeard: [] };
        const look = await this.#lookFor(owner);
        if (look) await this.#keepLook(this.#newTurnId(), owner, look, throughMs);
        else await this.#ask(this.#newTurnId(), owner, null, throughMs);
        if (this.#frontReady) this.#front?.alreadyAsked(text);
        else this.#askedBeforeFront.push(text);
      }
      if (this.#frontReady && this.#hearing.waiting() === "") this.#letFrontListen();
    });
  }

  #play(sound: Uint8Array): void {
    if (this.#ended) return;
    if (this.#held) {
      this.#held.push(sound);
      return;
    }
    if (this.#quiet || this.#dropping) return;
    const reply = this.#reply;
    if (reply) {
      reply.soundMs += sound.byteLength / SOUND_BYTES_PER_MS;
      reply.firstSoundAt ??= this.#options.clock.now();
    }
    this.#soundUntil =
      Math.max(this.#soundUntil, this.#options.clock.now()) + sound.byteLength / SOUND_BYTES_PER_MS;
    if (this.#phoneHere) this.#options.phone.play(sound);
  }

  #himawariSpeaks(): boolean {
    return this.#reply !== null || this.#options.clock.now() < this.#soundUntil;
  }

  #hearFromFront(event: VoiceFrontEvent): void {
    if (this.#ended) return;
    if (!this.#held && this.#waitsForMeaning(event)) this.#hold();
    if (this.#held) this.#held.push(event);
    else this.#take(event);
  }

  #waitsForMeaning(event: VoiceFrontEvent): boolean {
    return event.type === "reply_started" && this.#unclear !== null;
  }

  #hold(): void {
    this.#held = [];
    this.#after("meaning", this.#options.pace.meaningMs, () => this.#release());
  }

  #release(): void {
    this.#cancel("meaning");
    this.#unclear = null;
    const held = this.#held ?? [];
    this.#held = null;
    for (const item of held) {
      if (item instanceof Uint8Array) this.#play(item);
      else this.#hearFromFront(item);
    }
  }

  #understood(turn: Turn, meaning: VoiceTurnMeaning | null | undefined): void {
    if (this.#unclear === turn) this.#unclear = null;
    if (this.#ended || this.#latest !== turn) return;
    if (meaning === "be_quiet") this.#beQuiet(turn);
    else if (meaning === "not_for_you") this.#ignore(turn);
    else this.#speakAgain();
    this.#release();
  }

  #beQuiet(turn: Turn): void {
    this.#quiet = true;
    this.#dropping ||= this.#reply !== null;
    this.#endReply();
    this.#soundUntil = 0;
    for (const { reader } of this.#readings.values()) reader.stop();
    this.#front?.beQuiet();
    turn.decided.resolve();
    turn.answered.resolve();
  }

  #ignore(turn: Turn): void {
    turn.notForYou = true;
    if (this.#reply && this.#reply === turn.reply) {
      this.#dropping = true;
      this.#endReply();
      this.#soundUntil = 0;
    }
    this.#front?.notForYou?.();
    turn.decided.resolve();
    turn.answered.resolve();
  }

  #speakAgain(): void {
    if (!this.#quiet) return;
    this.#quiet = false;
    this.#tellHeldNews();
  }

  #staysUnsaid(event: VoiceFrontEvent): boolean {
    if (event.type === "reply_started") {
      this.#dropping =
        this.#quiet ||
        (event.reads === null && this.#latest?.notForYou === true) ||
        this.#answeredBySeeing(event.reads);
      return this.#dropping;
    }
    const ofReply =
      event.type === "reply_text" ||
      event.type === "reply_written" ||
      event.type === "reply_stopped" ||
      event.type === "reply_done";
    if (!ofReply || !this.#dropping) return false;
    if (event.type === "reply_written") queueMicrotask(() => this.#front?.phonePlayed?.());
    if (event.type === "reply_done") this.#dropping = false;
    return true;
  }

  #answeredBySeeing(reads: VoiceNote | null): boolean {
    const turn = this.#latest;
    return reads === null && this.#phoneTalks() && turn?.seen === true && turn.reply === null;
  }

  #take(event: VoiceFrontEvent): void {
    if (this.#staysUnsaid(event)) return;
    switch (event.type) {
      case "hearing":
        this.#someoneSpoke();
        this.#openTurn();
        return;
      case "heard":
        this.#closeTurn(event.text);
        return;
      case "reply_started":
        this.#startReply(event.reads);
        return;
      case "reply_text":
        this.#say(event.text);
        return;
      case "reply_written":
        if (this.#reply) this.#options.phone.send({ type: "said", reply: this.#reply.number });
        return;
      case "voice":
        this.#voiceChanged(event);
        return;
      case "reply_stopped":
        this.#stopReply();
        return;
      case "reply_done":
        this.#finishReply(event.text, event.cut);
        return;
      case "handed_over": {
        const turn = this.#latest;
        if (!turn || turn.handedOver !== null) return;
        turn.handedOver = event.text;
        turn.decided.resolve();
      }
    }
  }

  #newTurnId(): string {
    this.#turns += 1;
    return `${this.#options.id}:${this.#turns}`;
  }

  #openTurn(): Turn {
    if (this.#open) return this.#open;
    const turn: Turn = {
      id: this.#newTurnId(),
      decided: settled(),
      answered: settled(),
      meaning: Promise.resolve(undefined),
      frontText: "",
      handedOver: null,
      notForYou: false,
      reply: null,
      throughMs: null,
      look: null,
      seen: false,
    };
    this.#latest?.decided.resolve();
    this.#latest?.answered.resolve();
    this.#open = turn;
    this.#latest = turn;
    return turn;
  }

  #closeTurn(text: string): void {
    const turn = this.#openTurn();
    this.#open = null;
    turn.frontText = text;
    turn.throughMs = this.#micMs;
    const closedBefore = this.#closedThroughMs;
    this.#closedThroughMs = this.#micMs;
    if (!turn.reply)
      this.#after(`turn:${turn.id}`, this.#options.pace.noReplyMs, () => {
        turn.answered.resolve();
        if (!turn.reply) turn.decided.resolve();
      });
    this.#understand(turn, closedBefore);
    this.#inOrder("keep", () => this.#keepTurn(turn, turn.throughMs ?? 0));
  }

  #understand(turn: Turn, afterMs: number): void {
    const words = ownerWords(this.#hearing.waiting(afterMs), [turn.frontText]);
    if (words.text === "") return;
    this.#unclear = turn;
    turn.meaning = this.#meaningOf(words, null);
    turn.look = this.#lookFor(words);
    if (!turn.look) {
      void turn.meaning.then((meaning) => this.#understood(turn, meaning));
      return;
    }
    void Promise.all([turn.meaning, turn.look]).then(([meaning, look]) => {
      turn.seen = look !== null && meaning !== "be_quiet" && meaning !== "not_for_you";
      this.#understood(turn, meaning);
    });
  }

  #lookFor(owner: VoiceOwnerWords): Promise<SeenLook | null> | null {
    const look = this.#options.sight?.look({ owner, before: [...this.#before] });
    return look?.then((found) => (found.kind === "elsewhere" ? null : found)) ?? null;
  }

  #startReply(reads: VoiceNote | null): void {
    this.#endReply();
    this.#someoneSpoke();
    this.#replies += 1;
    this.#firstReplyMs ??= this.#sinceStart();
    const turn = reads === null && this.#latest?.reply === null ? this.#latest : null;
    const byPhone = this.#phoneTalks();
    const reply: Reply = {
      number: this.#replies,
      byPhone,
      reads,
      answersTurn: turn !== null,
      played: settled(),
      finished: settled(),
      text: "",
      soundMs: byPhone ? Number.POSITIVE_INFINITY : 0,
      firstSoundAt: null,
    };
    this.#reply = reply;
    this.#options.phone.send({
      type: "speaking",
      reply: reply.number,
      readsMessageId:
        reads?.kind === "answer" ? (reads.messageId ?? reads.part?.runId ?? null) : null,
      ...(this.#inUse ? { voice: this.#inUse.voice } : {}),
    });
    if (turn) {
      turn.reply = reply;
      turn.answered.resolve();
    }
  }

  #say(text: string): void {
    const reply = this.#reply;
    if (!reply) return;
    reply.text += text;
    if (reply.byPhone) reply.firstSoundAt ??= this.#options.clock.now();
    if (reply.reads === null || reply.byPhone)
      this.#options.phone.send({ type: "saying", reply: reply.number, text });
  }

  #paceOf(reply: Reply): VoiceSpeakingPace {
    return this.#speaking[reply.byPhone ? "phone" : "machine"];
  }

  #heardMs(reply: Reply): number {
    return reply.firstSoundAt === null
      ? 0
      : Math.min(reply.soundMs, this.#options.clock.now() - reply.firstSoundAt);
  }

  #stopReply(): void {
    const reply = this.#reply;
    if (!reply || this.#stopped.has(reply.number)) return;
    this.#options.phone.send({ type: "stop", reply: reply.number });
    this.#soundUntil = 0;
    this.#stopped.set(reply.number, reply);
    const heardMs = this.#heardMs(reply);
    this.#after(`stop:${reply.number}`, this.#options.pace.stopReportMs, () =>
      reply.played.resolve(heardMs),
    );
  }

  #finishReply(text: string, cut: boolean): void {
    const reply = this.#reply;
    if (!reply) return;
    if (cut) this.#stopReply();
    this.#reply = null;
    if (cut) this.#keepHeardPart(reply, text);
    else {
      this.#stopped.delete(reply.number);
      if (Number.isFinite(reply.soundMs))
        this.#paceOf(reply).finished(text, reply.soundMs, this.#options.pace.paceLetters);
      if (!reply.byPhone) this.#options.phone.send({ type: "said", reply: reply.number });
      reply.finished.resolve({ text, cut });
    }
    this.#keepUnasked(reply);
    const turn = this.#latest;
    if (turn?.reply === reply && turn !== this.#open) turn.decided.resolve();
  }

  #endReply(): void {
    const reply = this.#reply;
    if (!reply) return;
    this.#stopReply();
    this.#reply = null;
    this.#keepHeardPart(reply, reply.text);
    this.#keepUnasked(reply);
  }

  #keepHeardPart(reply: Reply, text: string): void {
    const part = reply.reads?.kind === "answer" ? reply.reads.part : undefined;
    const reading = part && this.#readings.get(part.runId);
    reading?.reader.stop(part?.partId);
    void reply.played.promise.then((playedMs) => {
      this.#stopped.delete(reply.number);
      const heard = this.#paceOf(reply).heardPart(text, playedMs);
      reply.finished.resolve({ text: heard, cut: true });
      if (heard === "") return;
      if (reading) {
        reading.heard = heard;
        this.#keepWhereReadingStopped(reading);
      } else if (reply.reads?.kind === "answer" && reply.reads.messageId)
        this.#keepWhereItStopped(reply.reads.messageId, heard);
    });
  }

  #keepWhereReadingStopped(reading: Reading): void {
    const { reader, messageId, heard } = reading;
    if (messageId === null || heard === null || !reader.stoppedInAnswer) return;
    reading.heard = null;
    this.#keepWhereItStopped(messageId, heard);
  }

  #keepUnasked(reply: Reply): void {
    if (reply.reads !== null || reply.answersTurn) return;
    const turnId = this.#newTurnId();
    this.#inOrder("keep", () => this.#keepReply(turnId, reply, 0));
  }

  #keepWhereItStopped(messageId: string, heard: string): void {
    const lastWords = lastSpokenLetters(heard, this.#options.pace.lastWordsLetters);
    this.#inOrder("keep", () => this.#options.transcript.stoppedReading({ messageId, lastWords }));
  }

  async #said(reply: Reply | null): Promise<Said | null> {
    const said = reply ? await reply.finished.promise : null;
    return said && said.text !== "" ? said : null;
  }

  async #keepReply(turnId: string, reply: Reply, throughMs: number): Promise<void> {
    const said = await this.#said(reply);
    if (!said) return;
    const { messageId } = await this.#options.transcript.keepReply({ turnId, ...said });
    this.#kept(throughMs, null, reply, messageId);
  }

  async #keepTurn(turn: Turn, throughMs: number): Promise<void> {
    const phone = await this.#phoneWords(throughMs);
    const words = () => ownerWords(phone, [turn.frontText, turn.handedOver]);
    const meaning = await turn.meaning;
    if (meaning === "not_for_you") {
      await turn.decided.promise;
      this.#kept(throughMs, null, turn.reply, null);
      return;
    }
    const look = turn.look && (await turn.look);
    if (look && meaning !== "be_quiet" && words().text !== "") {
      await this.#keepLook(turn.id, words(), look, throughMs);
      this.#inOrder("keep", async () => {
        await turn.decided.promise;
        if (turn.reply) await this.#keepReply(this.#newTurnId(), turn.reply, 0);
      });
      return;
    }
    await turn.decided.promise;
    const staysHere = meaning === "only_chat" || meaning === "be_quiet";
    if (turn.handedOver === null || staysHere || words().text === "") {
      await this.#keepWords(turn.id, words, turn.reply, throughMs, meaning);
      return;
    }
    const messageId = await this.#ask(turn.id, words(), null, null);
    await turn.answered.promise;
    const said = await this.#said(turn.reply);
    const replyMessageId = said
      ? (await this.#options.transcript.keepReply({ turnId: turn.id, ...said })).messageId
      : null;
    this.#remember(words().text, said?.text ?? null);
    if (messageId) this.#kept(throughMs, messageId, turn.reply, replyMessageId);
  }

  async #keepLook(
    turnId: string,
    owner: VoiceOwnerWords,
    look: SeenLook,
    throughMs: number,
  ): Promise<void> {
    if (look.kind === "act") {
      await this.#ask(turnId, owner, null, throughMs, null, await look.seen);
      this.#remember(owner.text, null);
      return;
    }
    const text = await look.text;
    const { ownerMessageId, replyMessageId } = await this.#options.transcript.keepExchange({
      turnId,
      owner,
      reply: text === null ? null : { text, cut: false },
    });
    this.#kept(throughMs, ownerMessageId, null, null);
    this.#remember(owner.text, null);
    if (text !== null)
      this.#hearFromBrain({
        type: "answered",
        runId: turnId,
        messageId: replyMessageId,
        answer: { outcome: "done", text },
      });
  }

  async #keepLastWords(turn: Turn | null, throughMs: number): Promise<void> {
    const phone = this.#hearing.take(Number.MAX_SAFE_INTEGER);
    await this.#keepWords(
      turn?.id ?? this.#newTurnId(),
      () => ownerWords(phone, [turn?.frontText ?? null]),
      turn?.reply ?? null,
      throughMs,
    );
  }

  async #keepWords(
    turnId: string,
    words: () => VoiceOwnerWords,
    reply: Reply | null,
    throughMs: number,
    meaning?: VoiceTurnMeaning | null,
  ): Promise<void> {
    if (words().text === "") {
      if (reply) await this.#keepReply(turnId, reply, throughMs);
      return;
    }
    const said = await this.#said(reply);
    const whole = await this.#wholeMeaning(words(), said?.text ?? null, meaning);
    if (whole === "not_for_you") {
      this.#kept(throughMs, null, reply, null);
      return;
    }
    if (whole === null || whole === "hand_over")
      await this.#ask(turnId, words(), said?.text ?? null, throughMs, reply);
    else {
      const kept = await this.#options.transcript.keepExchange({
        turnId,
        owner: words(),
        reply: said,
      });
      this.#kept(throughMs, kept.ownerMessageId, reply, kept.replyMessageId);
    }
    this.#remember(words().text, said?.text ?? null);
  }

  #kept(
    throughMs: number,
    ownerMessageId: string | null,
    reply: Reply | null,
    replyMessageId: string | null,
  ): void {
    this.#options.phone.send({
      type: "kept",
      throughMs,
      ownerMessageId,
      reply: reply?.number ?? null,
      replyMessageId,
    });
  }

  #remember(owner: string | null, reply: string | null): void {
    this.#before.push({
      owner,
      reply: reply?.slice(-this.#options.pace.rememberedLetters) ?? null,
    });
    if (this.#before.length > this.#options.pace.rememberedExchanges) this.#before.shift();
  }

  async #wholeMeaning(
    owner: VoiceOwnerWords,
    reply: string | null,
    meaning: VoiceTurnMeaning | null | undefined,
  ): Promise<VoiceTurnMeaning | null> {
    const settled = meaning !== undefined && (meaning !== "only_chat" || reply === null);
    return settled ? meaning : this.#meaningOf(owner, reply);
  }

  async #meaningOf(owner: VoiceOwnerWords, reply: string | null): Promise<VoiceTurnMeaning | null> {
    try {
      return await this.#options.judge.meaning({
        owner,
        reply,
        before: [...this.#before],
        working: [...this.#working.values()],
      });
    } catch (error) {
      this.#options.onFailure("judge", error);
      return null;
    }
  }

  async #ask(
    turnId: string,
    owner: VoiceOwnerWords,
    frontClaimed: string | null,
    keptThroughMs: number | null,
    reply: Reply | null = null,
    seen: string | null = null,
  ): Promise<string | null> {
    try {
      const { messageId, runId } = await this.#options.brain.ask({
        turnId,
        owner,
        frontClaimed,
        seen,
      });
      this.#working.set(runId, owner.text);
      if (keptThroughMs !== null) this.#kept(keptThroughMs, messageId, reply, null);
      return messageId;
    } catch (error) {
      this.#options.onFailure("ask", error);
      this.#front?.answer({ outcome: "failed", text: "" }, null);
      return null;
    }
  }

  async #phoneWords(throughMs: number): Promise<string> {
    if (!this.#ended && !this.#hearing.hasSettled(throughMs)) {
      if (this.#phoneHere) this.#options.phone.send({ type: "settle", throughMs });
      await new Promise<void>((resolve) => {
        const timer = `settle:${throughMs}`;
        const check = () => {
          if (!this.#ended && !this.#hearing.hasSettled(throughMs)) return;
          this.#settleWaits.delete(check);
          this.#cancel(timer);
          resolve();
        };
        this.#settleWaits.add(check);
        this.#after(timer, this.#options.pace.settleMs, () => {
          this.#settleWaits.delete(check);
          resolve();
        });
      });
    }
    return this.#hearing.take(throughMs);
  }

  #checkSettled(): void {
    for (const check of [...this.#settleWaits]) check();
  }

  #hearFromBrain(news: VoiceBrainNews): void {
    if (this.#ended) return;
    if (news.type === "answered" || news.type === "over") this.#working.delete(news.runId);
    if (news.type === "over") return;
    if (news.type === "answered" && news.answer.text !== "") this.#remember(null, news.answer.text);
    if (this.#quiet && news.type !== "asks") return;
    if (this.#frontReady && this.#phoneHere && !this.#quiet) this.#tellFront(news);
    else if (news.type !== "doing" && news.type !== "writing") this.#heldNews.push(news);
  }

  #tellHeldNews(): void {
    if (!this.#frontReady || !this.#phoneHere || this.#quiet) return;
    for (const news of this.#heldNews.splice(0)) this.#tellFront(news);
  }

  #tellFront(news: VoiceBrainNews): void {
    if (news.type === "over") return;
    if (news.type === "writing") this.#readWriting(news);
    else if (news.type === "answered") this.#readAnswered(news);
    else if (news.type === "doing") this.#front?.progress(news.text);
    else if (!this.#asked.has(news.approvalId)) {
      this.#asked.add(news.approvalId);
      this.#front?.asksOwner(news.title);
    }
  }

  #readWriting({ runId, partId, soFar }: Extract<VoiceBrainNews, { type: "writing" }>): void {
    let reading = this.#readings.get(runId);
    if (!reading) {
      const reader = new VoiceAnswerReader(this.#options.words.restIsWritten);
      reading = { reader, messageId: null, heard: null };
      this.#readings.set(runId, reading);
    }
    const text = reading.reader.writing(partId, soFar);
    if (text !== "")
      this.#front?.readOn({ part: { runId, partId }, messageId: null, text, last: false });
  }

  #readAnswered({ runId, messageId, answer }: Extract<VoiceBrainNews, { type: "answered" }>): void {
    const reading = this.#readings.get(runId);
    if (!reading?.reader.begun || answer.outcome !== "done") {
      this.#front?.answer(answer, messageId);
      return;
    }
    const { partId, text } = reading.reader.written(answer.text);
    reading.messageId = messageId;
    this.#keepWhereReadingStopped(reading);
    if (!reading.reader.stoppedInAnswer)
      this.#front?.readOn({ part: { runId, partId }, messageId, text, last: true });
  }

  #someoneSpoke(): void {
    this.#after("quiet", this.#options.pace.quietMs, () => this.end("quiet"));
  }

  #after(name: string, milliseconds: number, run: () => void): void {
    this.#cancel(name);
    if (this.#ended) return;
    this.#timers.set(
      name,
      this.#options.clock.after(milliseconds, () => {
        this.#timers.delete(name);
        run();
      }),
    );
  }

  #cancel(name: string): void {
    this.#timers.get(name)?.();
    this.#timers.delete(name);
  }

  #inOrder(stage: VoiceCallFailureStage, work: () => Promise<void>): void {
    this.#line = this.#line.then(work).catch((error) => this.#options.onFailure(stage, error));
  }
}
