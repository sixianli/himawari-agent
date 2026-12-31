import { PHONE_MEANING } from "@himawari-agent/prompt-catalog";
import type { PhoneTalkModelPort, PhoneTurn } from "../ports/phone-call.js";

const TURNS_BEFORE = 6;
const MOST_LETTERS = 2_000;

export interface PhoneCallMeaningsOptions {
  readonly model: PhoneTalkModelPort;
  readonly withinMs: number;
  readonly onMeaning: () => void;
  readonly onFailure: (error: unknown) => void;
}

export class PhoneCallMeanings {
  readonly #options: PhoneCallMeaningsOptions;
  readonly #meanings = new Map<string, string>();
  readonly #working = new Map<string, Promise<void>>();

  constructor(options: PhoneCallMeaningsOptions) {
    this.#options = options;
  }

  of(said: readonly PhoneTurn[]): readonly PhoneTurn[] {
    return said.map((turn) => {
      const meaning = this.#meanings.get(turn.words);
      return meaning === undefined || turn.speaker === "owner_note" ? turn : { ...turn, meaning };
    });
  }

  look(said: readonly PhoneTurn[]): void {
    said.forEach((turn, at) => {
      const { words, speaker } = turn;
      if (speaker === "owner_note" || !words.trim()) return;
      if (this.#meanings.has(words) || this.#working.has(words)) return;
      const working = this.#translate(turn, said.slice(Math.max(0, at - TURNS_BEFORE), at))
        .catch(this.#options.onFailure)
        .finally(() => this.#working.delete(words));
      this.#working.set(words, working);
    });
  }

  async settled(): Promise<void> {
    await Promise.all(this.#working.values());
  }

  async #translate({ speaker, words }: PhoneTurn, before: readonly PhoneTurn[]): Promise<void> {
    const { model, withinMs, onMeaning } = this.#options;
    const output = await model.next(
      {
        system: PHONE_MEANING.text,
        messages: [
          { role: "user", content: JSON.stringify({ conversation: before, speaker, line: words }) },
        ],
      },
      AbortSignal.timeout(withinMs),
      () => undefined,
    );
    const meaning = output.trim().slice(0, MOST_LETTERS);
    if (!meaning) throw new Error("PHONE_MEANING_EMPTY");
    this.#meanings.set(words, meaning);
    onMeaning();
  }
}
