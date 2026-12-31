import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { PhoneCaller, PhoneLineEnding } from "@himawari-agent/application";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type WebSocket, WebSocketServer } from "ws";
import { AsteriskPhoneLines, PHONE_SOUND_RATE, PhoneCallFront } from "../src/index.js";

interface RecordedEvent {
  readonly type: string;
  readonly channel: { readonly id: string; readonly state: string };
}

const recorded = JSON.parse(
  readFileSync(new URL("./fixtures/phone-line/asterisk-22.json", import.meta.url), "utf8"),
) as {
  readonly calls: Readonly<Record<string, readonly RecordedEvent[]>>;
  readonly incoming: readonly RecordedEvent[];
  readonly externalMedia: { readonly channelvars: { MEDIA_WEBSOCKET_CONNECTION_ID: string } };
  readonly media: readonly Readonly<Record<string, unknown>>[];
};

const AUTHORIZATION = `Basic ${Buffer.from("himawari:asterisk-password").toString("base64")}`;
const servers: Server[] = [];
const stopTaking: (() => void)[] = [];

class RecordedAsterisk {
  readonly requests: string[] = [];
  readonly told: Readonly<Record<string, unknown>>[] = [];
  readonly heard: Buffer[] = [];
  readonly #server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://asterisk");
    const path = url.pathname.replace("/ari/", "");
    this.requests.push(`${request.method} ${path}`);
    if (request.headers.authorization !== AUTHORIZATION) {
      response.writeHead(401).end();
      return;
    }
    if (path.startsWith("applications/")) {
      response.end(JSON.stringify({ channel_ids: ["left-over"], bridge_ids: ["left-bridge"] }));
      return;
    }
    if (request.method === "GET") {
      response.end(JSON.stringify([{ id: "himawari-old-shop" }, { id: "somebody-else" }]));
      return;
    }
    if (request.method === "DELETE") {
      response.writeHead(204).end();
      return;
    }
    if (path === "channels") {
      const [kind = ""] = (url.searchParams.get("endpoint") ?? "").split("/").slice(1);
      this.#rest = [...(recorded.calls[kind] ?? [])].filter(
        ({ channel }) => channel.id === "{app}-shop",
      );
      this.#app = url.searchParams.get("app") ?? "";
      setTimeout(() => this.#tellUntil("StasisStart"), 5);
    }
    if (path === "channels/externalMedia") {
      response.end(JSON.stringify(recorded.externalMedia));
      return;
    }
    response.end("{}");
  });
  #app = "";
  #rest: RecordedEvent[] = [];
  #events: WebSocket | null = null;
  sound: WebSocket | null = null;

  async start(): Promise<string> {
    const sockets = new WebSocketServer({
      server: this.#server,
      handleProtocols: ([first]) => first ?? false,
    });
    sockets.on("connection", (socket, request) => {
      if (request.headers.authorization !== AUTHORIZATION) socket.terminate();
      else if (request.url?.startsWith("/ari/events")) this.#events = socket;
      else if (
        request.url === `/media/${recorded.externalMedia.channelvars.MEDIA_WEBSOCKET_CONNECTION_ID}`
      ) {
        this.sound = socket;
        socket.on("message", (frame: Buffer, binary: boolean) => {
          if (binary) this.heard.push(frame);
          else this.told.push(JSON.parse(frame.toString()));
        });
      }
    });
    await new Promise<void>((resolve) => this.#server.listen(0, "127.0.0.1", resolve));
    servers.push(this.#server);
    return `http://127.0.0.1:${(this.#server.address() as AddressInfo).port}`;
  }

  someoneCalls(): void {
    this.#rest = [...recorded.incoming].filter(({ channel }) => channel.id === "{caller}");
    this.#tellUntil("StasisStart");
  }

  callerGoesOnUntil(last: string): void {
    this.#tellUntil(last);
  }

  listening(): boolean {
    return this.#events?.readyState === this.#events?.OPEN && this.#events !== null;
  }

  stops(): void {
    this.#events?.terminate();
    this.#events = null;
  }

  shopHangsUp(): void {
    this.#tellUntil("ChannelDestroyed");
  }

  played(id: string): void {
    const [done] = recorded.media.filter(({ event }) => event === "MEDIA_BUFFERING_COMPLETED");
    this.sound?.send(JSON.stringify({ ...done, correlation_id: id }));
  }

  #tellUntil(last: string): void {
    for (let event = this.#rest.shift(); event; event = this.#rest.shift()) {
      this.#events?.send(
        JSON.stringify(event).replaceAll("{app}", this.#app).replaceAll("{caller}", "17.1"),
      );
      if (event.type === last) return;
    }
  }
}

