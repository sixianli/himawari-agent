import {
  spokenAnswer,
  VOICE_MIC_RATE,
  VOICE_SOUND_RATE,
  type VoiceAnswerPiece,
  type VoiceBrainAnswer,
  type VoiceFront,
  type VoiceFrontHandlers,
  type VoiceNote,
  type VoiceSaid,
  type VoiceSpokenWords,
} from "@himawari-agent/application";

const NOTE_LETTERS = 4000;
const MIC_BYTES_PER_SECOND = VOICE_MIC_RATE * 2;

export interface AmphionVoiceFrontSession {
  readonly voice: string;
  readonly promptLanguage: "zh" | "en";
  readonly decode: Readonly<Record<string, number>>;
  readonly guidelines: readonly string[];
}

export interface AmphionVoiceFrontWords extends VoiceSpokenWords {
  said(before: readonly VoiceSaid[]): string;
  asksOwner(title: string): string;
}

export interface AmphionVoiceFrontPace {
  readonly progressGapMs: number;
  readonly progressSettleMs: number;
  readonly ownerPauseMs: number;
}

export interface AmphionVoiceFrontLink {
  send(frame: string | Uint8Array): void;
  close(): void;
}

export interface AmphionVoiceFrontOptions {
  readonly session: AmphionVoiceFrontSession;
  readonly words: AmphionVoiceFrontWords;
  readonly pace: AmphionVoiceFrontPace;
  readonly handlers: VoiceFrontHandlers;
  readonly redact: (text: string) => string;
  readonly now: () => number;
}

interface Waiting {
  readonly note: VoiceNote;
  readonly frame: Readonly<Record<string, unknown>>;
}

