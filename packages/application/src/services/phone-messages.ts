import { PHONE_MESSAGE_TAKEN } from "@himawari-agent/prompt-catalog";
import type { OwnerRuleScope } from "../ports/owner-rules.js";
import {
  type PhoneCaller,
  type PhoneFront,
  type PhoneFrontPort,
  type PhoneIncomingPort,
  type PhoneLine,
  type PhoneTalkModelPort,
  type PhoneTurn,
  PhoneVoiceUsedUp,
} from "../ports/phone-call.js";
import type { PhoneCallRecord, PhoneCallStorePort } from "../ports/phone-call-records.js";
import type { ClockPort } from "../ports/system.js";
import type { PhoneCallPapers, PhoneMessage } from "./phone-call-desk.js";
import { PhoneCallMeanings } from "./phone-call-meanings.js";
import type { PhoneCallPaperStore } from "./phone-call-papers.js";
import { type PhoneRecording, type PhoneRecordings, phoneGreeting } from "./phone-recordings.js";

export interface PhoneMessagePace {
  readonly nothingSaidMs: number;
  readonly quietMs: number;
  readonly mostMs: number;
  readonly writtenWithinMs: number;
  readonly translatedWithinMs: number;
}

export interface PhoneMessagesOptions {
  readonly scope: OwnerRuleScope;
  readonly store: PhoneCallStorePort;
  readonly papers: PhoneCallPaperStore;
  readonly recordings: PhoneRecordings;
  readonly lines: PhoneIncomingPort;
  readonly fronts: PhoneFrontPort;
  readonly translator: PhoneTalkModelPort;
  readonly numberOf: (shown: string) => string | null;
  readonly pace: PhoneMessagePace;
  readonly clock: ClockPort;
  readonly newId: () => string;
  readonly tellAll: () => Promise<void>;
  readonly onFailure: (error: unknown) => void;
}

interface Heard {
  readonly sounds: readonly Uint8Array[];
  readonly spoke: boolean;
  readonly thanked: boolean;
  readonly seconds: number;
}

const TIMES_TO_WRITE_DOWN = 2;
const NOBODY = {
  shopTalking: () => undefined,
  shopQuiet: () => undefined,
  shopWords: () => undefined,
  gone: () => undefined,
};

export class PhoneMessages {
  readonly #options: PhoneMessagesOptions;
  readonly #stop = new AbortController();
  readonly #taking = new Set<Promise<void>>();
  #recording: Promise<void> | null = null;
  #stopTaking: () => void = () => undefined;

  constructor(options: PhoneMessagesOptions) {
    this.#options = options;
  }

