import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { Resolver, resolve4, resolveNs } from "node:dns/promises";
import { readFileSync, writeFileSync } from "node:fs";
import { afterEach, expect, it } from "vitest";
import { ownPort } from "../../packages/runtime-sandbox/test/own-port.ts";
import { startQuickTalker } from "../../test/fixtures/quick-talker.ts";
import { closeVoiceCallServers, voiceCallServer } from "../../test/fixtures/voice-call-server.ts";
import front from "./front.json" with { type: "json" };

const MIC_BYTES_PER_MS = 32;
const LEAD_MS = 1_000;
const GREETING = "你好呀，听得见吗";
const GREETING_MS = 1_900;
const LISTENS_FROM_MS = 3_000;
const QUIET_AFTER_SWAP_MS = 5_000;
const CONNECT_WAIT_MS = 180_000;
const REPLY_WAIT_MS = 60_000;
const TUNNEL_WAIT_MS = 60_000;
const TUNNEL_DOMAIN = "trycloudflare.com";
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
  const address = await new Promise<string>((resolve, reject) => {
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
  await namedEverywhere(new URL(address).hostname);
  return address;
}

async function namedEverywhere(hostname: string): Promise<void> {
  const nameServers = await resolveNs(TUNNEL_DOMAIN);
  const addresses = (await Promise.all(nameServers.map((server) => resolve4(server)))).flat();
  const deadline = Date.now() + TUNNEL_WAIT_MS;
  await Promise.all(
    addresses.map(async (address) => {
      const asks = new Resolver({ timeout: 2_000, tries: 1 });
      asks.setServers([address]);
      while (!(await asks.resolve4(hostname).catch(() => [])).length) {
        if (Date.now() > deadline) throw new Error(`${address} still does not name the tunnel`);
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
    }),
  );
}

it("[ADR-0423] answers at once, then hands the call to the real graphics card and talks over the public internet with the real graphics card without speaking up by itself", async () => {
  const saidPath = needed("VOICE_CALL_SAID");
  const said = readFileSync(saidPath);
  const words = readFileSync(saidPath.replace(/\.pcm$/u, ".txt"), "utf8");
  const spokenMs = Math.round(said.byteLength / MIC_BYTES_PER_MS);
  const port = await ownPort();
  const publicOrigin = await tunnel(port);
  const { places, preferFirstSeconds, startupSeconds } = front.machine;
  const talk = await startQuickTalker(() => "【闲聊】听得见，你说吧。");
  closers.push(() => void talk.close());
  const s = await voiceCallServer({
    port,
    talk,
    handOver: (heard) => heard !== GREETING,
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
  const phone = await s.dial(randomUUID(), s.client, "&voice=phone");
  const arrivals: { readonly at: number; readonly message: unknown }[] = [];
  phone.socket.on("message", (data, binary) => {
    if (!binary) arrivals.push({ at: Date.now() - dialedAt, message: JSON.parse(data.toString()) });
  });
  try {
    await phone.hears("state", ({ state }) => state === "live");
    report["liveMs"] = Date.now() - dialedAt;
    phone.tell({ type: "mic", at: GREETING_MS });
    phone.tell({ type: "heard", from: 0, to: GREETING_MS, text: GREETING, final: true });
    const greeted = await phone.hears("said");
    report["greetedMs"] = Date.now() - dialedAt;
    phone.tell({ type: "played", reply: greeted.reply, playedMs: 1_000 });
    phone.tell({ type: "settled", through: GREETING_MS });
    await phone.hears("state", ({ voice }) => voice === "machine", CONNECT_WAIT_MS);
    report["machineMs"] = Date.now() - dialedAt;
    await new Promise((resolve) => setTimeout(resolve, QUIET_AFTER_SWAP_MS));
    const spokeUp = phone.told.filter(
      (message) => message.type === "speaking" && message.voice === "machine",
    );
    report["spokeUpAfterSwap"] = spokeUp.length;
    expect(spokeUp).toEqual([]);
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
      LISTENS_FROM_MS,
    );
    const kept = await phone.hears(
      "kept",
      ({ ownerMessageId, throughMs }) => ownerMessageId !== null && throughMs > LISTENS_FROM_MS,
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
