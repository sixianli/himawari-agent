import {
  renderPrompt,
  VOICE_FRONT_SOUL,
  VOICE_STAND_IN,
  VOICE_STAND_IN_MARKS,
} from "@himawari-agent/prompt-catalog";
import type { PhoneTalkMessage, PhoneTalkModelPort } from "../ports/phone-call.js";
import type {
  VoiceAnswerPart,
  VoiceAnswerPiece,
  VoiceBrainAnswer,
  VoiceClaimJudgePort,
  VoiceClock,
  VoiceFront,
  VoiceFrontEvent,
  VoiceFrontGoneReason,
  VoiceFrontHandlers,
  VoiceFrontPort,
  VoiceNote,
  VoiceSaid,
} from "../ports/voice-call.js";
import { spokenLetters } from "./voice-hearing.js";
import { spokenAnswer, type VoiceSpokenWords } from "./voice-spoken-text.js";

export interface VoiceStandInPace {
  readonly pauseMs: number;
  readonly speakingWithoutWordsMs: number;
  readonly quietBeforeSwapMs: number;
  readonly longestPerLetterMs: number;
  readonly playedReportMs: number;
  readonly checkMs: number;
  readonly moreMs: number;
}

export interface VoiceStandInWords extends VoiceSpokenWords {
  asksOwner(title: string): string;
}

export interface VoiceStandInOptions {
  readonly callId: string;
  readonly talk: PhoneTalkModelPort;
  readonly soul: () => string | undefined;
  readonly check: VoiceClaimJudgePort;
  readonly machines: VoiceFrontPort | VoiceFrontGoneReason;
  readonly handlers: VoiceFrontHandlers;
  readonly pace: VoiceStandInPace;
  readonly words: VoiceStandInWords;
  readonly clock: VoiceClock;
  readonly onFailure: (error: unknown) => void;
}

interface StandInReply {
  readonly reads: VoiceNote | null;
  readonly writing: AbortController | null;
  readonly mark: string;
  remembered: VoiceSaid | null;
  said: string;
  written: boolean;
}

interface Turn {
  readonly writing: AbortController;
  readonly saidBefore: number;
}

interface Thinking {
  readonly asked: string;
  readonly writing: AbortController;
}

interface ToRead {
  readonly note: VoiceNote;
  text: string;
  last: boolean;
}

type Machine = "none" | "starting" | "connected" | "beginning" | "ready" | "talking";

const RESULT_MARK = "（结果）";
const CUT_MARK = "……（说到一半被打断）";
const PLACEHOLDER_OPENS = "[";

function reads(note: VoiceNote | null, part: VoiceAnswerPart): boolean {
  return (
    note?.kind === "answer" && note.part?.runId === part.runId && note.part.partId === part.partId
  );
}

function beforeAnyResult(text: string): string {
  const [own = ""] = text.split(RESULT_MARK, 1);
  const opening = Array.from({ length: RESULT_MARK.length - 1 }, (_, dropped) =>
    RESULT_MARK.slice(0, RESULT_MARK.length - 1 - dropped),
  ).find((start) => own.endsWith(start));
  return own.slice(0, own.length - (opening?.length ?? 0)).trim();
}

export function readStandInWords(output: string): {
  readonly handsOver: boolean;
  readonly staysQuiet: boolean;
  readonly words: string;
} {
  const text = output.trimStart();
  const { handsOver, chats, staysQuiet } = VOICE_STAND_IN_MARKS;
  if (text.startsWith(handsOver))
    return {
      handsOver: true,
      staysQuiet: false,
      words: beforeAnyResult(text.slice(handsOver.length)),
    };
  if (text.startsWith(chats))
    return {
      handsOver: false,
      staysQuiet: false,
      words: beforeAnyResult(text.slice(chats.length)),
    };
  if (text.startsWith(staysQuiet)) return { handsOver: false, staysQuiet: true, words: "" };
  const markStillComing = [handsOver, chats, staysQuiet].some((mark) => mark.startsWith(text));
  return { handsOver: !markStillComing, staysQuiet: false, words: "" };
}

