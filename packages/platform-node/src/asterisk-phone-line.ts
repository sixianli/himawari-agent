import type {
  PhoneLine,
  PhoneLineEnding,
  PhoneLineHandlers,
  PhoneLinePort,
  PhonePlayed,
} from "@himawari-agent/application";
import { WebSocket } from "ws";

export const PHONE_SOUND_RATE = 16_000;
const BYTES_PER_MS = (PHONE_SOUND_RATE * 2) / 1000;
const SOUND_FORMAT = "slin16";
const OUR_CHANNELS = "himawari-";
const CHUNK_BYTES = 32_000;
const ENDING_BY_CAUSE: Readonly<Record<number, PhoneLineEnding>> = {
  16: "hung_up",
  17: "busy",
  18: "no_answer",
  19: "no_answer",
  20: "no_answer",
  21: "refused",
};

export interface AsteriskPhoneLinesOptions {
  readonly url: string;
  readonly user: string;
  readonly password: () => Promise<string>;
  readonly endpoint: (number: string) => string;
  readonly ringSeconds: number;
  readonly requestTimeoutMs: number;
  readonly onFailure: (error: unknown) => void;
}

export class AsteriskFailure extends Error {
  readonly status: number | null;
  constructor(code: string, status: number | null = null) {
    super(code);
    this.name = "AsteriskFailure";
    this.status = status;
  }
}

type Fields = Readonly<Record<string, unknown>>;

function fields(value: unknown): Fields {
  return value !== null && typeof value === "object" ? (value as Fields) : {};
}

function parsed(frame: { toString(): string }): Fields {
  try {
    return fields(JSON.parse(frame.toString()));
  } catch {
    return {};
  }
}

function opened(socket: WebSocket): Promise<void> {
  return new Promise((resolve, reject) => {
    socket.once("open", resolve);
    socket.once("error", reject);
  });
}

interface Playing {
  readonly id: string;
  readonly milliseconds: number;
  startedAt: number | null;
  readonly settle: (played: PhonePlayed) => void;
}

class AsteriskSound {
  readonly #socket: WebSocket;
  readonly #playing: Playing[] = [];
  readonly #waiting: (string | Uint8Array)[] = [];
  #count = 0;
  #full = false;

