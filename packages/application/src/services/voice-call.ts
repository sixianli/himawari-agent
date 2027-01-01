import type {
  VoiceBrainNews,
  VoiceBrainPort,
  VoiceCallEndReason,
  VoiceCallNow,
  VoiceCallReport,
  VoiceCallState,
  VoiceClock,
  VoiceEarPort,
  VoiceHeardAloud,
  VoicePhone,
  VoicePhoneMessage,
  VoiceReadingPort,
  VoiceSentence,
} from "../ports/voice-call.js";
import { VoiceAnswerReader } from "./voice-answer-reader.js";
import {
  lastSpokenLetters,
  middleOf,
  sameSpokenLetters,
  spokenLetters,
  type VoiceHeardPiece,
  VoicePhoneHearing,
  VoiceSpeakingPace,
} from "./voice-hearing.js";
import { VoiceOwnHearing, type VoiceOwnHearingPace } from "./voice-own-hearing.js";
import { plainSpokenText } from "./voice-spoken-text.js";

export const VOICE_MIC_RATE = 16_000;
const BYTES_PER_SAMPLE = 2;
const MIC_BYTES_PER_MS = (VOICE_MIC_RATE * BYTES_PER_SAMPLE) / 1000;

export interface VoiceCallPace {
  readonly askAheadMs: number;
  readonly pauseMs: number;
  readonly speakingWithoutWordsMs: number;
  readonly lastWordsMs: number;
  readonly moreMs: number;
  readonly stopReportMs: number;
  readonly longestPerLetterMs: number;
  readonly playedReportMs: number;
  readonly resultComingMs: number;
  readonly quietMs: number;
  readonly called: { readonly quietMs: number; readonly nothingSaidMs: number };
  readonly phoneGoneMs: number;
  readonly millisecondsPerLetter: number;
  readonly paceLetters: number;
  readonly lastWordsLetters: number;
  readonly own: VoiceOwnHearingPace;
}

export interface VoiceCallWords {
  readonly restIsWritten: string;
  readonly tryingAgain: string;
  readonly failed: string;
  readonly notKept: string;
  readonly firstLook: string;
  readonly asksOwner: (title: string) => string;
  readonly asksOwnerAloud: string;
  readonly answerIsWritten: string;
}

export type VoiceCallFailureStage = "ask" | "keep" | "hear";

export interface VoiceCallOptions {
  readonly id: string;
  readonly pace: VoiceCallPace;
  readonly phone: VoicePhone;
  readonly brain: VoiceBrainPort;
  readonly words: VoiceCallWords;
  readonly reading: VoiceReadingPort;
  readonly clock: VoiceClock;
  readonly ear?: VoiceEarPort | undefined;
  readonly sees?: boolean;
  readonly onFailure: (stage: VoiceCallFailureStage, error: unknown) => void;
  readonly onEnded?: (reason: VoiceCallEndReason) => void;
  readonly onReport?: ((report: VoiceCallReport) => void) | undefined;
}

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

interface Round {
  readonly runId: string;
  readonly reader: VoiceAnswerReader;
  readonly place: number;
  running: boolean;
  started: boolean;
  doing: string | null;
  spokeSinceStep: boolean;
  stepsOver: boolean;
  aboutToTell: boolean;
  spoke: boolean;
  takenBack: boolean;
  waitedFrom: number | null;
  messageId: string | null;
  heardUntil: string | null;
}

interface Passage {
  readonly round: Round | null;
  readonly partId: string | null;
  readonly after: readonly Round[];
  text: string;
  last: boolean;
}

interface Reply {
  readonly number: number;
  readonly round: Round | null;
  readonly partId: string | null;
  readonly played: Settled<number>;
  text: string;
  written: boolean;
  firstSaidAt: number;
}

type Approval = Extract<VoiceBrainNews, { type: "asks" }>["approvals"][number];

const KEPT_WHILE_AWAY: ReadonlySet<VoicePhoneMessage["type"]> = new Set([
  "speaking",
  "saying",
  "said",
  "stop",
  "kept",
  "view",
]);