async function installed() {
  const asterisk = new RecordedAsterisk();
  const failures: unknown[] = [];
  const lines = new AsteriskPhoneLines({
    url: await asterisk.start(),
    user: "himawari",
    password: async () => "asterisk-password",
    endpoint: (dialedNumber) => `PJSIP/${dialedNumber}/line`,
    ringSeconds: 30,
    incomingApp: "himawari-incoming",
    requestTimeoutMs: 2_000,
    onFailure: (error) => failures.push(error),
  });
  return { asterisk, lines, failures };
}

async function answering() {
  const { asterisk, lines, failures } = await installed();
  const callers: PhoneCaller[] = [];
  const happened: string[] = [];
  stopTaking.push(lines.takeCalls((caller) => callers.push(caller)));
  await vi.waitFor(() => expect(asterisk.listening()).toBe(true));
  asterisk.someoneCalls();
  await vi.waitFor(() => expect(callers).toHaveLength(1));
  const answered = () =>
    (callers[0] as PhoneCaller).answer({
      talking: () => happened.push("talking"),
      quiet: () => happened.push("quiet"),
      sound: () => happened.push("sound"),
      ended: () => happened.push("ended"),
    });
  return { asterisk, failures, callers, happened, answered };
}

async function dialed(number: string) {
  const { asterisk, lines, failures } = await installed();
  const happened: string[] = [];
  const sounds: Uint8Array[] = [];
  const line = await lines.dial(
    { callId: "call-1", number },
    {
      ringing: () => happened.push("ringing"),
      pickedUp: () => happened.push("picked up"),
      sound: (pcm) => sounds.push(pcm),
      ended: (ending: PhoneLineEnding) => happened.push(ending),
    },
  );
  return { asterisk, lines, line, happened, failures, sounds };
}

const seconds = (count: number) => new Uint8Array(count * PHONE_SOUND_RATE * 2);

afterEach(async () => {
  vi.useRealTimers();
  for (const stop of stopTaking.splice(0)) stop();
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    server.close();
  }
});

