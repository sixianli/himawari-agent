import {
  PHONE_GREETING,
  PHONE_GREETING_FOR_SOMEONE,
  PHONE_MESSAGE_TAKEN,
  renderPrompt,
} from "@himawari-agent/prompt-catalog";
import type { PayloadProtectorPort, PayloadStorePort } from "../ports/observability.js";
import type { OwnerRuleScope } from "../ports/owner-rules.js";
import type { PhoneFront } from "../ports/phone-call.js";
import type { ClockPort } from "../ports/system.js";

export interface PhoneRecordingsOptions {
  readonly scope: OwnerRuleScope;
  readonly payloads: PayloadStorePort;
  readonly protector: PayloadProtectorPort;
  readonly digest: (words: string) => string;
  readonly clock: ClockPort;
}

export interface PhoneRecording {
  readonly words: string;
  readonly pcm: Uint8Array;
}

export function phoneGreeting(onBehalfOf: string | null): string {
  return onBehalfOf === null
    ? PHONE_GREETING.text
    : renderPrompt(PHONE_GREETING_FOR_SOMEONE, { onBehalfOf });
}

export class PhoneRecordings {
  readonly #options: PhoneRecordingsOptions;

  constructor(options: PhoneRecordingsOptions) {
    this.#options = options;
  }

  async find(words: string): Promise<PhoneRecording | null> {
    const { payloads, protector, scope } = this.#options;
    const payload = await payloads.get(this.#ref(words) as never);
    return payload ? { words, pcm: await protector.unprotect({ ...scope, payload }) } : null;
  }

  async missing(onBehalfOf: string | null): Promise<readonly string[]> {
    const needed = [phoneGreeting(null), PHONE_MESSAGE_TAKEN.text];
    if (onBehalfOf !== null) needed.push(phoneGreeting(onBehalfOf));
    const found = await Promise.all(needed.map((words) => this.find(words)));
    return needed.filter((_, at) => found[at] === null);
  }

  async record(front: Pick<PhoneFront, "record">, onBehalfOf: string | null): Promise<void> {
    const { payloads, protector, scope, clock } = this.#options;
    for (const words of await this.missing(onBehalfOf))
      await payloads.put(
        await protector.protect({
          ...scope,
          ref: this.#ref(words),
          contentType: "audio/L16",
          dataClassification: "private",
          plaintext: await front.record(words),
          createdAt: clock.now(),
        }),
      );
  }

  #ref(words: string): string {
    return `phone-recording:${this.#options.digest(words)}`;
  }
}