  constructor(socket: WebSocket, sound: (pcm: Uint8Array) => void) {
    this.#socket = socket;
    socket.on("message", (frame: Buffer, binary: boolean) => {
      if (binary) sound(frame);
      else this.#told(parsed(frame));
    });
    socket.on("close", () => this.#settleAll());
  }

  play(pcm: Uint8Array): Promise<PhonePlayed> {
    if (this.#socket.readyState !== WebSocket.OPEN)
      return Promise.reject(new AsteriskFailure("ASTERISK_SOUND_CLOSED"));
    this.#count += 1;
    const id = String(this.#count);
    const finished = new Promise<PhonePlayed>((settle) => {
      this.#playing.push({
        id,
        milliseconds: pcm.byteLength / BYTES_PER_MS,
        startedAt: this.#playing.length === 0 ? performance.now() : null,
        settle,
      });
    });
    this.#send(JSON.stringify({ command: "START_MEDIA_BUFFERING" }));
    for (let from = 0; from < pcm.byteLength; from += CHUNK_BYTES)
      this.#send(pcm.subarray(from, from + CHUNK_BYTES));
    this.#send(JSON.stringify({ command: "STOP_MEDIA_BUFFERING", correlation_id: id }));
    return finished;
  }

  stop(): void {
    this.#waiting.length = 0;
    this.#full = false;
    if (this.#playing.length === 0) return;
    if (this.#socket.readyState === WebSocket.OPEN)
      this.#socket.send(JSON.stringify({ command: "FLUSH_MEDIA" }));
    this.#settleAll();
  }

  close(): void {
    this.stop();
    this.#socket.close();
  }

  #send(frame: string | Uint8Array): void {
    if (this.#full) this.#waiting.push(frame);
    else this.#socket.send(frame);
  }

  #told(message: Fields): void {
    if (message["event"] === "MEDIA_XOFF") this.#full = true;
    if (message["event"] === "MEDIA_XON") {
      this.#full = false;
      for (const frame of this.#waiting.splice(0)) this.#send(frame);
    }
    if (message["event"] !== "MEDIA_BUFFERING_COMPLETED") return;
    if (this.#playing[0]?.id !== message["correlation_id"]) return;
    this.#playing.shift()?.settle({ part: 1, whole: true });
    if (this.#playing[0]) this.#playing[0].startedAt = performance.now();
  }

  #settleAll(): void {
    for (const { startedAt, milliseconds, settle } of this.#playing.splice(0)) {
      const played = startedAt === null ? 0 : performance.now() - startedAt;
      settle({ part: milliseconds > 0 ? Math.min(1, played / milliseconds) : 0, whole: false });
    }
  }
}

export class AsteriskPhoneLines implements PhoneLinePort {
  readonly #options: AsteriskPhoneLinesOptions;

  constructor(options: AsteriskPhoneLinesOptions) {
    this.#options = options;
  }

  async hangUpLeftOver(): Promise<number> {
    const authorization = await this.#authorization();
    const channels = await this.#ask(authorization, "GET", "channels");
    const left = (Array.isArray(channels) ? channels : [])
      .map((channel) => fields(channel)["id"])
      .filter((id) => typeof id === "string" && id.startsWith(OUR_CHANNELS));
    await Promise.all(left.map((id) => this.#ask(authorization, "DELETE", `channels/${id}`)));
    return left.length;
  }

  async dial(
    { callId, number }: Parameters<PhoneLinePort["dial"]>[0],
    handlers: PhoneLineHandlers,
  ): Promise<PhoneLine> {
    const { endpoint, ringSeconds, onFailure } = this.#options;
    const authorization = await this.#authorization();
    const app = `${OUR_CHANNELS}${callId}`;
    const shop = `${app}-shop`;
    const media = `${app}-sound`;
    const ask = (method: "POST" | "DELETE", path: string, query: Record<string, string> = {}) =>
      this.#ask(authorization, method, path, query);
    let sound: AsteriskSound | null = null;
    let over = false;
    const events = this.#socket("ari", `/ari/events?app=${encodeURIComponent(app)}`, authorization);
    const end = (ending: PhoneLineEnding) => {
      if (over) return;
      over = true;
      sound?.close();
      events.close();
      Promise.all(
        [`channels/${shop}`, `channels/${media}`, `bridges/${app}`].map((path) =>
          ask("DELETE", path).catch((error: unknown) => {
            if (!(error instanceof AsteriskFailure && error.status === 404)) throw error;
          }),
        ),
      ).catch(onFailure);
      handlers.ended(ending);
    };
    const pickedUp = async () => {
      await ask("POST", `bridges/${app}/addChannel`, { channel: shop });
      if (!over) handlers.pickedUp();
    };
    const broken = (error: unknown) => {
      if (over) return;
      onFailure(error);
      end("failed");
    };
    events.on("message", (frame: Buffer) => {
      const event = parsed(frame);
      const channel = fields(event["channel"]);
      if (channel["id"] !== shop || over) return;
      if (event["type"] === "ChannelStateChange" && channel["state"] === "Ringing")
        handlers.ringing();
      if (event["type"] === "StasisStart") pickedUp().catch(broken);
      if (event["type"] === "ChannelDestroyed")
        end(ENDING_BY_CAUSE[Number(event["cause"])] ?? "failed");
    });
    try {
      await opened(events);
      events.on("close", () => broken(new AsteriskFailure("ASTERISK_EVENTS_CLOSED")));
      events.on("error", broken);
      const { channelvars } = await ask("POST", "channels/externalMedia", {
        app,
        channelId: media,
        external_host: "INCOMING",
        connection_type: "server",
        transport: "websocket",
        encapsulation: "none",
        format: SOUND_FORMAT,
        transport_data: "f(json)",
      });
      const connection = fields(channelvars)["MEDIA_WEBSOCKET_CONNECTION_ID"];
      if (typeof connection !== "string") throw new AsteriskFailure("ASTERISK_SOUND_UNAVAILABLE");
      const socket = this.#socket(
        "media",
        `/media/${encodeURIComponent(connection)}`,
        authorization,
      );
      sound = new AsteriskSound(socket, (pcm) => {
        if (!over) handlers.sound(pcm);
      });
      await opened(socket);
      socket.on("error", broken);
      socket.on("close", () => broken(new AsteriskFailure("ASTERISK_SOUND_CLOSED")));
      await ask("POST", "bridges", { type: "mixing", bridgeId: app });
      await ask("POST", `bridges/${app}/addChannel`, { channel: media });
      await ask("POST", "channels", {
        endpoint: endpoint(number),
        app,
        channelId: shop,
        timeout: String(ringSeconds),
        formats: SOUND_FORMAT,
      });
    } catch (error) {
      over = true;
      sound?.close();
      events.close();
      for (const path of [`channels/${media}`, `bridges/${app}`])
        await ask("DELETE", path).catch(() => undefined);
      throw error;
    }
    const line = sound;
    return {
      play: (pcm) => line.play(pcm),
      stop: () => line.stop(),
      hangUp: () => end("hung_up"),
    };
  }

  async #authorization(): Promise<string> {
    const { user, password } = this.#options;
    return `Basic ${Buffer.from(`${user}:${await password()}`).toString("base64")}`;
  }

  #socket(protocol: "ari" | "media", path: string, authorization: string): WebSocket {
    return new WebSocket(new URL(path, this.#options.url.replace(/^http/u, "ws")), protocol, {
      headers: { authorization },
      handshakeTimeout: this.#options.requestTimeoutMs,
    });
  }

  async #ask(
    authorization: string,
    method: "GET" | "POST" | "DELETE",
    path: string,
    query: Record<string, string> = {},
  ): Promise<Fields> {
    const url = new URL(`/ari/${path}`, this.#options.url);
    url.search = new URLSearchParams(query).toString();
    const answer = await fetch(url, {
      method,
      headers: { authorization },
      signal: AbortSignal.timeout(this.#options.requestTimeoutMs),
    });
    const body = await answer.text();
    if (!answer.ok) throw new AsteriskFailure("ASTERISK_REFUSED", answer.status);
    return body ? parsed(body) : {};
  }
}