describe("[ADR-0402] the phone line, against what a real Asterisk answered", () => {
  it("rings, is picked up, and notices that the shop hung up", async () => {
    const { asterisk, happened, failures } = await dialed("bye");
    await vi.waitFor(() => expect(happened).toEqual(["ringing", "picked up"]));
    asterisk.shopHangsUp();
    await vi.waitFor(() => expect(happened.at(-1)).toBe("hung_up"));
    await vi.waitFor(() =>
      expect(asterisk.requests.slice(-3)).toEqual([
        "DELETE channels/himawari-call-1-shop",
        "DELETE channels/himawari-call-1-sound",
        "DELETE bridges/himawari-call-1",
      ]),
    );
    expect(failures).toEqual([]);
  });

  it.each([
    ["busy", ["busy"]],
    ["refused", ["refused"]],
    ["ring", ["ringing", "no_answer"]],
  ])("tells %s apart from a call that was answered", async (number, expected) => {
    const { happened } = await dialed(number);
    await vi.waitFor(() => expect(happened).toEqual(expected));
  });

  it("knows when a line was heard to the end, and how much was heard when it is stopped", async () => {
    vi.useFakeTimers({ toFake: ["performance"] });
    const { asterisk, line, happened } = await dialed("bye");
    await vi.waitFor(() => expect(happened).toContain("picked up"));
    const first = line.play(seconds(2));
    const second = line.play(seconds(1));
    await vi.waitFor(() => expect(asterisk.told).toHaveLength(4));
    expect(Buffer.concat(asterisk.heard).byteLength).toBe(3 * PHONE_SOUND_RATE * 2);
    asterisk.played("1");
    expect(await first).toEqual({ part: 1, whole: true });
    vi.advanceTimersByTime(250);
    line.stop();
    expect(await second).toEqual({ part: 0.25, whole: false });
    await vi.waitFor(() => expect(asterisk.told.at(-1)).toEqual({ command: "FLUSH_MEDIA" }));
  });

  it("holds sound back while Asterisk says it is full", async () => {
    const { asterisk, line, happened } = await dialed("bye");
    await vi.waitFor(() => expect(happened).toContain("picked up"));
    asterisk.sound?.send(JSON.stringify({ event: "MEDIA_XOFF" }));
    await new Promise((resolve) => setTimeout(resolve, 50));
    void line.play(seconds(1));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(asterisk.heard).toHaveLength(0);
    asterisk.sound?.send(JSON.stringify({ event: "MEDIA_XON" }));
    await vi.waitFor(() =>
      expect(Buffer.concat(asterisk.heard).byteLength).toBe(PHONE_SOUND_RATE * 2),
    );
  });

  it("hangs up the shop when the sound breaks off, instead of leaving it on a silent line", async () => {
    const { asterisk, happened, failures } = await dialed("bye");
    await vi.waitFor(() => expect(happened).toContain("picked up"));
    asterisk.sound?.terminate();
    await vi.waitFor(() => expect(happened.at(-1)).toBe("failed"));
    await vi.waitFor(() =>
      expect(asterisk.requests).toContain("DELETE channels/himawari-call-1-shop"),
    );
    expect(failures).toHaveLength(1);
  });

  it("hangs up callers nobody was listening to, answers the next one and hears them talk and leave", async () => {
    const { asterisk, failures, callers, happened, answered } = await answering();
    expect(asterisk.requests).toEqual([
      "GET applications/himawari-incoming",
      "DELETE channels/left-over",
      "DELETE bridges/left-bridge",
    ]);
    expect(callers[0]?.number).toBe("0335411151");
    await answered();
    expect(asterisk.requests.slice(-2)).toEqual([
      "POST channels/17.1/answer",
      "POST bridges/himawari-17.1/addChannel",
    ]);
    asterisk.sound?.send(Buffer.alloc(640));
    await vi.waitFor(() => expect(happened).toEqual(["sound"]));
    asterisk.callerGoesOnUntil("ChannelTalkingFinished");
    await vi.waitFor(() => expect(happened).toEqual(["sound", "talking", "quiet"]));
    asterisk.callerGoesOnUntil("StasisEnd");
    await vi.waitFor(() => expect(happened.at(-1)).toBe("ended"));
    await vi.waitFor(() =>
      expect(asterisk.requests.slice(-3)).toEqual([
        "DELETE channels/17.1",
        "DELETE channels/himawari-17.1-sound",
        "DELETE bridges/himawari-17.1",
      ]),
    );
    expect(failures).toEqual([]);
  });

  it("turns a caller away without answering, and answers nobody who already hung up", async () => {
    const { asterisk, callers, answered } = await answering();
    await callers[0]?.turnAway();
    await vi.waitFor(() => expect(asterisk.requests).toContain("DELETE channels/17.1"));
    await expect(answered()).rejects.toThrow("ASTERISK_CALLER_GONE");
    expect(asterisk.requests).not.toContain("POST channels/17.1/answer");
  });

  it("ends the call and listens again when Asterisk restarts", async () => {
    const { asterisk, failures, callers, happened, answered } = await answering();
    await answered();
    asterisk.stops();
    await vi.waitFor(() => expect(happened).toEqual(["ended"]));
    await vi.waitFor(() => expect(asterisk.listening()).toBe(true), { timeout: 4_000 });
    asterisk.someoneCalls();
    await vi.waitFor(() => expect(callers).toHaveLength(2));
    expect(failures).toHaveLength(1);
  });

  it("hangs up its own calls left over from a restart, and nobody else's", async () => {
    const { asterisk, lines } = await dialed("bye");
    expect(await lines.hangUpLeftOver()).toBe(1);
    expect(asterisk.requests.filter((request) => request.startsWith("DELETE"))).toEqual([
      "DELETE channels/himawari-old-shop",
    ]);
  });
});