function owesFirstWord({ running, doing, reader }: Round): boolean {
  return running && doing === null && !reader.begun;
}

function seconds(milliseconds: number): number {
  return Math.round(milliseconds / 100) / 10;
}

export class VoiceCall {
  readonly #options: VoiceCallOptions;
  readonly #hearing = new VoicePhoneHearing();
  readonly #own: VoiceOwnHearing;
  readonly #speaking: VoiceSpeakingPace;
  readonly #startedAt: number;
  readonly #timers = new Map<string, () => void>();
  readonly #rounds = new Map<string, Round>();
  readonly #toRead: Passage[] = [];
  readonly #stopped = new Map<number, Reply>();
  readonly #askedAbout = new Set<string>();
  readonly #urges = new Map<string, string>();
  readonly #untold: VoicePhoneMessage[] = [];
  readonly #answerWaitsMs: number[] = [];
  #lastAsked: { readonly runId: string; readonly wordsAt: number } | null = null;
  #hungUpAfterMs: number | null = null;
  readonly #finished = settled<VoiceCallEndReason>();
  #approvals: readonly Approval[] = [];
  #phoneHere = true;
  #live = false;
  #told = "";
  #ended = false;
  #called = false;
  #aloud: VoiceHeardAloud | null = null;
  #lastSpokeAt = 0;
  #voiceAt = Number.NEGATIVE_INFINITY;
  #micMs = 0;
  #words = "";
  #wordsAt = 0;
  #ahead: VoiceSentence | null = null;
  #settleThroughMs = -1;
  #pausedAtMs: number | null = null;
  #reply: Reply | null = null;
  #sentences = 0;
  #replies = 0;
  #line: Promise<void> = Promise.resolve();
  #stopBrain: () => void = () => undefined;
  #firstWordsMs: number | null = null;
  #phoneSpokeMs = 0;

