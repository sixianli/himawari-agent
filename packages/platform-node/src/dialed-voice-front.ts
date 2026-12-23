import type {
  VoiceFront,
  VoiceFrontGoneReason,
  VoiceFrontHandlers,
  VoiceFrontHostPort,
  VoiceFrontPort,
  VoiceFrontStarted,
  VoiceMachine,
} from "@himawari-agent/application";
import {
  AmphionVoiceFront,
  type AmphionVoiceFrontLink,
  type AmphionVoiceFrontOptions,
} from "./amphion-voice-front.js";
import type { VoiceFrontLines } from "./voice-front-lines.js";

export interface DialedVoiceFrontsOptions
  extends Omit<AmphionVoiceFrontOptions, "handlers" | "redact" | "now"> {
  readonly host: Pick<VoiceFrontHostPort, "start">;
  readonly lines: VoiceFrontLines;
  readonly url: string;
  readonly waitMs: number;
  readonly redaction: () => (text: string) => string;
  readonly onMachine: (callId: string, machine: VoiceMachine) => void;
  readonly onFailure: (callId: string, error: unknown) => void;
}

const MACHINE_NUMBERS = ["cpu", "memoryMiB", "regionMultiplier", "idleSeconds"] as const;

export function readVoiceMachine(frame: string | Uint8Array): VoiceMachine | null {
  if (typeof frame !== "string") return null;
  let message: unknown;
  try {
    message = JSON.parse(frame);
  } catch {
    return null;
  }
  if (message === null || typeof message !== "object") return null;
  const fields = message as Readonly<Record<string, unknown>>;
  if (fields["type"] !== "machine" || typeof fields["gpu"] !== "string") return null;
  const numbers = MACHINE_NUMBERS.map((name) => fields[name]);
  if (numbers.some((value) => typeof value !== "number" || !Number.isFinite(value) || value < 0))
    return null;
  const [cpu, memoryMiB, regionMultiplier, idleSeconds] = numbers as [
    number,
    number,
    number,
    number,
  ];
  return { gpu: fields["gpu"], cpu, memoryMiB, regionMultiplier, idleSeconds };
}

export class DialedVoiceFronts implements VoiceFrontPort {
  readonly #options: DialedVoiceFrontsOptions;

  constructor(options: DialedVoiceFrontsOptions) {
    this.#options = options;
  }

  open(callId: string, handlers: VoiceFrontHandlers): VoiceFront {
    const { host, lines, url, waitMs, session, words, pace, redaction } = this.#options;
    const front = new AmphionVoiceFront({
      session,
      words,
      pace,
      handlers,
      redact: redaction(),
      now: Date.now,
    });
    let link: AmphionVoiceFrontLink | null = null;
    let settled = false;
    const settle = () => {
      settled = true;
      clearTimeout(deadline);
      expected.forget();
    };
    const never = (reason: VoiceFrontGoneReason, error: unknown) => {
      if (settled) return;
      settle();
      this.#options.onFailure(callId, error);
      this.#stop(callId, starting);
      handlers.onGone(reason);
    };
    const expected = lines.expect({
      connected: (connected) => {
        link = connected;
      },
      received: (frame) => {
        if (settled) {
          front.received(frame);
          return;
        }
        const machine = readVoiceMachine(frame);
        if (!machine || !link) {
          link?.close();
          never("failed", new Error("VOICE_FRONT_MACHINE_INVALID"));
          return;
        }
        settle();
        this.#options.onMachine(callId, machine);
        front.connected(link);
      },
      disconnected: () => {
        if (settled) front.disconnected();
        else never("failed", new Error("VOICE_FRONT_LEFT_EARLY"));
      },
    });
    const deadline = setTimeout(
      () => never("unreachable", new Error("VOICE_FRONT_WAIT_OVER")),
      waitMs,
    );
    const starting = host.start({ url, ticket: expected.ticket });
    starting
      .then(({ over }) =>
        over.then(
          () => never("failed", new Error("VOICE_FRONT_OVER_EARLY")),
          (error: unknown) => never("failed", error),
        ),
      )
      .catch((error: unknown) => never("unreachable", error));
    return {
      hear: (sound) => front.hear(sound),
      alreadyAsked: (text) => front.alreadyAsked(text),
      answer: (answer, messageId) => front.answer(answer, messageId),
      progress: (text) => front.progress(text),
      asksOwner: (title) => front.asksOwner(title),
      close: () => {
        if (!settled) {
          settle();
          link?.close();
          this.#stop(callId, starting);
        }
        front.close();
      },
    };
  }

  #stop(callId: string, starting: Promise<VoiceFrontStarted>): void {
    starting
      .then((started) => started.stop())
      .catch((error: unknown) => this.#options.onFailure(callId, error));
  }
}