describe("[ADR-0402] the machine that listens and speaks", () => {
  function front(phrases: readonly string[]) {
    const sent: (string | Uint8Array)[] = [];
    const happened: unknown[] = [];
    const played: Uint8Array[] = [];
    let part = 1;
    const voice = new PhoneCallFront({
      link: { send: (frame) => sent.push(frame), close: () => happened.push("closed") },
      phrases,
      handlers: {
        shopTalking: () => happened.push("talking"),
        shopQuiet: () => happened.push("quiet"),
        shopWords: (heard) => happened.push(heard),
        gone: () => happened.push("gone"),
      },
    });
    voice.ready.then(
      () => happened.push("ready"),
      () => undefined,
    );
    voice.useLine({
      play: async (pcm) => {
        played.push(pcm);
        return { part, whole: part === 1 };
      },
      stop: () => happened.push("stopped"),
      hangUp: () => happened.push("hung up"),
    });
    const speech = (id: number, size: number) => {
      voice.received(JSON.stringify({ type: "speech", id }));
      voice.received(new Uint8Array(size));
    };
    return {
      voice,
      sent,
      happened,
      played,
      speech,
      onlyPart: (heard: number) => {
        part = heard;
      },
    };
  }

  it("is ready once the fixed phrases are spoken, and then plays them without asking again", async () => {
    const { voice, sent, happened, played, speech } = front(["恐れ入ります。"]);
    expect(happened).toEqual([]);
    speech(1, 10);
    await vi.waitFor(() => expect(happened).toEqual(["ready"]));
    expect(await voice.say("恐れ入ります。")).toEqual({ heard: "恐れ入ります。", whole: true });
    expect(sent).toHaveLength(1);
    expect(played).toHaveLength(1);
  });

  it("plays lines in the order they were said, however fast each was spoken", async () => {
    const { voice, played, speech } = front([]);
    const first = voice.say("一つ目です。");
    const second = voice.say("二つ目です。");
    speech(2, 20);
    speech(1, 10);
    await Promise.all([first, second]);
    expect(played.map(({ byteLength }) => byteLength)).toEqual([10, 20]);
  });

  it("reports only the words that were heard, and nothing for a line that never started", async () => {
    const { voice, speech, onlyPart, happened } = front([]);
    onlyPart(0.5);
    const cut = voice.say("一二三四五六");
    speech(1, 10);
    expect(await cut).toEqual({ heard: "一二三", whole: false });
    const never = voice.say("まだです。");
    voice.stop();
    expect(await never).toEqual({ heard: "", whole: false });
    expect(happened).toContain("stopped");
  });

  it("is never ready when the machine goes away before the fixed phrases are spoken", async () => {
    const { voice, happened } = front(["恐れ入ります。"]);
    voice.disconnected();
    await expect(voice.ready).rejects.toThrow("PHONE_FRONT_GONE");
    expect(happened).toEqual(["gone"]);
  });

  it("can still say goodbye with a phrase it already has after the machine is gone", async () => {
    const { voice, speech, happened } = front(["失礼いたします。"]);
    speech(1, 10);
    const lost = voice.say("これはもう言えません。");
    voice.disconnected();
    await expect(lost).rejects.toThrow("PHONE_FRONT_GONE");
    expect(happened).toContain("gone");
    expect(await voice.say("失礼いたします。")).toMatchObject({ whole: true });
  });

  it("passes on what the shop said, and doubts words that are not marked sure", () => {
    const { voice, happened } = front([]);
    voice.received(JSON.stringify({ type: "talking" }));
    voice.received(JSON.stringify({ type: "quiet" }));
    voice.received(JSON.stringify({ type: "words", words: "7時です。" }));
    expect(happened).toEqual(["talking", "quiet", { words: "7時です。", sure: false }]);
  });
});
