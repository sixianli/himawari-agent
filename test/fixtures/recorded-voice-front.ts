import { readFileSync } from "node:fs";
import type { VoiceFrontHostPort, VoiceMachine } from "@himawari-agent/application";
import { WebSocket } from "ws";

export interface RecordedVoiceCall {
  readonly said: readonly {
    readonly from: number;
    readonly to: number;
    readonly text: string;
    readonly phone: string;
  }[];
  readonly sound: readonly (readonly [number, number])[];
  readonly seconds: number;
  readonly events: readonly ({ readonly t: number; readonly type: string } & Record<
    string,
    unknown
  >)[];
}

export const RECORDED_MACHINE: VoiceMachine = {
  gpu: "L40S",
  cpu: 4,
  memoryMiB: 32_768,
  regionMultiplier: 1.15,
  idleSeconds: 120,
};
const SOUND_BYTES_PER_MS = 96;
const SOUND_STEP_MS = 80;

export function recordedVoiceCall(name: string): RecordedVoiceCall {
  return JSON.parse(
    readFileSync(
      new URL(
        `../../packages/platform-node/test/fixtures/voice-calls/${name}.json`,
        import.meta.url,
      ),
      "utf8",
    ),
  ) as RecordedVoiceCall;
}

export class RecordedVoiceFrontHost implements VoiceFrontHostPort {
  readonly toFront: Record<string, unknown>[] = [];
  readonly tickets: string[] = [];
  readonly talkedThrough: string[] = [];
  micBytes = 0;
  stops = 0;
  dialedBack = 0;
  turnedAway = 0;
  spent = { meteredMicros: 0, billedMicros: 0 };
  hourly = 2_800_000;
  readonly #play: RecordedVoiceCall | null;
  readonly #address: () => string;
  readonly #before: (attempt: number, className: string) => Promise<void>;
  readonly #sockets = new Set<WebSocket>();

  constructor(options: {
    readonly play: RecordedVoiceCall | null;
    readonly address: () => string;
    readonly before?: (attempt: number, className: string) => Promise<void>;
  }) {
    this.#play = options.play;
    this.#address = options.address;
    this.#before = options.before ?? (async () => undefined);
  }

  async start(input: Parameters<VoiceFrontHostPort["start"]>[0]) {
    this.tickets.push(input.ticket);
    let stopped = false;
    let socket: WebSocket | null = null;
    const over = this.#before(this.tickets.length, input.className).then(() => {
      if (stopped) return;
      const dialed = this.#dialBack(input);
      socket = dialed;
      return new Promise<void>((resolve) => dialed.once("close", () => resolve()));
    });
    return {
      over,
      stop: async () => {
        this.stops += 1;
        stopped = true;
        socket?.terminate();
      },
    };
  }

  #dialBack(input: Parameters<VoiceFrontHostPort["start"]>[0]): WebSocket {
    const url = new URL(input.url);
    const socket = new WebSocket(`${this.#address()}${url.pathname}`, {
      headers: { host: url.host, authorization: `Bearer ${input.ticket}` },
    });
    this.#sockets.add(socket);
    let letIn = false;
    socket.once("open", () => {
      letIn = true;
      this.dialedBack += 1;
      socket.send(JSON.stringify({ type: "machine", ...RECORDED_MACHINE }));
    });
    socket.on("message", (data, binary) => {
      if (binary) {
        this.micBytes += (data as Buffer).byteLength;
        return;
      }
      const message = JSON.parse(data.toString()) as Record<string, unknown>;
      this.toFront.push(message);
      if (message["type"] === "session.start") {
        this.talkedThrough.push(input.className);
        this.#speak(socket);
      } else if (message["type"] === "input.text" && message["role"] === "tool")
        this.#readAloud(socket, message);
    });
    socket.on("error", () => {
      if (!letIn) this.turnedAway += 1;
    });
    return socket;
  }

  async spending() {
    return this.spent;
  }

  async hourlyMicros() {
    return this.hourly;
  }

  says(event: Readonly<Record<string, unknown>>): void {
    for (const socket of this.#sockets)
      if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(event));
  }

  leave(): void {
    for (const socket of this.#sockets) socket.terminate();
  }

  #speak(socket: WebSocket): void {
    const send = (message: unknown) => {
      if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(message));
    };
    send({ type: "session.ready", model: "recorded", output_sample_rate: 48_000 });
    const play = this.#play;
    if (!play) return;
    for (const { t, ...event } of play.events) setTimeout(() => send(event), t * 1000);
    for (const [from, to] of play.sound)
      for (let at = from * 1000; at < to * 1000; at += SOUND_STEP_MS)
        setTimeout(() => {
          if (socket.readyState === socket.OPEN)
            socket.send(Buffer.alloc(SOUND_STEP_MS * SOUND_BYTES_PER_MS, 1));
        }, at);
  }

  #readAloud(socket: WebSocket, message: Record<string, unknown>): void {
    const spoken = message["spoken"];
    if (typeof spoken !== "string") return;
    for (const event of [
      { type: "input.read", role: "tool" },
      { type: "reply.started" },
      { type: "reply.text", delta: spoken },
      { type: "reply.done", text: spoken, reason: "eos" },
    ])
      if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(event));
  }
}
