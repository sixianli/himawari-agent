import { PHONE_NOT_HEARD, type PhoneLead } from "@himawari-agent/prompt-catalog";
import type {
  PhoneCallPace,
  PhoneOwnerOnLine,
  PhoneOwnerPort,
  PhoneOwnerQuestion,
  PhoneShopWords,
  PhoneSpoken,
  PhoneTurn,
  PhoneVoicePort,
} from "../ports/phone-call.js";
import type {
  PhoneCallConversation,
  PhoneCallResult,
  PhonePreparedReply,
} from "./phone-call-conversation.js";

export type PhoneCallEnding = "himawari" | "shop" | "silence" | "failure";

export interface PhoneCallOver {
  readonly endedBy: PhoneCallEnding;
  readonly result: PhoneCallResult;
}

export interface PhoneCallTurnsOptions {
  readonly conversation: PhoneCallConversation;
  readonly voice: PhoneVoicePort;
  readonly pace: PhoneCallPace;
  readonly owner?: PhoneOwnerPort;
  readonly onSaid?: (saidSoFar: readonly PhoneTurn[]) => void;
  readonly onOwnerOnLine?: (now: PhoneOwnerOnLine) => void;
  readonly onFailure: (error: unknown) => void;
}

interface ProgramLine {
  readonly say: string;
  readonly end: boolean;
  readonly askOwner?: PhoneOwnerQuestion | null;
}

interface Line {
  readonly answers: readonly PhoneShopWords[];
  readonly stop: AbortController;
  readonly spoken: Promise<PhoneSpoken>[];
  lead: PhoneLead | null;
  ready: (() => ProgramLine) | null;
  complete: boolean;
  ends: boolean;
  cut: Promise<void> | null;
  shownAt: number | null;
}

type Timer = ReturnType<typeof setTimeout>;

const MOST_SAY_AGAIN = 2;
const MOST_GOODBYES = 2;

function joined(heard: readonly PhoneShopWords[]): string {
  return heard.map(({ words }) => words).join("");
}

export class PhoneCallTurns {
  readonly over: Promise<PhoneCallOver>;
  readonly #options: PhoneCallTurnsOptions;
  readonly #finish: (over: PhoneCallOver) => void;
  #phase: "greeting" | "talking" | "over" = "greeting";
  #shopIsTalking = false;
  #transcribing = 0;
  #whenTranscribed: () => void = () => undefined;
  #unanswered: PhoneShopWords[] = [];
  #line: Line | null = null;
  #waited = false;
  #waitTimer: Timer | undefined;
  #takeOverTimer: Timer | undefined;
  #silenceTimer: Timer | undefined;
  #saidAgain = 0;
  #askedStillThere = 0;
  #goodbyes = 0;
  #givingUp = false;
  #asking: AbortController | null = null;
  #said: readonly PhoneTurn[] = [];
  #owed: "reply" | "goodbye" | "back_again" | null = null;
  #notes: string[] = [];
  #ownerOnLine: PhoneOwnerOnLine = "no";
  #ownerAnnounced = false;

  constructor(options: PhoneCallTurnsOptions) {
    this.#options = options;
    let finish: (over: PhoneCallOver) => void = () => undefined;
    this.over = new Promise((resolve) => {
      finish = resolve;
    });
    this.#finish = finish;
  }

  pickedUp(): void {
    this.#wait(this.#options.pace.firstWordsMs);
  }

  shopTalking(): void {
    if (this.#phase === "over" || this.#shopIsTalking) return;
    this.#shopIsTalking = true;
    this.#stopTimers();
    const line = this.#line;
    if (!line) return;
    if (line.spoken.length === 0) this.#drop(line);
    else if (!line.ends)
      this.#takeOverTimer = setTimeout(
        () => this.#cutOff(line),
        this.#options.pace.shopTakesOverMs,
      );
  }