  constructor(options: VoiceCallOptions) {
    this.#options = options;
    this.#startedAt = options.clock.now();
    this.#speaking = new VoiceSpeakingPace(options.pace.millisecondsPerLetter);
    this.#own = new VoiceOwnHearing({
      ear: options.ear ?? null,
      bytesPerMs: MIC_BYTES_PER_MS,
      pace: options.pace.own,
      clock: options.clock,
      himawariSpeaks: () => this.#reply !== null,
      onPiece: (piece) => {
        if (!this.#ended) this.#showHeard(piece);
        this.#heard(piece);
      },
      onSpeaking: () => this.#ownerStillSpeaks(),
      onWritten: () => this.#finishWhenWritten(),
      onFailure: (error) => options.onFailure("hear", error),
    });
  }

  get finished(): Promise<VoiceCallEndReason> {
    return this.#finished.promise;
  }

  start(): void {
    this.#stopBrain = this.#options.brain.listen((news) => this.#hearFromBrain(news));
    this.#live = true;
    this.#tellNow();
    this.#someoneSpoke();
  }

  micAt(milliseconds: number): void {
    this.#micMs = milliseconds;
  }

  micSound(sound: Uint8Array): void {
    if (this.#ended) return;
    this.#micMs += sound.byteLength / MIC_BYTES_PER_MS;
    this.#own.sound(sound, this.#micMs);
  }

  phoneListens(listens: boolean): void {
    this.#own.phoneListens(listens);
  }

  phoneHeard(piece: VoiceHeardPiece): void {
    if (this.#ended) return;
    if (this.#own.phoneHeard(piece)) this.#heard(piece);
  }

  phoneStopped(reply: number, playedMs: number): void {
    const stopped = this.#stopped.get(reply);
    if (stopped) this.#phoneSpokeMs += playedMs;
    stopped?.played.resolve(playedMs);
  }

  phonePlayed(reply: number, playedMs: number): void {
    const playing = this.#reply;
    if (this.#ended || playing?.number !== reply || !playing.written) return;
    this.#phoneSpokeMs += playedMs;
    this.#speaking.finished(playing.text, playedMs, this.#options.pace.paceLetters);
    this.#someoneSpoke();
    this.#finishReply();
  }

  phoneCalledByName(aloud: VoiceHeardAloud | null): void {
    if (this.#ended) return;
    const first = !this.#called;
    this.#called = true;
    this.#aloud = aloud;
    if (first) this.#waitForQuiet();
  }

  phoneShowsForTheFirstTime(): void {
    if (!this.#ended) this.#say(this.#options.words.firstLook);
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
    this.#told = "";
    this.#tellNow();
    for (const message of this.#untold.splice(0)) phone.send(message);
  }

  phoneHungUp(reason: "owner" | "microphone"): void {
    this.#over(reason, "phone");
  }

  end(reason: VoiceCallEndReason): void {
    this.#over(reason, "server");
  }

  #over(reason: VoiceCallEndReason, from: "phone" | "server" | "himawari"): void {
    if (this.#ended) return;
    this.#cutReply();
    this.#ended = true;
    for (const cancel of this.#timers.values()) cancel();
    this.#timers.clear();
    for (const reply of this.#stopped.values()) reply.played.resolve(this.#playedSoFar(reply));
    this.#stopBrain();
    this.#options.brain.dropAhead();
    const lastHeard = this.#lastHeard();
    this.#inOrder("ask", async () => {
      await lastHeard;
      const text = this.#hearing.take(Number.MAX_SAFE_INTEGER);
      if (from !== "himawari" && spokenLetters(text) > 0)
        await this.#options.brain.ask(this.#sentence(text)).kept;
    });
    const goodbye = () => this.#options.phone.send({ type: "ended", reason });
    if (from !== "phone") goodbye();
    this.#options.onEnded?.(reason);
    const endedMs = this.#sinceStart();
    void lastHeard.then(() => this.#options.onReport?.(this.#report(reason, endedMs)));
    void this.#everythingKept().then(() => {
      if (from === "phone") goodbye();
      this.#finished.resolve(reason);
    });
  }

  #hangUp(): void {
    if (this.#lastAsked)
      this.#hungUpAfterMs = Math.round(this.#options.clock.now() - this.#lastAsked.wordsAt);
    this.#over("owner", "himawari");
  }

  #sinceStart(): number {
    return Math.round(this.#options.clock.now() - this.#startedAt);
  }

  async #lastHeard(): Promise<void> {
    const { clock, pace } = this.#options;
    const waited = settled<void>();
    const cancel = clock.after(pace.lastWordsMs, () => waited.resolve());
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
      sentences: this.#sentences,
      replies: this.#replies,
      answerWaitsMs: [...this.#answerWaitsMs],
      hungUpAfterMs: this.#hungUpAfterMs,
      phoneSpokeSeconds: seconds(this.#phoneSpokeMs),
    };
  }

  async #everythingKept(): Promise<void> {
    for (let line = this.#line; ; line = this.#line) {
      await line;
      if (line === this.#line) return;
    }
  }

  #now(): VoiceCallNow {
    if (this.#reply) return { now: "speaking" };
    const running = [...this.#rounds.values()].filter((round) => round.running);
    const working = running.some(({ doing }) => doing !== null);
    if (running.some(({ doing, started }) => doing === null && (started || !working)))
      return { now: "thinking" };
    const approval = this.#approvals.at(-1);
    if (approval) return { now: "asking", about: approval.title };
    const about = running.findLast(({ doing }) => doing !== null)?.doing ?? null;
    return about === null ? { now: "listening" } : { now: "working", about };
  }

  #tellNow(): void {
    if (this.#ended || !this.#phoneHere) return;
    const state: VoiceCallState = this.#live ? "live" : "connecting";
    const sees = this.#options.sees ? ({ sees: true } as const) : {};
    const message = { type: "state", state, ...sees, ...this.#now() } as const;
    const told = JSON.stringify(message);
    if (told === this.#told) return;
    this.#told = told;
    this.#options.phone.send(message);
  }

  #tell(message: VoicePhoneMessage): void {
    if (this.#phoneHere) this.#options.phone.send(message);
    else if (KEPT_WHILE_AWAY.has(message.type)) this.#untold.push(message);
  }

  #showHeard({ fromMs, toMs, text, final }: VoiceHeardPiece): void {
    const from = Math.max(0, Math.round(fromMs));
    this.#tell({ type: "heard", from, to: Math.round(toMs), text, final });
  }

  #heard(piece: VoiceHeardPiece): void {
    this.#hearing.hear(piece);
    if (this.#ended) return;
    if (piece.text.trim() !== "") {
      this.#firstWordsMs ??= this.#sinceStart();
      this.#someoneSpoke();
    }
    const words = this.#hearing.waiting();
    if (sameSpokenLetters(words, this.#words)) return;
    this.#words = words;
    const askedAhead = this.#ahead !== null;
    this.#dropAhead();
    const sameSpeech = piece.final && middleOf(piece) <= this.#settleThroughMs;
    if (sameSpeech && spokenLetters(words) > 0 && this.#pausing()) {
      if (askedAhead) this.#askAhead();
      return;
    }
    if (spokenLetters(words) === 0) {
      this.#cancel("ahead");
      this.#cancel("pause");
      this.#pausedAtMs = null;
      this.#next();
      return;
    }
    this.#cutReply();
    this.#wordsAt = this.#options.clock.now();
    this.#waitForPause();
  }

  #ownerStillSpeaks(): void {
    this.#voiceAt = this.#options.clock.now();
    if (this.#words === "" || !this.#timers.has("pause")) return;
    if (this.#options.clock.now() - this.#wordsAt < this.#options.pace.speakingWithoutWordsMs)
      this.#waitForPause();
  }

  #waitForPause(): void {
    const { askAheadMs, pauseMs } = this.#options.pace;
    if (!this.#ahead) this.#after("ahead", askAheadMs, () => this.#askAhead());
    this.#pausedAtMs = null;
    this.#after("pause", pauseMs, () => {
      this.#pausedAtMs = this.#micMs;
      this.#finishWhenWritten();
    });
  }

  #pausing(): boolean {
    return this.#timers.has("pause") || this.#pausedAtMs !== null;
  }

  #finishWhenWritten(): void {
    const pausedAtMs = this.#pausedAtMs;
    if (this.#ended || pausedAtMs === null || this.#own.stillWriting(pausedAtMs)) return;
    this.#pausedAtMs = null;
    this.#ownerFinished(pausedAtMs);
  }

  #askAhead(): void {
    this.#ahead = this.#sentence(this.#words);
    this.#options.brain.askAhead(this.#ahead);
    if (this.#settleThroughMs >= this.#micMs) return;
    this.#settleThroughMs = this.#micMs;
    this.#tell({ type: "settle", throughMs: Math.round(this.#micMs) });
  }

  #dropAhead(): void {
    if (!this.#ahead) return;
    this.#ahead = null;
    this.#options.brain.dropAhead();
  }

  #sentence(text: string): VoiceSentence {
    return {
      turnId: `${this.#options.id}:${this.#sentences + 1}`,
      text,
      ...(this.#aloud === null ? {} : { aloud: this.#aloud }),
    };
  }

  #ownerFinished(pausedAtMs: number): void {
    const sentence = this.#sentence(this.#words);
    const throughMs = Math.round(pausedAtMs);
    this.#ahead = null;
    this.#words = "";
    this.#hearing.take(pausedAtMs);
    this.#sentences += 1;
    const { runId, kept } = this.#options.brain.ask(sentence);
    const round = this.#round(runId, sentence.aloud !== undefined);
    round.waitedFrom = this.#wordsAt;
    this.#lastAsked = { runId, wordsAt: this.#wordsAt };
    this.#tellNow();
    this.#inOrder("ask", async () => {
      try {
        const { messageId } = await kept;
        this.#tell({
          type: "kept",
          throughMs,
          ownerMessageId: messageId,
          reply: null,
          replyMessageId: null,
        });
      } catch (error) {
        round.running = false;
        this.#say(this.#options.words.notKept);
        throw error;
      }
    });
    this.#next();
  }

  #round(runId: string, aloud = this.#aloud !== null): Round {
    const known = this.#rounds.get(runId);
    if (known) return known;
    const round: Round = {
      runId,
      reader: new VoiceAnswerReader(
        this.#options.words.restIsWritten,
        aloud ? this.#options.words.answerIsWritten : null,
      ),
      place: this.#rounds.size,
      running: true,
      started: false,
      doing: null,
      spokeSinceStep: false,
      stepsOver: false,
      aboutToTell: false,
      spoke: false,
      takenBack: false,
      waitedFrom: null,
      messageId: null,
      heardUntil: null,
    };
    this.#rounds.set(runId, round);
    return round;
  }

  #hearFromBrain(news: VoiceBrainNews): void {
    if (this.#ended) return;
    switch (news.type) {
      case "started":
        this.#round(news.runId).started = true;
        break;
      case "writing":
        this.#readWriting(news);
        break;
      case "doing": {
        const round = this.#round(news.runId);
        round.doing = news.what;
        round.spokeSinceStep = false;
        if (this.#reply?.round === round && !this.#reply.written) this.#written(this.#reply);
        break;
      }
      case "steps":
        this.#stepped(this.#round(news.runId), news.allOver);
        break;
      case "urges":
        this.#takeBackUrgesOf(news.jobRunId);
        this.#urges.set(news.runId, news.jobRunId);
        break;
      case "takes_back":
        this.#takeBack(news.runId);
        break;
      case "trying_again":
        this.#tellsLater(this.#round(news.runId));
        if (!this.#round(news.runId).reader.begun) this.#say(this.#options.words.tryingAgain);
        break;
      case "answered":
        this.#readAnswered(news);
        break;
      case "over":
        this.#round(news.runId).running = false;
        this.#next();
        break;
      case "asks":
        this.#askOwner(news.approvals);
        break;
      case "stops_looking":
        this.#tell({ type: "view", state: "close" });
        break;
      case "sent_away":
        if (this.#lastAsked?.runId !== news.runId || this.#words !== "") break;
        this.#options.brain.leaves(news.runId);
        this.#hangUp();
        return;
      case "hangs_up":
        this.#hangUp();
        return;
    }
    this.#tellNow();
  }

  #readWriting(news: Extract<VoiceBrainNews, { type: "writing" }>): void {
    const { runId, partId, soFar, over } = news;
    const round = this.#round(runId);
    if (round.takenBack) return;
    const text = round.reader.writing(partId, soFar, over);
    if (text === "") return;
    this.#cancel(`tells:${runId}`);
    round.aboutToTell = true;
    round.spokeSinceStep = true;
    this.#readOn({ round, partId, text, last: false });
  }

  #readAnswered({ runId, messageId, answer }: Extract<VoiceBrainNews, { type: "answered" }>): void {
    const round = this.#round(runId);
    round.running = false;
    round.messageId = messageId;
    if (answer.outcome === "stopped" || round.takenBack) return;
    this.#takeBackUrgesOf(runId);
    const words = answer.text === "" ? this.#options.words.failed : answer.text;
    const { partId, text } = round.reader.written(words);
    this.#keepWhereReadingStopped(round);
    if (!round.reader.stoppedInAnswer) this.#readOn({ round, partId, text, last: true });
  }

  #stepped(round: Round, stepsOver: boolean): void {
    if (round.stepsOver === stepsOver) return;
    round.stepsOver = stepsOver;
    if (!stepsOver) {
      this.#tellsLater(round);
      return;
    }
    round.aboutToTell = true;
    this.#after(`tells:${round.runId}`, this.#options.pace.resultComingMs, () =>
      this.#tellsLater(round),
    );
  }

  #tellsLater(round: Round): void {
    this.#cancel(`tells:${round.runId}`);
    round.aboutToTell = false;
    this.#next();
  }

  #takeBackUrgesOf(jobRunId: string): void {
    for (const [runId, about] of this.#urges) if (about === jobRunId) this.#takeBack(runId);
  }

  #takeBack(runId: string): void {
    const round = this.#rounds.get(runId);
    if (!round || round.spoke) return;
    round.takenBack = true;
    round.running = false;
    const others = this.#toRead.filter((passage) => passage.round !== round);
    this.#toRead.splice(0, this.#toRead.length, ...others);
    this.#next();
  }

  #isUrgedBy(job: Round | null, round: Round | null): boolean {
    return job !== null && round !== null && this.#urges.get(round.runId) === job.runId;
  }

  #askOwner(approvals: readonly Approval[]): void {
    this.#approvals = approvals;
    for (const { approvalId, runId, title } of approvals) {
      if (this.#askedAbout.has(approvalId)) continue;
      this.#askedAbout.add(approvalId);
      if (this.#rounds.get(runId)?.spokeSinceStep) continue;
      const { asksOwner, asksOwnerAloud } = this.#options.words;
      this.#say(this.#aloud === null ? asksOwner(title) : asksOwnerAloud);
    }
  }

  #say(words: string): void {
    this.#toRead.push({
      round: null,
      partId: null,
      text: plainSpokenText(words),
      last: true,
      after: [],
    });
    this.#next();
  }

  #readOn(passage: Omit<Passage, "after">): void {
    const { round, partId, text, last } = passage;
    const same = (other: Pick<Passage, "round" | "partId">) =>
      other.round === round && other.partId === partId;
    const waiting = this.#toRead.at(-1);
    if (waiting && !waiting.last && same(waiting)) {
      waiting.text += text;
      waiting.last = last;
      return;
    }
    const reply = this.#reply;
    if (reply && !reply.written && same(reply)) {
      this.#sayMore(reply, text, last);
      return;
    }
    if (text === "") return;
    if (reply && !reply.written && !this.#isUrgedBy(reply.round, round)) this.#written(reply);
    const after = [...this.#rounds.values()].filter(
      (other) =>
        round &&
        other.place > round.place &&
        other.started &&
        owesFirstWord(other) &&
        !this.#isUrgedBy(round, other),
    );
    this.#toRead.push({ ...passage, after });
    this.#next();
  }

  #next(): void {
    const passage = this.#ended || this.#reply || this.#words !== "" ? null : this.#nextPassage();
    if (passage) {
      this.#toRead.splice(this.#toRead.indexOf(passage), 1);
      this.#startReply(passage);
    }
    this.#tellNow();
  }

  #nextPassage(): Passage | null {
    const saysItsOwnFirst = (other: Round) =>
      owesFirstWord(other) || this.#toRead.some(({ round }) => round === other);
    return (
      this.#toRead.find(
        ({ round, after }) => !after.some(saysItsOwnFirst) && !this.#jobTellsFirst(round),
      ) ?? null
    );
  }

  #jobTellsFirst(round: Round | null): boolean {
    const job = round && !round.spoke && this.#rounds.get(this.#urges.get(round.runId) ?? "");
    if (!job) return false;
    return (job.running && job.aboutToTell) || this.#toRead.some((other) => other.round === job);
  }

  #startReply({ round, partId, text, last }: Passage): void {
    const now = this.#options.clock.now();
    this.#replies += 1;
    this.#someoneSpoke();
    const reply: Reply = {
      number: this.#replies,
      round,
      partId,
      played: settled(),
      text: "",
      written: false,
      firstSaidAt: now,
    };
    this.#reply = reply;
    if (round && round.waitedFrom !== null) this.#answerWaitsMs.push(now - round.waitedFrom);
    if (round) {
      round.waitedFrom = null;
      round.spoke = true;
      this.#options.brain.speaks(round.runId);
    }
    this.#tell({
      type: "speaking",
      reply: reply.number,
      readsMessageId: round ? (round.messageId ?? round.runId) : null,
      voice: "phone",
    });
    this.#sayMore(reply, text, last);
  }

  #sayMore(reply: Reply, text: string, last: boolean): void {
    if (text !== "") {
      reply.text += text;
      this.#tell({ type: "saying", reply: reply.number, text });
    }
    if (last) this.#written(reply);
    else this.#after("more", this.#options.pace.moreMs, () => this.#written(reply));
  }

  #written(reply: Reply): void {
    const { longestPerLetterMs, playedReportMs } = this.#options.pace;
    this.#cancel("more");
    reply.written = true;
    this.#tell({ type: "said", reply: reply.number });
    this.#after("played", spokenLetters(reply.text) * longestPerLetterMs + playedReportMs, () =>
      this.#finishReply(),
    );
  }

  #finishReply(): void {
    this.#cancel("played");
    this.#reply = null;
    this.#next();
  }

  #playedSoFar(reply: Reply): number {
    return this.#options.clock.now() - reply.firstSaidAt;
  }

  #cutReply(): void {
    const reply = this.#reply;
    if (!reply) return;
    this.#reply = null;
    this.#cancel("more");
    this.#cancel("played");
    this.#tell({ type: "stop", reply: reply.number });
    this.#stopped.set(reply.number, reply);
    const { round, partId } = reply;
    if (round) {
      round.reader.stop(partId ?? undefined);
      const others = this.#toRead.filter(
        (passage) => passage.round !== round || passage.partId !== partId,
      );
      this.#toRead.splice(0, this.#toRead.length, ...others);
    }
    const playedSoFar = this.#playedSoFar(reply);
    this.#after(`stop:${reply.number}`, this.#options.pace.stopReportMs, () =>
      reply.played.resolve(playedSoFar),
    );
    void reply.played.promise.then((playedMs) => {
      this.#cancel(`stop:${reply.number}`);
      this.#stopped.delete(reply.number);
      const heard = this.#speaking.heardPart(reply.text, playedMs);
      if (!round || heard === "") return;
      round.heardUntil = heard;
      this.#keepWhereReadingStopped(round);
    });
    this.#tellNow();
  }

  #keepWhereReadingStopped(round: Round): void {
    const { messageId, heardUntil, reader } = round;
    if (messageId === null || heardUntil === null || !reader.stoppedInAnswer) return;
    round.heardUntil = null;
    const lastWords = lastSpokenLetters(heardUntil, this.#options.pace.lastWordsLetters);
    this.#inOrder("keep", () => this.#options.reading.stoppedReading({ messageId, lastWords }));
  }

  #someoneSpoke(): void {
    this.#lastSpokeAt = this.#options.clock.now();
    this.#waitForQuiet();
  }

  #waitForQuiet(longest = this.#quietAllowed()): void {
    const { called, quietMs } = this.#options.pace;
    const left = this.#lastSpokeAt + longest - this.#options.clock.now();
    this.#after("quiet", Math.max(0, left), () => {
      if (longest < quietMs && this.#owesWords())
        this.#waitForQuiet(Math.min(quietMs, longest + called.quietMs));
      else this.end("quiet");
    });
  }

  #quietAllowed(): number {
    const { called, quietMs } = this.#options.pace;
    if (!this.#called) return quietMs;
    return this.#firstWordsMs === null ? called.nothingSaidMs : called.quietMs;
  }

  #owesWords(): boolean {
    const { clock, pace } = this.#options;
    const voiceWithoutWords =
      this.#firstWordsMs === null && clock.now() - this.#voiceAt < pace.called.nothingSaidMs;
    return (
      voiceWithoutWords ||
      this.#words !== "" ||
      this.#reply !== null ||
      this.#toRead.length > 0 ||
      [...this.#rounds.values()].some(({ running }) => running)
    );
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
