import type { SpeechMonthlyLimit } from "../ports/configuration.js";
import type { SpeechAllowanceStorePort } from "../ports/speech-allowance.js";
import type { ClockPort } from "../ports/system.js";
import { voiceMonth } from "./voice-credit.js";

const PRICED_CHARACTERS = 10_000;
const COUNTED_TWICE = /\p{Script=Han}/u;

export type SpeechAllowanceAnswer =
  | { readonly kind: "enough" }
  | { readonly kind: "used_up"; readonly again: string };

export function billedCharacters(text: string): number {
  let billed = 0;
  for (const letter of text) billed += COUNTED_TWICE.test(letter) ? 2 : 1;
  return billed;
}

export class SpeechAllowance {
  readonly #store: SpeechAllowanceStorePort;
  readonly #clock: ClockPort;
  readonly #most: number;
  readonly #keptForOneCall: number;

  constructor(options: {
    readonly store: SpeechAllowanceStorePort;
    readonly clock: ClockPort;
    readonly limit: SpeechMonthlyLimit;
  }) {
    const { mostUsdCents, keptForOneCallUsdCents, usdCentsPerTenThousandCharacters } =
      options.limit;
    const characters = (cents: number) =>
      Math.floor((cents * PRICED_CHARACTERS) / usdCentsPerTenThousandCharacters);
    this.#store = options.store;
    this.#clock = options.clock;
    this.#most = characters(mostUsdCents);
    this.#keptForOneCall = characters(keptForOneCallUsdCents);
  }

  #month(): { readonly now: string; readonly month: string; readonly again: string } {
    const now = this.#clock.now();
    return { now, month: now.slice(0, 7), again: voiceMonth(now).next };
  }

  async forOneMoreCall(): Promise<SpeechAllowanceAnswer> {
    const { month, again } = this.#month();
    const used = await this.#store.used({ month });
    return used + this.#keptForOneCall > this.#most
      ? { kind: "used_up", again }
      : { kind: "enough" };
  }

  async spend(text: string): Promise<SpeechAllowanceAnswer> {
    const { now, month, again } = this.#month();
    const spent = await this.#store.spend({
      month,
      characters: billedCharacters(text),
      most: this.#most,
      now,
    });
    return spent ? { kind: "enough" } : { kind: "used_up", again };
  }
}
