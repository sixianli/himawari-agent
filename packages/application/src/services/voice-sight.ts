import type { PictureGlancePort } from "../ports/picture-glance.js";
import type {
  CallPicture,
  VoiceSightJudgePort,
  VoiceSightLook,
  VoiceSightPort,
  VoiceSightQuestion,
} from "../ports/voice-sight.js";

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

export type VoiceSightFailureStage = "kind" | "glance" | "describe";

export interface VoiceSightWords {
  readonly needsThought: string;
  readonly lookFailed: string;
}

export interface VoiceSightOptions {
  readonly view: CallView;
  readonly judge: VoiceSightJudgePort;
  readonly eye: PictureGlancePort;
  readonly describer: PictureGlancePort;
  readonly glancePictures: number;
  readonly words: VoiceSightWords;
  readonly onFailure: (stage: VoiceSightFailureStage, error: unknown) => void;
}

export class VoiceSight implements VoiceSightPort {
  readonly #options: VoiceSightOptions;
  readonly #stopped = new AbortController();

  constructor(options: VoiceSightOptions) {
    this.#options = options;
  }

  look(question: VoiceSightQuestion): Promise<VoiceSightLook> | null {
    const { view, glancePictures } = this.#options;
    const pictures = view.latest(glancePictures);
    if (pictures.length === 0 || this.#stopped.signal.aborted) return null;
    return this.#look(question, pictures);
  }

  stop(): void {
    this.#stopped.abort();
    this.#options.view.close();
  }

  async #look(
    question: VoiceSightQuestion,
    pictures: readonly CallPicture[],
  ): Promise<VoiceSightLook> {
    const { judge, eye, describer, words } = this.#options;
    const stopped = this.#stopped.signal;
    const unneeded = new AbortController();
    const glance = this.#see(
      "glance",
      eye,
      question,
      pictures,
      AbortSignal.any([stopped, unneeded.signal]),
    );
    const kind = await judge.kindOf(question, stopped).catch((error: unknown) => {
      this.#report("kind", error, stopped);
      return "act" as const;
    });
    if (kind !== "glance") unneeded.abort();
    if (kind === "elsewhere" || stopped.aborted) return { kind: "elsewhere" };
    if (kind === "think") return { kind: "answered", text: Promise.resolve(words.needsThought) };
    if (kind === "act")
      return { kind, seen: this.#see("describe", describer, question, pictures, stopped) };
    return {
      kind: "answered",
      text: glance.then((seen) => seen ?? (stopped.aborted ? null : words.lookFailed)),
    };
  }

  async #see(
    stage: "glance" | "describe",
    port: PictureGlancePort,
    { owner, before }: VoiceSightQuestion,
    pictures: readonly CallPicture[],
    signal: AbortSignal,
  ): Promise<string | null> {
    try {
      return (await port.look({ asked: owner.text, before, known: [], pictures }, signal)).text;
    } catch (error) {
      this.#report(stage, error, signal);
      return null;
    }
  }

  #report(stage: VoiceSightFailureStage, error: unknown, signal: AbortSignal): void {
    if (!signal.aborted) this.#options.onFailure(stage, error);
  }
}
