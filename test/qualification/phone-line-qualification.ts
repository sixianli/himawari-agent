import { readFile } from "node:fs/promises";
import type {
  PhoneCaller,
  PhoneLine,
  PhoneLineEnding,
  PhoneLineHandlers,
} from "@himawari-agent/application";
import { AsteriskPhoneLines, PHONE_SOUND_RATE } from "@himawari-agent/platform-node";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type WebSocket, WebSocketServer } from "ws";
import settings from "../../scripts/phone-line/phone-line.json" with { type: "json" };

const SHOP_PORT = 9101;
const LOUD = 700;
const NUMBERS = {
  answers: "0300000001",
  hangsUp: "0300000002",
  busy: "0300000003",
  refuses: "0300000004",
  ringsOn: "0300000005",
  callsBack: "0300000006",
};
const passwordFile = process.env["HIMAWARI_PHONE_LINE_PASSWORD_FILE"] ?? "";
const failures: unknown[] = [];
const shops: WebSocket[] = [];
let shopDoor: WebSocketServer;

function awaited<Value>() {
  let resolve: (value: Value) => void = () => undefined;
  const promise = new Promise<Value>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

function tone(milliseconds: number): Uint8Array {
  const samples = (PHONE_SOUND_RATE * milliseconds) / 1000;
  const sound = Buffer.alloc(samples * 2);
  for (let at = 0; at < samples; at += 1)
    sound.writeInt16LE(
      Math.round(8000 * Math.sin((2 * Math.PI * 440 * at) / PHONE_SOUND_RATE)),
      at * 2,
    );
  return sound;
}

function isLoud(sound: Uint8Array): boolean {
  const samples = Buffer.from(sound);
  for (let at = 0; at + 1 < samples.length; at += 2)
    if (Math.abs(samples.readInt16LE(at)) > LOUD) return true;
  return false;
}

function lines(ringSeconds: number, endpoint = settings.endpoint): AsteriskPhoneLines {
  return new AsteriskPhoneLines({
    url: `http://127.0.0.1:${settings.port}`,
    user: settings.user,
    password: async () => (await readFile(passwordFile, "utf8")).trim(),
    endpoint: (number) => endpoint.replace("{number}", number),
    ringSeconds,
    incomingApp: settings.incoming.app,
    requestTimeoutMs: 5000,
    onFailure: (error) => failures.push(error),
  });
}

async function call(
  number: string,
  ringSeconds = settings.ringSeconds,
  endpoint = settings.endpoint,
) {
  const rang = awaited<void>();
  const pickedUp = awaited<void>();
  const heard = awaited<void>();
  const ended = awaited<PhoneLineEnding>();
  const handlers: PhoneLineHandlers = {
    ringing: rang.resolve,
    pickedUp: pickedUp.resolve,
    sound: (pcm) => {
      if (isLoud(pcm)) heard.resolve();
    },
    ended: ended.resolve,
  };
  const line: PhoneLine = await lines(ringSeconds, endpoint).dial(
    { callId: `trial-${number}-${Date.now()}`, number },
    handlers,
  );
  return {
    line,
    rang: rang.promise,
    pickedUp: pickedUp.promise,
    heard: heard.promise,
    ended: ended.promise,
  };
}

describe.skipIf(passwordFile === "")("the installed phone line", () => {
  beforeAll(async () => {
    shopDoor = new WebSocketServer({
      host: "127.0.0.1",
      port: SHOP_PORT,
      handleProtocols: () => "media",
    });
    shopDoor.on("connection", (shop) => shops.push(shop));
    await new Promise((resolve) => shopDoor.once("listening", resolve));
  });
  afterAll(() => {
    shopDoor?.close();
  });

  it("carries sound both ways through the line and hangs up", async () => {
    const calling = await call(NUMBERS.answers);
    await calling.rang;
    await calling.pickedUp;
    await expect.poll(() => shops.length).toBe(1);
    const shop = shops[0] as WebSocket;
    const shopHeard = new Promise<void>((resolve) => {
      shop.on("message", (frame: Buffer, binary: boolean) => {
        if (binary && isLoud(frame)) resolve();
      });
    });
    const shopGone = new Promise((resolve) => shop.once("close", resolve));
    shop.send(JSON.stringify({ command: "START_MEDIA_BUFFERING" }));
    shop.send(tone(500));
    shop.send(JSON.stringify({ command: "STOP_MEDIA_BUFFERING", correlation_id: "shop" }));
    await calling.heard;
    await expect(calling.line.play(tone(500))).resolves.toEqual({ part: 1, whole: true });
    await shopHeard;
    calling.line.hangUp();
    await expect(calling.ended).resolves.toBe("hung_up");
    await shopGone;
  });

  it.each([
    ["the shop hangs up", NUMBERS.hangsUp, "hung_up"],
    ["the shop is on another call", NUMBERS.busy, "busy"],
    ["the shop declines", NUMBERS.refuses, "refused"],
  ])("says so when %s", async (_what, number, ending) => {
    const calling = await call(number);
    await expect(calling.ended).resolves.toBe(ending);
  });

  it("[ADR-0402] rings the practice phone whatever number was asked for", async () => {
    const calling = await call(NUMBERS.busy, settings.ringSeconds, settings.practiceEndpoint);
    await calling.pickedUp;
    await expect(calling.ended).resolves.toBe("hung_up");
  });

  it("stops ringing when nobody picks up", async () => {
    const calling = await call(NUMBERS.ringsOn, 3);
    await calling.rang;
    await expect(calling.ended).resolves.toBe("no_answer");
  });

  it("answers a caller, plays the greeting, and notices when they talk, stop and hang up", async () => {
    const came = awaited<PhoneCaller>();
    const stopTaking = lines(3).takeCalls(came.resolve);
    await new Promise((resolve) => setTimeout(resolve, 500));
    const outside = await call(NUMBERS.callsBack);
    const caller = await came.promise;
    expect(caller.number).toBe("0335411151");
    const talking = awaited<void>();
    const quiet = awaited<void>();
    const heard = awaited<void>();
    const ended = awaited<void>();
    const line = await caller.answer({
      talking: talking.resolve,
      quiet: quiet.resolve,
      sound: (pcm) => {
        if (isLoud(pcm)) heard.resolve();
      },
      ended: ended.resolve,
    });
    await expect(line.play(tone(500))).resolves.toEqual({ part: 1, whole: true });
    await outside.heard;
    await outside.line.play(Buffer.concat([tone(1000), new Uint8Array(tone(2500).byteLength)]));
    await talking.promise;
    await heard.promise;
    await quiet.promise;
    outside.line.hangUp();
    await ended.promise;
    stopTaking();
  });

  it("turns a caller away, and lets nobody in while the server is not listening", async () => {
    const came = awaited<PhoneCaller>();
    const stopTaking = lines(3).takeCalls(came.resolve);
    await new Promise((resolve) => setTimeout(resolve, 500));
    const turnedAway = await call(NUMBERS.callsBack);
    await (await came.promise).turnAway();
    await expect(turnedAway.ended).resolves.toBe("refused");
    stopTaking();
    await new Promise((resolve) => setTimeout(resolve, 500));
    const unheard = await call(NUMBERS.callsBack);
    await expect(unheard.ended).resolves.toBe("no_answer");
  });

  it("leaves nothing behind and reports nothing broken", async () => {
    await expect.poll(() => lines(3).hangUpLeftOver()).toBe(0);
    expect(failures).toEqual([]);
  });
});
