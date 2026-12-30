import type {
  PhoneFront,
  PhoneFrontHandlers,
  PhoneFrontPort,
  VoiceFrontHostPort,
  VoiceFrontStarted,
} from "@himawari-agent/application";
import { readVoiceMachine } from "./dialed-voice-front.js";
import { PhoneCallFront, type PhoneFrontLink } from "./phone-call-front.js";
import type { VoiceFrontLines } from "./voice-front-lines.js";

export interface DialedPhoneFrontsOptions {
  readonly host: Pick<VoiceFrontHostPort, "start">;
  readonly lines: VoiceFrontLines;
  readonly url: string;
  readonly className: string;
  readonly waitMs: number;
  readonly leavesWithinMs: number;
  readonly mayStart: () => Promise<void>;
  readonly onFailure: (error: unknown) => void;
}

export class DialedPhoneFronts implements PhoneFrontPort {
  readonly #options: DialedPhoneFrontsOptions;

  constructor(options: DialedPhoneFrontsOptions) {
    this.#options = options;
  }

  async open(
    { phrases }: Parameters<PhoneFrontPort["open"]>[0],
    handlers: PhoneFrontHandlers,
    signal: AbortSignal,
  ): Promise<PhoneFront> {
    const { host, lines, url, className, waitMs, mayStart } = this.#options;
    await mayStart();
    signal.throwIfAborted();
    const waiting = AbortSignal.any([signal, AbortSignal.timeout(waitMs)]);
    let link: PhoneFrontLink | null = null;
    let front: PhoneCallFront | null = null;
    let up: (ready: PhoneCallFront) => void = () => undefined;
    let down: (error: unknown) => void = () => undefined;
    const answered = new Promise<PhoneCallFront>((resolve, reject) => {
      up = resolve;
      down = reject;
    });
    answered.catch(() => undefined);
    const lost = (error: unknown) => {
      down(error);
      front?.disconnected();
    };
    const expected = lines.expect({
      connected: (connected) => {
        link = connected;
      },
      received: (frame) => {
        if (front) {
          front.received(frame);
          return;
        }
        if (!link || !readVoiceMachine(frame)) {
          lost(new Error("PHONE_FRONT_MACHINE_INVALID"));
          return;
        }
        front = new PhoneCallFront({ link, phrases, handlers });
        up(front);
      },
      disconnected: () => lost(new Error("PHONE_FRONT_LEFT")),
    });
    const starting = host.start({ className, url, ticket: expected.ticket });
    starting.then(({ over }) => over).then(() => lost(new Error("PHONE_FRONT_OVER")), lost);
    const tooLate = new Promise<never>((_, reject) => {
      waiting.addEventListener("abort", () => reject(waiting.reason), { once: true });
    });
    try {
      const ready = await Promise.race([answered, tooLate]);
      await Promise.race([ready.ready, tooLate]);
      return this.#leavingWith(ready, starting);
    } catch (error) {
      expected.forget();
      front = null;
      (link as PhoneFrontLink | null)?.close();
      this.#stop(starting);
      throw error;
    }
  }

  #leavingWith(front: PhoneCallFront, starting: Promise<VoiceFrontStarted>): PhoneFront {
    let leaving = false;
    const leave = () => {
      if (leaving) return;
      leaving = true;
      this.#stopUnlessItLeaves(starting);
    };
    return {
      useLine: (line) => front.useLine(line),
      shopSound: (pcm) => front.shopSound(pcm),
      record: (words) => front.record(words),
      finish: (signal) => front.finish(signal),
      say: (words) => front.say(words),
      stop: () => front.stop(),
      hangUp: () => {
        front.hangUp();
        leave();
      },
      close: () => {
        front.close();
        leave();
      },
    };
  }

  #stopUnlessItLeaves(starting: Promise<VoiceFrontStarted>): void {
    const stop = setTimeout(() => this.#stop(starting), this.#options.leavesWithinMs);
    starting
      .then(({ over }) => over)
      .catch(() => undefined)
      .finally(() => clearTimeout(stop));
  }

  #stop(starting: Promise<VoiceFrontStarted>): void {
    starting.then(
      (started) => started.stop().catch(this.#options.onFailure),
      () => undefined,
    );
  }
}