function samePart(one: VoiceNote | null | undefined, other: VoiceNote | null): boolean {
  if (one?.kind !== "answer" || other?.kind !== "answer" || !one.part) return false;
  return one.part.runId === other.part?.runId && one.part.partId === other.part.partId;
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function withoutControlMarks(value: string): string {
  return value.replaceAll("<", "〈").replaceAll(">", "〉");
}

function clipMiddle(value: string): string {
  if (value.length <= NOTE_LETTERS) return value;
  const half = NOTE_LETTERS / 2 - 20;
  return `${value.slice(0, half)}\n...[middle omitted]...\n${value.slice(-half)}`;
}

export class AmphionVoiceFront implements VoiceFront {
  readonly #options: AmphionVoiceFrontOptions;
  #link: AmphionVoiceFrontLink | null = null;
  #ready = false;
  #closed = false;
  #heardBytes = 0;
  #typed = 0;
  #ownerTalking = false;
  #ownerHeardAt = Number.NEGATIVE_INFINITY;
  #replying = false;
  #answers: Waiting[] = [];
  #progress: (Waiting & { readonly readyAt: number }) | null = null;
  #progressToldAt = Number.NEGATIVE_INFINITY;
  readonly #told: VoiceNote[] = [];
  #reading: VoiceNote | null = null;
  #replyReads: VoiceNote | null = null;

  constructor(options: AmphionVoiceFrontOptions) {
    this.#options = options;
  }

  connected(link: AmphionVoiceFrontLink): void {
    if (this.#closed) {
      link.close();
      return;
    }
    this.#link = link;
    this.#options.handlers.onConnected();
  }

  begin(before: readonly VoiceSaid[]): void {
    const { voice, promptLanguage, decode, guidelines } = this.#options.session;
    const known =
      before.length === 0
        ? guidelines
        : [...guidelines, clipMiddle(this.#outgoing(this.#options.words.said(before)))];
    this.#send({
      type: "session.start",
      mode: "delegation",
      voice,
      prompt_language: promptLanguage,
      decode,
      memories: known,
      scene_instructions: known.map((line) => `- ${line}`).join("\n"),
    });
  }

  received(frame: string | Uint8Array): void {
    if (this.#closed) return;
    if (typeof frame !== "string") {
      if (this.#ready) this.#options.handlers.onSound(frame);
      return;
    }
    let message: Record<string, unknown>;
    try {
      message = JSON.parse(frame) as Record<string, unknown>;
    } catch {
      this.#fail();
      return;
    }
    this.#read(message);
  }

  disconnected(): void {
    this.#fail();
  }

  hear(sound: Uint8Array): void {
    if (!this.#ready || this.#closed) return;
    const second = Math.floor(this.#heardBytes / MIC_BYTES_PER_SECOND);
    this.#heardBytes += sound.byteLength;
    if (Math.floor(this.#heardBytes / MIC_BYTES_PER_SECOND) !== second) this.#tellWaiting();
    this.#link?.send(sound);
  }

  alreadyAsked(asked: string): void {
    this.#typed += 1;
    this.#send({
      type: "input.text",
      role: "user",
      text: `[USER TEXT #${this.#typed}]\n${this.#outgoing(asked)}`,
    });
  }

  answer(answer: VoiceBrainAnswer, messageId: string | null): void {
    this.#progress = null;
    const { words } = this.#options;
    const note: VoiceNote = { kind: "answer", messageId };
    if (answer.outcome === "stopped") {
      this.#answers.push({ note, frame: { text: "result stopped" } });
      return;
    }
    const body = this.#outgoing(answer.text);
    const spoken = spokenAnswer({ ...answer, text: body }, words);
    this.#answers.push({
      note,
      frame: {
        text: answer.outcome === "failed" ? "result failed" : `result done\n${clipMiddle(body)}`,
        ...(spoken === "" ? {} : { spoken }),
      },
    });
  }

  readOn({ part, messageId, text: more }: VoiceAnswerPiece): void {
    if (more === "") return;
    this.#progress = null;
    const note: VoiceNote = { kind: "answer", messageId, part };
    const waiting = this.#answers.at(-1);
    const joins = samePart(waiting?.note, note);
    const spoken = `${joins ? text(waiting?.frame["spoken"]) : ""}${this.#outgoing(more)}`;
    if (joins) this.#answers.pop();
    this.#answers.push({ note, frame: { text: `result done\n${spoken}`, spoken } });
  }

  progress(doing: string): void {
    this.#waitWithProgress(doing, this.#options.now() + this.#options.pace.progressSettleMs);
  }

  asksOwner(title: string): void {
    this.#progressToldAt = Number.NEGATIVE_INFINITY;
    this.#waitWithProgress(this.#options.words.asksOwner(title), this.#options.now());
  }

  beQuiet(): void {
    this.#answers = [];
    this.#progress = null;
  }

  close(): void {
    if (this.#closed) return;
    this.#send({ type: "session.end" });
    this.#closed = true;
    this.#link?.close();
    this.#link = null;
  }

  #waitWithProgress(doing: string, readyAt: number): void {
    this.#progress = {
      note: { kind: "progress" },
      frame: { text: `progress\n${this.#outgoing(doing)}` },
      readyAt,
    };
  }

  #tellWaiting(): void {
    const { now, pace } = this.#options;
    const at = now();
    if (this.#ownerTalking && at - this.#ownerHeardAt < pace.ownerPauseMs) return;
    if (this.#replying) return;
    const answers = this.#answers.splice(0);
    for (const waiting of answers) this.#tell(waiting);
    const progress = this.#progress;
    if (
      progress &&
      answers.length === 0 &&
      at >= progress.readyAt &&
      at - this.#progressToldAt >= pace.progressGapMs
    ) {
      this.#progress = null;
      this.#progressToldAt = at;
      this.#tell(progress);
    }
  }

  #tell({ note, frame }: Waiting): void {
    this.#told.push(note);
    this.#send({ type: "input.text", role: "tool", ...frame });
  }

  #read(message: Record<string, unknown>): void {
    const { handlers } = this.#options;
    switch (message["type"]) {
      case "session.ready":
        if (message["output_sample_rate"] !== VOICE_SOUND_RATE) {
          this.#fail();
          return;
        }
        this.#ready = true;
        handlers.onReady();
        return;
      case "error":
        this.#fail();
        return;
      case "user.text":
        if (message["final"] === true) {
          this.#ownerTalking = false;
          handlers.onEvent({ type: "heard", text: text(message["text"]).trim() });
        } else if (text(message["delta"]) !== "") {
          this.#ownerTalking = true;
          this.#ownerHeardAt = this.#options.now();
          handlers.onEvent({ type: "hearing" });
        }
        return;
      case "input.read":
        if (message["role"] === "tool") this.#reading = this.#told.shift() ?? this.#reading;
        return;
      case "reply.started": {
        const reads = this.#reading;
        this.#reading = null;
        this.#replying = true;
        this.#replyReads = reads;
        handlers.onEvent({ type: "reply_started", reads });
        return;
      }
      case "reply.text":
        if (text(message["delta"]) !== "")
          handlers.onEvent({ type: "reply_text", text: text(message["delta"]) });
        return;
      case "yield":
        handlers.onEvent({ type: "reply_stopped" });
        return;
      case "reply.done":
        this.#replying = false;
        if (message["reason"] !== "eos")
          this.#answers = this.#answers.filter(({ note }) => !samePart(note, this.#replyReads));
        handlers.onEvent({
          type: "reply_done",
          text: text(message["text"]).trim(),
          cut: message["reason"] !== "eos",
        });
        return;
      case "tool_call": {
        const asked = message["arguments"] as { readonly text?: unknown } | undefined;
        if (message["name"] === "delegate")
          handlers.onEvent({ type: "handed_over", text: text(asked?.text).trim() });
      }
    }
  }

  #outgoing(value: string): string {
    return withoutControlMarks(this.#options.redact(value));
  }

  #send(frame: Readonly<Record<string, unknown>>): void {
    if (!this.#closed) this.#link?.send(JSON.stringify(frame));
  }

  #fail(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#link?.close();
    this.#link = null;
    this.#options.handlers.onGone("failed");
  }
}