function withoutMark({ role, text }: VoiceSaid): VoiceSaid {
  const mark = Object.values(VOICE_STAND_IN_MARKS).find((known) => text.startsWith(known)) ?? "";
  return { role, text: role === "owner" ? text : text.slice(mark.length) };
}

export function voiceSoul(soul: string): string {
  return renderPrompt(VOICE_FRONT_SOUL, { soul: soul.replace(/\n+/gu, " ") });
}

export function standInRequest(
  said: readonly VoiceSaid[],
  soul: string | undefined,
): {
  readonly system: string;
  readonly messages: readonly PhoneTalkMessage[];
} {
  return {
    system: soul === undefined ? VOICE_STAND_IN.text : `${VOICE_STAND_IN.text}\n${voiceSoul(soul)}`,
    messages: said.flatMap(({ role, text }): PhoneTalkMessage[] => {
      if (role === "owner") return [{ role: "user", content: text }];
      if (!text.startsWith(RESULT_MARK)) return [{ role: "assistant", content: text }];
      return [
        { role: "user", content: text },
        { role: "assistant", content: VOICE_STAND_IN_MARKS.staysQuiet },
      ];
    }),
  };
}

export class VoiceStandIn implements VoiceFront {
  readonly #options: VoiceStandInOptions;
  readonly #said: VoiceSaid[] = [];
  readonly #toRead: ToRead[] = [];
  readonly #timers = new Map<string, () => void>();
  #front: VoiceFront | null = null;
  #machine: Machine = "none";
  #machineKnows = 0;
  #machineMaySpeak = false;
  #machineReplyDropped = false;
  #waiting = "";
  #wordsAt = 0;
  #pausing = false;
  #thinking: Thinking | null = null;
  #turn: Turn | null = null;
  #reply: StandInReply | null = null;
  #soul: { readonly text: string | undefined } | null = null;
  #closed = false;

  constructor(options: VoiceStandInOptions) {
    this.#options = options;
  }

