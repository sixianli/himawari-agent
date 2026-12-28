import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { afterEach, expect, it } from "vitest";
import { ownPort } from "../../packages/runtime-sandbox/test/own-port.ts";
import { closeVoiceCallServers, voiceCallServer } from "../../test/fixtures/voice-call-server.ts";
import front from "./front.json" with { type: "json" };

const MIC_BYTES_PER_MS = 32;
const LEAD_MS = 1_000;
const CONNECT_WAIT_MS = 180_000;
const REPLY_WAIT_MS = 60_000;
const TUNNEL_WAIT_MS = 60_000;
const ANSWER = "提醒设好了，后天早上八点半叫你给王建国打电话。";

function needed(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is missing`);
  return value;
}

const closers: (() => void)[] = [];
afterEach(async () => {
  await closeVoiceCallServers();
  for (const close of closers.splice(0)) close();
});

async function tunnel(port: number): Promise<string> {
  const child = spawn(
    needed("VOICE_CALL_TUNNEL"),
    ["tunnel", "--no-autoupdate", "--url", `http://127.0.0.1:${port}`],
    { stdio: ["ignore", "ignore", "pipe"], env: { PATH: process.env["PATH"], HOME: "/tmp" } },
  );
  closers.push(() => child.kill());
  return new Promise((resolve, reject) => {
    let log = "";
    const late = setTimeout(
      () => reject(new Error(`no tunnel: ${log.slice(-2000)}`)),
      TUNNEL_WAIT_MS,
    );
    child.stderr.on("data", (chunk) => {
      log += String(chunk);
      const address = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/u.exec(log)?.[0];
      if (!address || !log.includes("Registered tunnel connection")) return;
      clearTimeout(late);
      resolve(address);
    });
  });
}

it("[ADR-0365] talks over the public internet with the real graphics card through the real server", async () => {
  const saidPath = needed("VOICE_CALL_SAID");
  const said = readFileSync(saidPath);
  const words = readFileSync(saidPath.replace(/\.pcm$/u, ".txt"), "utf8");
  const spokenMs = Math.round(said.byteLength / MIC_BYTES_PER_MS);
  const port = await ownPort();
  const publicOrigin = await tunnel(port);
  const { places, preferFirstSeconds, startupSeconds } = front.machine;
  const s = await voiceCallServer({
    port,
    classNames: places.map(({ className }) => className),
    preferFirstSeconds,
    startupSeconds,
    frontWaitSeconds: CONNECT_WAIT_MS / 1000,
    modal: {
      publicOrigin,
      credential: `${needed("MODAL_TOKEN_ID")}:${needed("MODAL_TOKEN_SECRET")}`,
    },
  });
  const report: Record<string, unknown> = { words, spokenMs };
  const keep = () =>
    writeFileSync(needed("VOICE_CALL_REPORT"), `${JSON.stringify(report, null, 2)}\n`);
  const dialedAt = Date.now();
  const phone = await s.dial(randomUUID());
  const arrivals: { readonly at: number; readonly message: unknown }[] = [];
  phone.socket.on("message", (data, binary) => {
    if (!binary) arrivals.push({ at: Date.now() - dialedAt, message: JSON.parse(data.toString()) });
  });
  try {
    await phone.hears("state", ({ state }) => state === "live", CONNECT_WAIT_MS);
    report["connectMs"] = Date.now() - dialedAt;
    phone.talkLike(
      {
        said: [
          {
            from: LEAD_MS / 1000,
            to: (LEAD_MS + spokenMs) / 1000,
            text: words,
            phone: words,
          },
        ],
      },
      Buffer.concat([Buffer.alloc(LEAD_MS * MIC_BYTES_PER_MS), said]),
    );
    const kept = await phone.hears(
      "kept",
      ({ ownerMessageId }) => ownerMessageId !== null,
      REPLY_WAIT_MS,
    );
    report["keptMs"] = Date.now() - dialedAt;
    const asked = (await s.messages()).find(({ id }) => id === kept.ownerMessageId);
    expect(asked).toMatchObject({ role: "owner", text: words });
    expect(asked?.runId).not.toBeNull();
    const soundBefore = phone.soundBytes();
    await s.answer(ANSWER);
    const read = await phone.hears(
      "speaking",
      ({ readsMessageId }) => readsMessageId !== null,
      REPLY_WAIT_MS,
    );
    await phone.hears("said", ({ reply }) => reply === read.reply, REPLY_WAIT_MS);
    report["answerSoundBytes"] = phone.soundBytes() - soundBefore;
    expect(phone.soundBytes()).toBeGreaterThan(soundBefore);
    phone.tell({ type: "end" });
    expect(await phone.hears("ended", () => true, REPLY_WAIT_MS)).toEqual({
      type: "ended",
      reason: "owner",
    });
    expect(await s.calls()).toEqual([
      expect.objectContaining({ hourlyMicros: expect.any(Number), endReason: "owner" }),
    ]);
    expect(s.failures).toEqual([]);
  } finally {
    report["arrivals"] = arrivals;
    report["messages"] = await s.messages();
    report["calls"] = await s.calls();
    report["failures"] = s.failures;
    keep();
  }
});