  async open(): Promise<void> {
    const { store, scope, papers, lines, onFailure } = this.#options;
    for (const record of await store.listRunning(scope))
      if (record.direction === "received")
        await this.#finish(record, {
          ...(await papers.read<PhoneMessage>(record.contentRef)),
          outcome: "interrupted",
        });
    this.#stopTaking = lines.takeCalls((caller) => {
      const taking = this.#take(caller)
        .catch(onFailure)
        .finally(() => this.#taking.delete(taking));
      this.#taking.add(taking);
    });
    if ((await this.#options.recordings.missing(null)).length > 0) this.#recordGreetings();
  }

  async close(): Promise<void> {
    this.#stop.abort();
    this.#stopTaking();
    await Promise.all([...this.#taking, this.#recording]);
  }

  #recordGreetings(): void {
    const { fronts, recordings, newId, onFailure } = this.#options;
    this.#recording ??= (async () => {
      const front = await fronts.open({ callId: newId(), phrases: [] }, NOBODY, this.#stop.signal);
      try {
        await recordings.record(front, null);
      } finally {
        front.close();
      }
    })()
      .catch((error: unknown) => {
        if (!this.#stop.signal.aborted && !(error instanceof PhoneVoiceUsedUp)) onFailure(error);
      })
      .finally(() => {
        this.#recording = null;
      });
  }

  async #take(caller: PhoneCaller): Promise<void> {
    const { store, scope, papers, recordings, numberOf, clock, newId } = this.#options;
    if (this.#stop.signal.aborted || (await store.settings(scope)).pausedAt !== null)
      return caller.turnAway();
    const number = caller.number === null ? null : numberOf(caller.number);
    const earlier = number === null ? undefined : await store.lastPlacedTo({ ...scope, number });
    const card = earlier && (await papers.read<PhoneCallPapers>(earlier.contentRef)).plan.card;
    const greeting =
      (card && (await recordings.find(phoneGreeting(card.onBehalfOf)))) ??
      (await recordings.find(phoneGreeting(null)));
    const thanks = await recordings.find(PHONE_MESSAGE_TAKEN.text);
    if (!greeting || !thanks) {
      this.#recordGreetings();
      await caller.turnAway();
      throw new Error("PHONE_GREETING_NOT_RECORDED");
    }
    const now = clock.now();
    const message: PhoneMessage = {
      number,
      shop: card?.shop ?? null,
      earlierCallId: earlier?.id ?? null,
      talkedFor: 0,
      outcome: null,
      said: [],
    };
    const record = await store.add({
      ...scope,
      id: newId(),
      threadId: earlier?.threadId ?? null,
      direction: "received",
      number,
      contentRef: await papers.write(message, now),
      progress: { kind: "calling", since: now },
      triesAllowed: 1,
      heldYenHundredths: 0,
      now,
    });
    const heard = await this.#hear(caller, greeting, thanks);
    if (this.#stop.signal.aborted) return;
    const written = heard.spoke ? await this.#writeDown(heard.sounds) : "";
    if (written === null) return;
    const said: readonly PhoneTurn[] = [
      { speaker: "himawari", words: greeting.words },
      ...(typeof written === "string" && written !== ""
        ? [{ speaker: "shop" as const, words: written }]
        : []),
      ...(heard.thanked ? [{ speaker: "himawari" as const, words: thanks.words }] : []),
    ];
    const outcome =
      typeof written !== "string" ? written.why : written === "" ? "no_message" : "left_message";
    await this.#finish(record, {
      ...message,
      talkedFor: heard.seconds,
      outcome,
      said: outcome === "left_message" ? await this.#translated(said) : said,
    });
  }

  #hear(caller: PhoneCaller, greeting: PhoneRecording, thanks: PhoneRecording): Promise<Heard> {
    const { pace, clock, onFailure } = this.#options;
    const { signal } = this.#stop;
    const sounds: Uint8Array[] = [];
    const startedAt = Date.parse(clock.now());
    let line: PhoneLine | null = null;
    let greeted = false;
    let talking = false;
    let spoke = false;
    let thanked = false;
    let quiet: ReturnType<typeof setTimeout> | undefined;
    let longest: ReturnType<typeof setTimeout> | undefined;
    return new Promise((resolve) => {
      const hangUp = () => line?.hangUp();
      const over = () => {
        clearTimeout(quiet);
        clearTimeout(longest);
        signal.removeEventListener("abort", hangUp);
        resolve({
          sounds,
          spoke,
          thanked,
          seconds: Math.max(1, Math.ceil((Date.parse(clock.now()) - startedAt) / 1000)),
        });
      };
      const broken = (error: unknown) => {
        onFailure(error);
        if (line) hangUp();
        else over();
      };
      const sayThanks = () => {
        if (thanked || !line) return;
        thanked = true;
        clearTimeout(quiet);
        clearTimeout(longest);
        line.play(thanks.pcm).then(hangUp, broken);
      };
      const waitQuietly = (milliseconds: number) => {
        clearTimeout(quiet);
        if (greeted && !thanked) quiet = setTimeout(sayThanks, milliseconds);
      };
      signal.addEventListener("abort", hangUp, { once: true });
      caller
        .answer({
          talking: () => {
            talking = true;
            spoke = true;
            waitQuietly(pace.quietMs);
          },
          quiet: () => {
            talking = false;
            waitQuietly(pace.quietMs);
          },
          sound: (pcm) => {
            if (!thanked) sounds.push(pcm);
            if (talking) waitQuietly(pace.quietMs);
          },
          ended: over,
        })
        .then((answered) => {
          line = answered;
          if (signal.aborted) return hangUp();
          longest = setTimeout(sayThanks, pace.mostMs);
          return line.play(greeting.pcm).then(() => {
            greeted = true;
            waitQuietly(talking ? pace.quietMs : pace.nothingSaidMs);
          });
        })
        .catch(broken);
    });
  }

  async #writeDown(
    sounds: readonly Uint8Array[],
  ): Promise<string | { readonly why: "not_written" | "voice_used_up" } | null> {
    const { onFailure } = this.#options;
    const { signal } = this.#stop;
    for (let time = 0; time < TIMES_TO_WRITE_DOWN && !signal.aborted; time += 1)
      try {
        return await this.#writtenWords(sounds);
      } catch (error) {
        if (error instanceof PhoneVoiceUsedUp) return { why: "voice_used_up" };
        if (!signal.aborted) onFailure(error);
      }
    return signal.aborted ? null : { why: "not_written" };
  }

  async #writtenWords(sounds: readonly Uint8Array[]): Promise<string> {
    const { fronts, recordings, newId, pace } = this.#options;
    const { signal } = this.#stop;
    const words: string[] = [];
    const front: PhoneFront = await fronts.open(
      { callId: newId(), phrases: [] },
      { ...NOBODY, shopWords: (heard) => words.push(heard.words) },
      signal,
    );
    try {
      for (const pcm of sounds) front.shopSound(pcm);
      await front.finish(AbortSignal.any([signal, AbortSignal.timeout(pace.writtenWithinMs)]));
      await recordings.record(front, null).catch(this.#options.onFailure);
      return words.join("").trim();
    } finally {
      front.close();
    }
  }

  async #translated(said: readonly PhoneTurn[]): Promise<readonly PhoneTurn[]> {
    const { translator, pace, onFailure } = this.#options;
    const meanings = new PhoneCallMeanings({
      model: translator,
      withinMs: pace.translatedWithinMs,
      onMeaning: () => undefined,
      onFailure,
    });
    meanings.look(said);
    await meanings.settled();
    return meanings.of(said);
  }

  async #finish(record: PhoneCallRecord, message: PhoneMessage): Promise<void> {
    const { store, scope, papers, clock, tellAll } = this.#options;
    const now = clock.now();
    const contentRef = await papers.write(message, now);
    const finished = await store.finish({
      ...scope,
      id: record.id,
      contentRef,
      yenHundredths: 0,
      now,
    });
    await papers.forget(finished ? record.contentRef : contentRef);
    await tellAll();
  }
}
