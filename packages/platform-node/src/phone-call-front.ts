import type {
  PhoneFront,
  PhoneFrontHandlers,
  PhoneLine,
  PhoneSpoken,
} from "@himawari-agent/application";

export interface PhoneFrontLink {
  send(frame: string | Uint8Array): void;
  close(): void;
}

interface Speech {
  readonly sound: Promise<Uint8Array>;
  readonly arrived: (pcm: Uint8Array) => void;
  readonly lost: (error: Error) => void;
}

function newSpeech(): Speech {
  let arrived: Speech["arrived"] = () => undefined;
  let lost: Speech["lost"] = () => undefined;
  const sound = new Promise<Uint8Array>((resolve, reject) => {
    arrived = resolve;
    lost = reject;
  });
  sound.catch(() => undefined);
  return { sound, arrived, lost };
}

function heardPart(words: string, part: number): string {
  const letters = [...words];
  return letters.slice(0, Math.floor(letters.length * part)).join("");
}

export class PhoneCallFront implements PhoneFront {
  readonly #link: PhoneFrontLink;
  readonly #handlers: PhoneFrontHandlers;
  readonly ready: Promise<void>;
  readonly #phrases = new Map<string, Speech>();
  readonly #asked = new Map<number, Speech>();
  #line: PhoneLine | null = null;
  #count = 0;
  #arriving: Speech | null = null;
  #queue: Promise<unknown> = Promise.resolve();
  #stopped = new AbortController();
  #gone = false;
  #finishing: (() => void) | null = null;

  constructor(options: {
    readonly link: PhoneFrontLink;
    readonly phrases: readonly string[];
    readonly handlers: PhoneFrontHandlers;
  }) {
    this.#link = options.link;
    this.#handlers = options.handlers;
    for (const words of options.phrases) this.#phrases.set(words, this.#ask(words));
    this.ready = Promise.all([...this.#phrases.values()].map(({ sound }) => sound)).then(
      () => undefined,
    );
    this.ready.catch(() => undefined);
  }

  useLine(line: PhoneLine): void {
    this.#line = line;
  }

  shopSound(pcm: Uint8Array): void {
    if (!this.#gone) this.#link.send(pcm);
  }

  say(words: string): Promise<PhoneSpoken> {
    const line = this.#line;
    if (!line) return Promise.reject(new Error("PHONE_LINE_MISSING"));
    const { signal } = this.#stopped;
    const { sound } = this.#phrases.get(words) ?? this.#ask(words);
    const nothing: PhoneSpoken = { heard: "", whole: false };
    const stopped = new Promise<null>((resolve) => {
      signal.addEventListener("abort", () => resolve(null), { once: true });
    });
    const spoken = this.#queue
      .then(() => Promise.race([sound, stopped]))
      .then((pcm) => {
        if (pcm === null || signal.aborted) return { started: nothing };
        const played = line.play(pcm);
        return {
          started: played.then(({ part, whole }) => ({
            heard: whole ? words : heardPart(words, part),
            whole,
          })),
        };
      });
    this.#queue = spoken.catch(() => undefined);
    return spoken.then(({ started }) => started);
  }

  async record(words: string): Promise<Uint8Array> {
    return this.#ask(words).sound;
  }

  finish(signal: AbortSignal): Promise<void> {
    if (this.#gone) return Promise.reject(new Error("PHONE_FRONT_GONE"));
    return new Promise((resolve, reject) => {
      this.#finishing = () => {
        if (this.#gone) reject(new Error("PHONE_FRONT_GONE"));
        else resolve();
      };
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      this.#link.send(JSON.stringify({ type: "finish" }));
    });
  }

  stop(): void {
    this.#stopped.abort();
    this.#stopped = new AbortController();
    this.#queue = Promise.resolve();
    this.#line?.stop();
  }

  hangUp(): void {
    this.#line?.hangUp();
    this.close();
  }

  close(): void {
    if (this.#gone) return;
    this.#gone = true;
    this.#lose();
    this.#link.close();
  }

  received(frame: string | Uint8Array): void {
    if (this.#gone) return;
    if (typeof frame !== "string") {
      this.#arriving?.arrived(frame);
      this.#arriving = null;
      return;
    }
    let message: Readonly<Record<string, unknown>>;
    try {
      message = JSON.parse(frame) as Readonly<Record<string, unknown>>;
    } catch {
      this.#link.close();
      this.disconnected();
      return;
    }
    if (message["type"] === "talking") this.#handlers.shopTalking();
    if (message["type"] === "quiet") this.#handlers.shopQuiet();
    if (message["type"] === "words")
      this.#handlers.shopWords({
        words: String(message["words"] ?? ""),
        sure: message["sure"] === true,
      });
    if (message["type"] === "finished") this.#finishing?.();
    if (message["type"] === "speech") {
      const id = Number(message["id"]);
      this.#arriving = this.#asked.get(id) ?? null;
      this.#asked.delete(id);
    }
  }

  disconnected(): void {
    if (this.#gone) return;
    this.#gone = true;
    this.#handlers.gone();
    this.#lose();
  }

  #lose(): void {
    for (const speech of this.#asked.values()) speech.lost(new Error("PHONE_FRONT_GONE"));
    this.#asked.clear();
    this.#arriving?.lost(new Error("PHONE_FRONT_GONE"));
    this.#finishing?.();
  }

  #ask(words: string): Speech {
    const speech = newSpeech();
    if (this.#gone) {
      speech.lost(new Error("PHONE_FRONT_GONE"));
      return speech;
    }
    this.#count += 1;
    this.#asked.set(this.#count, speech);
    this.#link.send(JSON.stringify({ type: "say", id: this.#count, words }));
    return speech;
  }
}