  shopQuiet(): void {
    if (this.#phase === "over" || !this.#shopIsTalking) return;
    this.#shopIsTalking = false;
    this.#transcribing += 1;
    this.#stopTimers();
    this.#wait(this.#options.pace.waitAfterShopMs);
  }

  shopWords({ words, sure }: PhoneShopWords): void {
    this.#transcribing = Math.max(0, this.#transcribing - 1);
    const heard = words.trim() || (sure ? "" : PHONE_NOT_HEARD.text);
    if (heard && this.#ownerOnLine === "yes") {
      this.#options.conversation.overheard(heard);
      this.#show([...this.#said, { speaker: "shop", words: heard }]);
    } else if (heard) {
      this.#unanswered.push({ words: heard, sure });
      this.#show([...this.#said, { speaker: "shop", words: heard }]);
      this.#askedStillThere = 0;
      if (this.#line?.spoken.length === 0) this.#drop(this.#line);
    }
    if (this.#transcribing === 0) this.#whenTranscribed();
    this.#goOn();
  }

  lineEnded(): void {
    this.#end("shop");
  }

  ownerWrote(note: string): void {
    if (this.#phase === "over" || this.#givingUp) return;
    this.#notes.push(note);
    this.#show([...this.#said, { speaker: "owner_note", words: note }]);
    if (this.#phase === "talking" && this.#line?.spoken.length === 0) this.#drop(this.#line);
    this.#goOn();
  }

  ownerTakesOver(): void {
    if (this.#phase === "over" || this.#givingUp || this.#ownerOnLine !== "no") return;
    this.#stopAsking();
    this.#stopTimers();
    this.#owed = null;
    this.#ownerAnnounced = false;
    this.#setOwnerOnLine("coming");
    const line = this.#line;
    if (line && line.spoken.length > 0) this.#cutOff(line);
    else {
      if (line) this.#drop(line);
      this.#goOn();
    }
  }

  ownerHandsBack(): void {
    if (this.#phase === "over" || this.#givingUp || this.#ownerOnLine === "no") return;
    this.#setOwnerOnLine("no");
    if (this.#ownerAnnounced) this.#owed = "back_again";
    if (!this.#shopIsTalking) this.#wait(this.#options.pace.waitAfterOverlapMs);
  }

  giveUp(): void {
    if (this.#phase === "over" || this.#givingUp) return;
    if (this.#ownerOnLine === "yes") {
      this.#end("himawari");
      return;
    }
    this.#givingUp = true;
    this.#stopAsking();
    this.#stopTimers();
    this.#shopIsTalking = false;
    this.#transcribing = 0;
    const line = this.#line;
    if (line?.ends) return;
    if (line && line.spoken.length > 0) this.#cutOff(line);
    else {
      if (line) this.#drop(line);
      this.#goOn();
    }
  }

  #stopTimers(): void {
    clearTimeout(this.#waitTimer);
    clearTimeout(this.#takeOverTimer);
    clearTimeout(this.#silenceTimer);
    this.#waited = false;
  }

  #wait(milliseconds: number): void {
    clearTimeout(this.#waitTimer);
    this.#waited = false;
    this.#waitTimer = setTimeout(() => {
      this.#waited = true;
      this.#goOn();
    }, milliseconds);
  }

  #setOwnerOnLine(now: PhoneOwnerOnLine): void {
    this.#ownerOnLine = now;
    this.#options.onOwnerOnLine?.(now);
  }

  #letOwnerIn(): void {
    if (this.#line) return;
    if (this.#ownerAnnounced) {
      for (const { words } of this.#unanswered.splice(0))
        this.#options.conversation.overheard(words);
      this.#setOwnerOnLine("yes");
      return;
    }
    this.#ownerAnnounced = true;
    this.#phase = "talking";
    const line = this.#newLine(this.#unanswered);
    line.ready = () => ({
      say: this.#options.conversation.ownerComes(joined(line.answers)),
      end: false,
    });
    this.#speak(line);
  }

  #goOn(): void {
    if (this.#ownerOnLine === "yes") return;
    if (this.#phase !== "over" && !this.#givingUp && this.#ownerOnLine === "coming") {
      this.#letOwnerIn();
      return;
    }
    if (this.#phase === "over" || this.#shopIsTalking || this.#transcribing > 0) return;
    if (this.#givingUp) {
      if (!this.#line) this.#sayGoodbye();
      return;
    }
    if (this.#asking) return;
    const owesReply = this.#unanswered.length > 0 || this.#owed !== null || this.#notes.length > 0;
    if (!this.#line && this.#phase === "talking" && owesReply) this.#think();
    if (!this.#waited || this.#line?.cut) return;
    if (this.#line) this.#speak(this.#line);
    else if (this.#phase === "greeting") this.#open();
    else this.#listenForSilence();
  }

  #sayGoodbye(): void {
    this.#phase = "talking";
    const line = this.#newLine(this.#unanswered);
    line.ready = () => ({
      say: this.#options.conversation.leaveToOwner(joined(line.answers)),
      end: true,
    });
    this.#speak(line);
  }

  #open(): void {
    this.#phase = "talking";
    const { conversation } = this.#options;
    const line = this.#newLine(this.#unanswered);
    line.ready = () => ({ say: conversation.open(joined(line.answers)), end: false });
    this.#speak(line);
  }

  #listenForSilence(): void {
    clearTimeout(this.#silenceTimer);
    this.#silenceTimer = setTimeout(() => {
      if (this.#askedStillThere >= this.#options.pace.asksStillThere) {
        this.#end("silence");
        return;
      }
      this.#askedStillThere += 1;
      const line = this.#newLine([]);
      line.ready = () => ({ say: this.#options.conversation.stillThere(), end: false });
      this.#speak(line);
    }, this.#options.pace.silenceMs);
  }

  #newLine(answers: readonly PhoneShopWords[]): Line {
    const line: Line = {
      answers: [...answers],
      stop: new AbortController(),
      spoken: [],
      lead: null,
      ready: null,
      complete: false,
      ends: false,
      cut: null,
      shownAt: null,
    };
    this.#line = line;
    return line;
  }

  #think(): void {
    const { conversation, onFailure } = this.#options;
    if (this.#owed === "back_again") {
      this.#newLine([]).ready = () => ({ say: conversation.backAgain(), end: false });
      return;
    }
    for (const note of this.#notes.splice(0)) conversation.ownerWrote(note);
    const line = this.#newLine(this.#unanswered);
    const words = joined(line.answers);
    if (this.#owed === "goodbye") {
      line.ready = () => ({ say: conversation.leaveToOwner(words), end: true });
      return;
    }
    if (line.answers.some(({ sure }) => !sure)) {
      line.ready = () => this.#askAgain(words);
      return;
    }
    const readyWith = (ready: () => ProgramLine) => {
      if (this.#line !== line || line.cut) return;
      line.ready = ready;
      this.#goOn();
    };
    const asReply = ({ reply, said }: PhonePreparedReply) => {
      said();
      this.#saidAgain = 0;
      return reply;
    };
    conversation
      .prepare(words, line.stop.signal, (lead) => {
        line.lead = lead;
        this.#goOn();
      })
      .then(
        (prepared) => readyWith(() => asReply(prepared)),
        (error: unknown) => {
          if (line.stop.signal.aborted) return;
          onFailure(error);
          readyWith(() => ({ say: conversation.leaveToOwner(words, line.lead), end: true }));
        },
      )
      .catch(onFailure);
  }

  #askAgain(words: string): ProgramLine {
    const { conversation } = this.#options;
    if (this.#saidAgain >= MOST_SAY_AGAIN)
      return { say: conversation.leaveToOwner(words), end: true };
    this.#saidAgain += 1;
    return { say: conversation.askAgain(words), end: false };
  }

  #speak(line: Line): void {
    if (line.complete) return;
    if (line.lead && line.spoken.length === 0) this.#play(line, line.lead);
    if (!line.ready) return;
    const { say, end, askOwner } = line.ready();
    this.#forgetAnswered(line);
    this.#owed = null;
    line.complete = true;
    line.ends = end;
    this.#play(line, say);
    if (askOwner) this.#ask(askOwner);
  }

  #ask(question: PhoneOwnerQuestion): void {
    const { owner, pace, conversation, onFailure } = this.#options;
    if (!owner) throw new Error("PHONE_NOBODY_TO_ASK");
    const asking = new AbortController();
    this.#asking = asking;
    const { signal } = asking;
    const tooLate = setTimeout(() => asking.abort(), pace.ownerAnswersWithinMs);
    const noAnswer = new Promise<null>((resolve) => {
      signal.addEventListener("abort", () => resolve(null), { once: true });
    });
    Promise.race([owner.ask(question, { mostMs: pace.ownerAnswersWithinMs, signal }), noAnswer])
      .catch((error: unknown) => {
        if (!signal.aborted) onFailure(error);
        return null;
      })
      .then((yes) => {
        clearTimeout(tooLate);
        if (this.#asking !== asking) return;
        this.#asking = null;
        this.#owed = yes === null ? "goodbye" : "reply";
        if (yes !== null) conversation.ownerAnswered(question.offer, yes);
        this.#goOn();
      })
      .catch((error: unknown) => this.#failed(error));
  }

  #stopAsking(): void {
    const asking = this.#asking;
    this.#asking = null;
    asking?.abort();
  }

  #forgetAnswered(line: Line): void {
    this.#unanswered = this.#unanswered.slice(line.answers.length);
  }

  #play(line: Line, words: string): void {
    line.spoken.push(this.#options.voice.say(words));
    if (line.shownAt === null) {
      line.shownAt = this.#said.length;
      this.#show([...this.#said, { speaker: "himawari", words }]);
    } else this.#showInstead(line.shownAt, `${this.#said[line.shownAt]?.words ?? ""}${words}`);
    const parts = line.spoken.length;
    Promise.all(line.spoken)
      .then((spoken) => {
        if (this.#line !== line || line.spoken.length !== parts || line.cut) return;
        if (spoken.some(({ whole }) => !whole)) this.#cutOff(line);
        else if (line.complete) this.#finished(line);
      })
      .catch((error: unknown) => this.#failed(error));
  }

  #show(said: readonly PhoneTurn[]): void {
    this.#said = said;
    this.#options.onSaid?.(said);
  }

  #showInstead(index: number, words: string): void {
    this.#show(this.#said.map((turn, at) => (at === index ? { ...turn, words } : turn)));
  }

  #finished(line: Line): void {
    this.#line = null;
    clearTimeout(this.#takeOverTimer);
    if (line.ends) {
      this.#goodbyes += 1;
      const shopHasMore =
        this.#shopIsTalking || this.#transcribing > 0 || this.#unanswered.length > 0;
      if (!shopHasMore || this.#goodbyes >= MOST_GOODBYES) {
        this.#end("himawari");
        return;
      }
    }
    if (!this.#shopIsTalking) this.#wait(this.#options.pace.waitAfterOverlapMs);
    this.#goOn();
  }

  #failed(error: unknown): void {
    this.#options.onFailure(error);
    this.#end("failure");
  }

  #drop(line: Line): void {
    line.stop.abort();
    if (this.#line === line) this.#line = null;
  }

  #cutOff(line: Line): void {
    if (this.#line !== line || line.cut) return;
    line.stop.abort();
    this.#options.voice.stop();
    line.cut = this.#recordCutOff(line);
    line.cut
      .then(() => {
        this.#line = null;
        this.#goOn();
      })
      .catch((error: unknown) => this.#failed(error));
  }

  async #recordCutOff(line: Line): Promise<void> {
    const spoken = await Promise.allSettled(line.spoken);
    const heard = spoken.map((one) => (one.status === "fulfilled" ? one.value.heard : "")).join("");
    if (line.shownAt !== null) this.#showInstead(line.shownAt, heard);
    const { conversation } = this.#options;
    if (line.complete) {
      conversation.cutOff(heard);
      return;
    }
    if (!line.lead) return;
    conversation.saidOnlyLead(joined(line.answers), line.lead, heard);
    this.#forgetAnswered(line);
  }

  #end(endedBy: PhoneCallEnding): void {
    if (this.#phase === "over") return;
    this.#phase = "over";
    this.#stopTimers();
    this.#stopAsking();
    this.#wrapUp(endedBy)
      .catch(this.#options.onFailure)
      .finally(() => this.#finish({ endedBy, result: this.#options.conversation.result() }));
  }

  async #wrapUp(endedBy: PhoneCallEnding): Promise<void> {
    const { conversation, voice, pace } = this.#options;
    const line = this.#line;
    line?.stop.abort();
    voice.stop();
    voice.hangUp();
    if (line && line.spoken.length > 0) await (line.cut ?? this.#recordCutOff(line));
    if (endedBy === "shop" && this.#shopIsTalking) this.#transcribing += 1;
    await this.#transcripts(pace.lastWordsMs);
    const words = joined(this.#unanswered);
    if (words) await conversation.lastWords(words, AbortSignal.timeout(pace.lastWordsMs));
  }

  #transcripts(mostMs: number): Promise<void> {
    if (this.#transcribing === 0) return Promise.resolve();
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, mostMs);
      this.#whenTranscribed = () => {
        clearTimeout(timer);
        resolve();
      };
    });
  }
}