  start(): void {
    if (this.#closed) return;
    const { callId, machines, handlers } = this.#options;
    const none = typeof machines === "string" ? machines : null;
    handlers.onEvent({ type: "voice", voice: "phone", why: none });
    handlers.onReady();
    if (this.#closed || typeof machines === "string") return;
    this.#machine = "starting";
    this.#front = machines.open(callId, {
      onConnected: () => {
        if (this.#machine !== "starting") return;
        this.#machine = "connected";
        this.#restSoon();
      },
      onReady: () => {
        if (this.#machine !== "beginning") return;
        this.#machine = "ready";
        this.#restSoon();
      },
      onSound: (sound) => {
        if (this.#machineMaySpeak && !this.#machineReplyDropped) handlers.onSound(sound);
      },
      onEvent: (event) => this.#fromMachine(event),
      onGone: (reason) => this.machineGone(reason),
    });
  }

  machineGone(reason: VoiceFrontGoneReason): void {
    if (this.#closed || this.#machine === "none") return;
    this.#front?.close();
    this.#front = null;
    this.#machine = "none";
    this.#machineMaySpeak = false;
    this.#machineReplyDropped = false;
    this.#waiting = "";
    this.#options.handlers.onEvent({ type: "voice", voice: "phone", why: reason });
  }

  begin(): void {}

  hear(sound: Uint8Array): void {
    this.#front?.hear(this.#machine === "talking" ? sound : new Uint8Array(sound.byteLength));
  }

  phoneWords(text: string): void {
    if (this.#closed || this.#machine === "talking") return;
    const words = text.trim();
    if (words === this.#waiting) return;
    this.#waiting = words;
    this.#thinking?.writing.abort();
    this.#thinking = null;
    this.#cancel("rest");
    if (words === "") {
      this.#pausing = false;
      this.#cancel("pause");
      this.#next();
      return;
    }
    this.#options.handlers.onEvent({ type: "hearing" });
    this.#cutReply();
    this.#wordsAt = this.#options.clock.now();
    this.#thinkAfterPause(words);
  }

  ownerStillSpeaks(): void {
    if (!this.#pausing) return;
    const { clock, pace } = this.#options;
    if (clock.now() - this.#wordsAt < pace.speakingWithoutWordsMs)
      this.#thinkAfterPause(this.#waiting);
  }

  #thinkAfterPause(words: string): void {
    this.#pausing = true;
    this.#after("pause", this.#options.pace.pauseMs, () => {
      this.#pausing = false;
      void this.#think(words);
    });
  }

  phonePlayed(): void {
    if (this.#reply?.written) this.#finishReply();
  }

  alreadyAsked(text: string): void {
    if (this.#machine === "talking") this.#front?.alreadyAsked(text);
    else this.#said.push({ role: "owner", text });
  }

  answer(answer: VoiceBrainAnswer, messageId: string | null): void {
    if (this.#machine === "talking") {
      this.#front?.answer(answer, messageId);
      return;
    }
    const text = spokenAnswer(answer, this.#options.words);
    if (text !== "") this.#read({ note: { kind: "answer", messageId }, text, last: true });
  }

  readOn(piece: VoiceAnswerPiece): void {
    if (this.#machine === "talking") {
      this.#front?.readOn(piece);
      return;
    }
    const { part, messageId, text, last } = piece;
    const waiting = this.#toRead.at(-1);
    if (waiting && !waiting.last && reads(waiting.note, part)) {
      waiting.text += text;
      waiting.last = last;
      return;
    }
    const reply = this.#reply;
    if (reply && !reply.written && reads(reply.reads, part)) this.#sayMore(text, last);
    else if (text !== "") {
      if (reply && !reply.written && reply.reads) this.#readThrough();
      this.#read({ note: { kind: "answer", messageId, part }, text, last });
    }
  }

  progress(text: string): void {
    if (this.#machine === "talking") this.#front?.progress(text);
  }

  asksOwner(title: string): void {
    if (this.#machine === "talking") this.#front?.asksOwner(title);
    else
      this.#read({
        note: { kind: "progress" },
        text: this.#options.words.asksOwner(title),
        last: true,
      });
  }

  beQuiet(): void {
    this.#toRead.length = 0;
    if (this.#machine === "talking") this.#front?.beQuiet();
    this.#cutReply();
    this.#next();
  }

  notForYou(): void {
    const turn = this.#turn;
    if (this.#machine === "talking" || !turn) return;
    this.#turn = null;
    turn.writing.abort();
    if (this.#reply?.writing === turn.writing) this.#cutReply();
    this.#said.splice(turn.saidBefore);
    this.#next();
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    for (const cancel of this.#timers.values()) cancel();
    this.#timers.clear();
    this.#thinking?.writing.abort();
    this.#reply?.writing?.abort();
    this.#front?.close();
    this.#front = null;
  }

  #fromMachine(event: VoiceFrontEvent): void {
    const { handlers } = this.#options;
    const talking = this.#machine === "talking";
    if (event.type === "hearing" || event.type === "heard") {
      if (!talking) return;
      this.#machineMaySpeak = true;
      handlers.onEvent(event);
      return;
    }
    if (event.type === "reply_started") {
      if (talking && event.reads) this.#machineMaySpeak = true;
      this.#machineReplyDropped = !this.#machineMaySpeak;
    }
    if (this.#machineMaySpeak && !this.#machineReplyDropped) handlers.onEvent(event);
    if (event.type === "reply_done") this.#machineReplyDropped = false;
  }

  #read(waiting: ToRead): void {
    this.#toRead.push(waiting);
    this.#next();
  }

  #resting(): boolean {
    return !this.#closed && this.#waiting === "" && !this.#thinking && !this.#reply;
  }

  #next(): void {
    if (!this.#resting()) return;
    const waiting = this.#toRead.shift();
    if (!waiting) {
      this.#restSoon();
      return;
    }
    this.#startReply(waiting.note, null, RESULT_MARK);
    this.#sayMore(waiting.text, waiting.last);
  }

  #sayMore(text: string, last: boolean): void {
    this.#say(text);
    if (last) this.#readThrough();
    else this.#after("more", this.#options.pace.moreMs, () => this.#readThrough());
  }

  #readThrough(): void {
    this.#written(`${RESULT_MARK}${this.#reply?.said.trim() ?? ""}`);
  }

  #restSoon(): void {
    this.#after("rest", this.#options.pace.quietBeforeSwapMs, () => this.#rested());
  }

  #rested(): void {
    if (!this.#resting() || this.#toRead.length > 0) return;
    if (this.#machine === "connected") {
      this.#machine = "beginning";
      this.#machineKnows = this.#said.length;
      this.#front?.begin(this.#said.map(withoutMark).filter(({ text }) => text !== ""));
    } else if (this.#machine === "ready") {
      for (const { role, text } of this.#said.slice(this.#machineKnows))
        if (role === "owner") this.#front?.alreadyAsked(text);
      this.#machine = "talking";
      this.#options.handlers.onEvent({ type: "voice", voice: "machine", why: null });
    }
  }

  async #think(asked: string): Promise<void> {
    const writing = new AbortController();
    const thinking: Thinking = { asked, writing };
    this.#soul ??= { text: this.#options.soul() };
    const { text: soul } = this.#soul;
    this.#thinking = thinking;
    const { handsOver: marksTask, chats, staysQuiet: marksQuiet } = VOICE_STAND_IN_MARKS;
    const before = this.#said.map(withoutMark).filter(({ text }) => text !== "");
    const answer: { reply: StandInReply | null; words: string; mark: string } = {
      reply: null,
      words: "",
      mark: marksTask,
    };
    const heard = (handsOver: boolean) => {
      const { handlers } = this.#options;
      this.#thinking = null;
      this.#waiting = "";
      this.#turn = { writing, saidBefore: this.#said.length };
      this.#said.push({ role: "owner", text: asked });
      handlers.onEvent({ type: "heard", text: asked });
      if (handsOver) handlers.onEvent({ type: "handed_over", text: asked });
    };
    const write = (output: string) => {
      const { handsOver, staysQuiet, words } = readStandInWords(output);
      if (this.#thinking === thinking && (handsOver || staysQuiet || words !== ""))
        heard(handsOver);
      if (staysQuiet) this.#toRead.length = 0;
      if (this.#thinking === thinking) return;
      answer.mark = staysQuiet ? marksQuiet : handsOver ? marksTask : chats;
      answer.words = words;
      if (words !== "") answer.reply ??= this.#startReply(null, writing, answer.mark);
    };
    let output = "";
    try {
      output = await this.#options.talk.next(
        standInRequest([...this.#said, { role: "owner", text: asked }], soul),
        writing.signal,
        (soFar) => {
          if (writing.signal.aborted) return;
          const placeholder = soFar.indexOf(PLACEHOLDER_OPENS);
          write(placeholder < 0 ? soFar : soFar.slice(0, placeholder));
        },
      );
      if (writing.signal.aborted) return;
      write(output);
    } catch (error) {
      if (writing.signal.aborted) return;
      this.#options.onFailure(error);
    }
    if (this.#thinking === thinking) heard(false);
    if (!answer.reply) {
      this.#said.push({ role: "himawari", text: answer.mark });
      this.#next();
      return;
    }
    const claims = await this.#claims({ before, said: asked, reply: answer.words });
    if (writing.signal.aborted || this.#reply !== answer.reply) return;
    if (claims) this.#dropReply(answer.reply);
    else {
      this.#say(answer.words);
      this.#written(`${answer.reply.mark}${answer.words}`);
    }
  }

  #claims(spoken: Parameters<VoiceClaimJudgePort["claims"]>[0]): Promise<boolean> {
    return new Promise((resolve) => {
      this.#after("check", this.#options.pace.checkMs, () => resolve(false));
      this.#options.check
        .claims(spoken)
        .catch((error: unknown) => {
          this.#options.onFailure(error);
          return false;
        })
        .then((claims) => {
          this.#cancel("check");
          resolve(claims);
        });
    });
  }

  #dropReply(reply: StandInReply): void {
    this.#reply = null;
    this.#said.push({ role: "himawari", text: reply.mark });
    this.#options.handlers.onEvent({ type: "reply_done", text: "", cut: false });
    this.#next();
  }

  #startReply(
    reads: VoiceNote | null,
    writing: AbortController | null,
    mark: string,
  ): StandInReply {
    const reply: StandInReply = {
      reads,
      writing,
      mark,
      remembered: null,
      said: "",
      written: false,
    };
    this.#reply = reply;
    this.#options.handlers.onEvent({ type: "reply_started", reads });
    return reply;
  }

  #say(text: string): void {
    if (!this.#reply || text === "") return;
    this.#reply.said += text;
    this.#options.handlers.onEvent({ type: "reply_text", text });
  }

  #written(text: string): void {
    const { pace, handlers } = this.#options;
    const reply = this.#reply;
    if (!reply) return;
    this.#cancel("more");
    reply.written = true;
    reply.remembered = { role: "himawari", text };
    this.#said.push(reply.remembered);
    handlers.onEvent({ type: "reply_written" });
    this.#after(
      "played",
      spokenLetters(reply.said) * pace.longestPerLetterMs + pace.playedReportMs,
      () => this.phonePlayed(),
    );
  }

  #finishReply(): void {
    const said = this.#reply?.said ?? "";
    this.#reply = null;
    this.#cancel("played");
    this.#options.handlers.onEvent({ type: "reply_done", text: said, cut: false });
    this.#next();
  }

  #cutReply(): void {
    const { handlers } = this.#options;
    const reply = this.#reply;
    if (!reply) return;
    this.#reply = null;
    this.#cancel("played");
    reply.writing?.abort();
    this.#cancel("check");
    this.#cancel("more");
    if (reply.reads?.kind === "answer") this.#dropRestOf(reply.reads.part);
    const cut: VoiceSaid = {
      role: "himawari",
      text: reply.said === "" ? reply.mark : `${reply.mark}${reply.said}${CUT_MARK}`,
    };
    if (reply.remembered) this.#said.splice(this.#said.indexOf(reply.remembered), 1, cut);
    else this.#said.push(cut);
    handlers.onEvent({ type: "reply_stopped" });
    handlers.onEvent({ type: "reply_done", text: reply.said, cut: true });
  }

  #dropRestOf(part: VoiceAnswerPart | undefined): void {
    if (!part) return;
    const others = this.#toRead.filter(({ note }) => !reads(note, part));
    this.#toRead.splice(0, this.#toRead.length, ...others);
  }

  #after(name: string, milliseconds: number, run: () => void): void {
    this.#cancel(name);
    if (this.#closed) return;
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
}

export interface VoiceStandInsOptions
  extends Omit<VoiceStandInOptions, "callId" | "handlers" | "onFailure"> {
  readonly onFailure: (callId: string, error: unknown) => void;
}

export class VoiceStandIns implements VoiceFrontPort {
  readonly #options: VoiceStandInsOptions;

  constructor(options: VoiceStandInsOptions) {
    this.#options = options;
  }

  open(callId: string, handlers: VoiceFrontHandlers): VoiceStandIn {
    const standIn = new VoiceStandIn({
      ...this.#options,
      callId,
      handlers,
      onFailure: (error) => this.#options.onFailure(callId, error),
    });
    queueMicrotask(() => standIn.start());
    return standIn;
  }
}
