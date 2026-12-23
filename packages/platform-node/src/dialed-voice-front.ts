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
  readonly copies: number;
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

interface FrontStartEvents {
  answered(start: FrontStart, machine: VoiceMachine, link: AmphionVoiceFrontLink): void;
  received(frame: string | Uint8Array): void;
  disconnected(): void;
  failed(start: FrontStart, reason: VoiceFrontGoneReason, error: unknown): void;
}

interface FrontStart {
  readonly forget: () => void;
  readonly started: Promise<VoiceFrontStarted>;
}

export class DialedVoiceFronts implements VoiceFrontPort {
  readonly #options: DialedVoiceFrontsOptions;

  constructor(options: DialedVoiceFrontsOptions) {
    this.#options = options;
  }

  open(callId: string, handlers: VoiceFrontHandlers): VoiceFront {
    const { waitMs, copies, session, words, pace, redaction, onMachine, onFailure } = this.#options;
    const front = new AmphionVoiceFront({
      session,
      words,
      pace,
      handlers,
      redact: redaction(),
      now: Date.now,
    });
    const waiting = new Set<FrontStart>();
    const letGo = (start: FrontStart) => {
      waiting.delete(start);
      start.forget();
      this.#stop(callId, start.started);
    };
    const settle = () => {
      clearTimeout(deadline);
      for (const start of [...waiting]) letGo(start);
    };
    const deadline = setTimeout(() => {
      settle();
      onFailure(callId, new Error("VOICE_FRONT_WAIT_OVER"));
      handlers.onGone("unreachable");
    }, waitMs);
    const events: FrontStartEvents = {
      answered: (start, machine, link) => {
        waiting.delete(start);
        settle();
        onMachine(callId, machine);
        front.connected(link);
      },
      received: (frame) => front.received(frame),
      disconnected: () => front.disconnected(),
      failed: (start, reason, error) => {
        if (!waiting.has(start)) return;
        letGo(start);
        onFailure(callId, error);
        if (waiting.size > 0) return;
        settle();
        handlers.onGone(reason);
      },
    };
    for (let copy = 0; copy < copies; copy += 1) waiting.add(this.#start(events));
    return {
      hear: (sound) => front.hear(sound),
      alreadyAsked: (text) => front.alreadyAsked(text),
      answer: (answer, messageId) => front.answer(answer, messageId),
      progress: (text) => front.progress(text),
      asksOwner: (title) => front.asksOwner(title),
      close: () => {
        settle();
        front.close();
      },
    };
  }

  #start(events: FrontStartEvents): FrontStart {
    const { host, lines, url } = this.#options;
    let link: AmphionVoiceFrontLink | null = null;
    let state: "waiting" | "talking" | "over" = "waiting";
    const fail = (reason: VoiceFrontGoneReason, error: unknown) => {
      if (state === "waiting") events.failed(start, reason, error);
    };
    const expected = lines.expect({
      connected: (connected) => {
        if (state === "over") connected.close();
        else link = connected;
      },
      received: (frame) => {
        if (state === "talking") events.received(frame);
        if (state !== "waiting") return;
        const machine = readVoiceMachine(frame);
        if (!machine || !link) {
          fail("failed", new Error("VOICE_FRONT_MACHINE_INVALID"));
          return;
        }
        state = "talking";
        events.answered(start, machine, link);
      },
      disconnected: () => {
        if (state === "talking") events.disconnected();
        else fail("failed", new Error("VOICE_FRONT_LEFT_EARLY"));
      },
    });
    const start: FrontStart = {
      forget: () => {
        state = "over";
        expected.forget();
        link?.close();
      },
      started: host.start({ url, ticket: expected.ticket }),
    };
    start.started
      .then(({ over }) =>
        over.then(
          () => fail("failed", new Error("VOICE_FRONT_OVER_EARLY")),
          (error: unknown) => fail("failed", error),
        ),
      )
      .catch((error: unknown) => fail("unreachable", error));
    return start;
  }

  #stop(callId: string, starting: Promise<VoiceFrontStarted>): void {
    starting.then(
      (started) => started.stop().catch((error: unknown) => this.#options.onFailure(callId, error)),
      () => undefined,
    );
  }
}
