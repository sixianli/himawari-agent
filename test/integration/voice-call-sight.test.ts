import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { send, signedRequest } from "../fixtures/device-api-harness.ts";
import { closeVoiceCallServers, voiceCallServer } from "../fixtures/voice-call-server.ts";

const PATH = "/api/device/v1/voice/pictures";
const MARK = "PICTURE-BYTES-THAT-MUST-NOT-STAY";

afterEach(closeVoiceCallServers);

function jpeg(mark: string): Buffer {
  return Buffer.concat([
    Buffer.from([0xff, 0xd8, 0xff]),
    Buffer.from(`${MARK}:${mark}`),
    Buffer.from([0xff, 0xd9]),
  ]);
}

function filesUnder(directory: string): string[] {
  return readdirSync(directory).flatMap((name) => {
    const file = path.join(directory, name);
    const found = statSync(file);
    return found.isDirectory() ? filesUnder(file) : found.isFile() ? [file] : [];
  });
}

async function showing(sees = true) {
  const s = await voiceCallServer({ sees });
  const callId = randomUUID();
  const phone = await s.dial(callId);
  await phone.hears("state");
  const show = (at: number, options: { call?: string; body?: Buffer; type?: string } = {}) =>
    send(
      s.h,
      signedRequest(s.h, s.client, {
        method: "POST",
        path: PATH,
        query: `call=${options.call ?? callId}&at=${at}&width=1080&height=1920&scale=0.5&covered=0,0,1080,60`,
        body: options.body ?? jpeg(String(at)),
        contentType: options.type ?? "image/jpeg",
      }),
    );
  return { s, phone, show };
}

describe("[ADR-0401] the pictures a phone shows during a call, over the real device server", () => {
  it("[ADR-0401-D11] keeps pictures in memory only, never in a file", async () => {
    const { s, show } = await showing();
    expect((await show(1000)).statusCode).toBe(204);
    expect((await show(2000)).statusCode).toBe(204);

    const kept = filesUnder(s.h.stateRoot).filter((file) => {
      const bytes = readFileSync(file);
      return (
        bytes.includes(MARK) || bytes.includes(Buffer.from(MARK).toString("base64").slice(0, 40))
      );
    });
    expect(kept).toEqual([]);
  }, 40_000);

  it("REVERSE: takes no picture while showing is turned off", async () => {
    const { show } = await showing(false);
    expect((await show(1000)).statusCode).toBe(409);
  }, 40_000);

  it("tells the phone what to black out, and keeps the words nowhere", async () => {
    const { s } = await showing();
    const written = "tiger2024xq";
    const line = (text: string, y: number) => ({ text, x: 40, y, width: 400, height: 40 });
    const ask = (body: object) =>
      send(
        s.h,
        signedRequest(s.h, s.client, {
          method: "POST",
          path: `${PATH}/words`,
          body: Buffer.from(JSON.stringify(body)),
        }),
      );
    const picture = { width: 1000, height: 1400 };

    const found = await ask({
      ...picture,
      lines: [line("咖啡馆", 60), line("WiFi 密码", 200), line(written, 270)],
    });
    expect(found.statusCode).toBe(200);
    const { covered } = JSON.parse(found.body) as {
      covered: { x: number; y: number; width: number; height: number }[];
    };
    const hides = (y: number) =>
      covered.some((area) => area.x <= 40 && area.y <= y && area.y + area.height >= y + 40);
    expect([hides(60), hides(270)]).toEqual([false, true]);

    const plain = await ask({ ...picture, lines: [line("牛奶 1000ml", 60)] });
    expect(JSON.parse(plain.body)).toEqual({ covered: [] });
    expect((await ask({ ...picture })).statusCode).toBe(400);
    expect((await ask({ ...picture, lines: [{ text: "x" }] })).statusCode).toBe(400);
    expect(
      filesUnder(s.h.stateRoot).filter((file) => readFileSync(file).includes(written)),
    ).toEqual([]);
  }, 40_000);

  it("takes pictures only for the call that is live, only whole JPEGs, and only from a signed device", async () => {
    const { s, show } = await showing();

    expect((await show(1, { call: randomUUID() })).statusCode).toBe(409);
    expect((await show(1, { body: Buffer.from("GIF89a") })).statusCode).toBe(415);
    expect((await show(1, { body: jpeg("cut").subarray(0, -2) })).statusCode).toBe(415);
    expect((await show(1, { type: "image/png" })).statusCode).toBe(415);
    expect((await show(1, { body: Buffer.alloc(1_100_000, 1) })).statusCode).toBe(413);
    const unsigned = await s.h.app.inject({
      method: "POST",
      url: `${PATH}?call=${randomUUID()}&at=1&width=1&height=1&scale=1`,
      headers: { host: new URL(s.h.origin).host, "content-type": "image/jpeg" },
      payload: jpeg("x"),
    });
    expect(unsigned.statusCode).toBe(401);
  }, 40_000);
});
