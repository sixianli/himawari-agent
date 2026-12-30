import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { send, signedRequest } from "../fixtures/device-api-harness.ts";
import { recordedVoiceCall } from "../fixtures/recorded-voice-front.ts";
import {
  closeVoiceCallServers,
  connect,
  statusOf,
  until,
  VOICE_CREDIT_MICROS,
  voiceCallServer,
} from "../fixtures/voice-call-server.ts";

const NEAR = "VoiceFront";
const FAR = "VoiceFrontFar";
const NEAR_AND_FAR = [NEAR, FAR];

afterEach(closeVoiceCallServers);

describe("a voice call over the real device server", () => {
  it("[ADR-0365] carries a recorded call both ways, hands a missed errand to the main conversation, and reads the answer back", async () => {
    const play = recordedVoiceCall("t02");
    const s = await voiceCallServer({ play, handOver: (_said, reply) => reply !== null });
    const callId = randomUUID();
    const phone = await s.dial(callId);
    await phone.hears("state", ({ state }) => state === "live");
    phone.talkLike(play);

    const kept = await phone.hears("kept");
    const said = play.said[0]?.phone as string;
    const [message] = (await s.messages()).filter(({ role }) => role === "owner");
    expect(message).toMatchObject({ id: kept.ownerMessageId, text: said });
    expect(message?.runId).not.toBeNull();
    expect(s.judge.asked.at(-1)?.data["said"]).toBe(said);
    expect((await s.speech([kept.ownerMessageId as string]))[0]).toMatchObject({ callId });
    expect(s.wakes()).toBe(1);
    expect(phone.soundBytes()).toBeGreaterThan(0);
    expect(s.host.micBytes).toBeGreaterThan(0);

    const words = "提醒设好了，后天早上八点半叫你给王建国打电话。";
    await s.answer(words);
    const read = await phone.hears("speaking", ({ readsMessageId }) => readsMessageId !== null);
    const answered = (await s.messages()).find(({ role, runId }) => role === "agent" && runId);
    expect(answered).toMatchObject({ id: read.readsMessageId, text: words });
    expect(s.host.toFront.find(({ role }) => role === "tool")).toMatchObject({
      text: `result done\n${words}`,
      spoken: words,
    });

    s.h.clock.set("2026-11-12T00:02:00.000Z");
    phone.tell({ type: "end" });
    expect(await phone.hears("ended")).toEqual({ type: "ended", reason: "owner" });
    await until("the front to be closed", () =>
      s.host.toFront.some(({ type }) => type === "session.end"),
    );
    const usage = await send(
      s.h,
      signedRequest(s.h, s.client, { method: "GET", path: "/api/device/v1/voice/usage" }),
    );
    expect(usage.statusCode, usage.body).toBe(200);
    expect(usage.json()).toEqual({
      spokenSeconds: 120,
      leftSeconds: expect.any(Number),
      usedMicros: Math.ceil((240 / 3600) * s.host.hourly),
      creditMicros: VOICE_CREDIT_MICROS,
      usedUp: false,
      resetsAt: "2026-12-01T00:00:00.000Z",
    });
    await expect
      .poll(s.calls, { timeout: 10_000 })
      .toEqual([
        expect.objectContaining({ callId, hourlyMicros: s.host.hourly, endReason: "owner" }),
      ]);
    expect(s.failures).toEqual([]);
  }, 40_000);

  it("[ADR-0365-D1] 显卡前台自己说要转交，判断是随口聊的话就不开任务，话照样留在聊天里", async () => {
    const play = recordedVoiceCall("t04");
    const s = await voiceCallServer({ play, handOver: () => false });
    const phone = await s.dial(randomUUID());
    await phone.hears("state", ({ state }) => state === "live");
    phone.talkLike(play);

    const kept = await phone.hears("kept");
    const [message] = (await s.messages()).filter(({ role }) => role === "owner");
    expect(message).toMatchObject({ id: kept.ownerMessageId, runId: null });
    expect(s.wakes()).toBe(0);
    expect(s.failures).toEqual([]);
  }, 60_000);

  it("[ADR-0417] a call speaks by the Soul as it stands when the call starts, after the call's own rules", async () => {
    let soul = "说话\n先给结论。";
    const s = await voiceCallServer({ play: recordedVoiceCall("t02"), soul: () => soul });
    soul = "说话\n只说结论。";
    const phone = await s.dial(randomUUID());
    await phone.hears("state", ({ state }) => state === "live");
    const told = s.host.toFront.map(({ memories }) => memories).find(Array.isArray) as string[];
    expect(told.at(-1)).toContain("说话 只说结论。");
    expect(told.join("\n")).not.toContain("先给结论。");
    expect(told.length).toBeGreaterThan(1);
    expect(s.failures).toEqual([]);
  }, 40_000);

  it("[ADR-0365] sends the first sentence straight to the main conversation while the graphics card is still starting", async () => {
    let open: () => void = () => undefined;
    const starting = new Promise<void>((resolve) => {
      open = resolve;
    });
    const s = await voiceCallServer({ before: () => starting });
    const phone = await s.dial(randomUUID());
    expect(await phone.hears("state")).toEqual({ type: "state", state: "connecting" });
    phone.tell({ type: "mic", at: 2000 });
    phone.tell({ type: "heard", from: 100, to: 1900, text: "明天早上有什么安排？", final: true });
    phone.tell({ type: "settled", through: 2000 });
    await phone.hears("kept");
    expect(await s.messages()).toMatchObject([{ role: "owner", text: "明天早上有什么安排？" }]);
    await s.answer("明天上午十点开会。");
    open();
    await phone.hears("state", ({ state }) => state === "live");
    await phone.hears("speaking", ({ readsMessageId }) => readsMessageId !== null);
    expect(s.host.toFront.filter(({ type }) => type === "input.text")).toMatchObject([
      { role: "user", text: "[USER TEXT #1]\n明天早上有什么安排？" },
      { role: "tool", spoken: "明天上午十点开会。" },
    ]);
  }, 30_000);

  it("[ADR-0365] tells how an errand ended even when it ended before the call heard of it", async () => {
    const s = await voiceCallServer({ missesRunNews: true });
    const phone = await s.dial(randomUUID());
    await phone.hears("state", ({ state }) => state === "live");
    const ask = async (from: number, text: string, count: number) => {
      phone.tell({ type: "mic", at: from + 2000 });
      phone.tell({ type: "heard", from, to: from + 1900, text, final: true });
      phone.tell({ type: "settled", through: from + 2000 });
      await until(text, () => phone.told.filter(({ type }) => type === "kept").length === count);
    };
    const results = () =>
      s.host.toFront.filter(({ role }) => role === "tool").map(({ text }) => text);

    await ask(0, "明天早上有什么安排？", 1);
    await s.answer("明天上午十点开会。");
    await until("the answer", () => results().length === 1);
    await ask(5000, "帮我订明天的票。", 2);
    await s.fail();
    await until("the failure", () => results().length === 2);

    expect(results()).toEqual([
      "result done\n明天上午十点开会。",
      expect.stringMatching(/^result failed/u),
    ]);
    expect(s.failures).toEqual([]);
  }, 30_000);

  it("keeps the call when the phone's connection drops and comes back, and ends it when another call starts", async () => {
    const s = await voiceCallServer();
    const callId = randomUUID();
    const first = await s.dial(callId);
    await first.hears("state", ({ state }) => state === "live");
    first.socket.terminate();
    const again = await s.dial(callId);
    expect(await again.hears("state")).toEqual({ type: "state", state: "live" });
    expect(s.host.tickets).toHaveLength(1);

    const other = await s.dial(randomUUID());
    expect(await again.hears("ended")).toEqual({ type: "ended", reason: "elsewhere" });
    await other.hears("state", ({ state }) => state === "live");
    expect(s.host.tickets).toHaveLength(2);

    const late = await s.dial(callId);
    expect(await late.hears("ended")).toEqual({ type: "ended", reason: "elsewhere" });
    expect(s.host.tickets).toHaveLength(2);
  }, 30_000);

  it("[ADR-0365] tells the phone the call is over when the service stops, and does not wait for a phone that has gone quiet", async () => {
    const s = await voiceCallServer();
    const callId = randomUUID();
    const quiet = await s.dial(callId);
    await quiet.hears("state", ({ state }) => state === "live");
    quiet.socket.pause();
    const phone = await s.dial(callId);
    expect(await phone.hears("state")).toEqual({ type: "state", state: "live" });

    await s.stop();
    expect(await phone.hears("ended")).toEqual({ type: "ended", reason: "closing" });
    expect(await s.calls()).toEqual([expect.objectContaining({ callId, endReason: "closing" })]);
    expect(s.failures).toEqual([]);
  }, 60_000);

  it("starts no graphics card once the month's credit is used up, and stops a running call when Modal says it is", async () => {
    const s = await voiceCallServer();
    const metered = async (call: string, micros: number) => {
      while ((await s.calls()).find(({ callId }) => callId === call)?.meteredMicros !== micros)
        await new Promise((resolve) => setTimeout(resolve, 20));
    };
    const [firstCall, secondCall] = [randomUUID(), randomUUID()];
    const phone = await s.dial(firstCall);
    await phone.hears("state", ({ state }) => state === "live");
    await metered(firstCall, 0);
    s.host.spent = { meteredMicros: 0, billedMicros: 10_000 };
    s.host.leave();
    expect(await phone.hears("ended")).toEqual({ type: "ended", reason: "credit" });

    s.host.spent = { meteredMicros: VOICE_CREDIT_MICROS, billedMicros: 0 };
    const measured = await s.dial(secondCall);
    expect(await measured.hears("ended")).toEqual({ type: "ended", reason: "credit" });
    expect(s.host.tickets).toHaveLength(2);
    await metered(secondCall, VOICE_CREDIT_MICROS);

    const refused = await s.dial(randomUUID());
    expect(await refused.hears("ended")).toEqual({ type: "ended", reason: "credit" });
    expect(s.host.tickets).toHaveLength(2);
  }, 30_000);

  it("says the call failed when the graphics card cannot be started, and keeps what was said in the conversation", async () => {
    const s = await voiceCallServer({
      before: async () => {
        await new Promise((resolve) => setTimeout(resolve, 300));
        throw new Error("no graphics card today");
      },
    });
    const phone = await s.dial(randomUUID());
    phone.tell({ type: "mic", at: 1000 });
    phone.tell({ type: "heard", from: 100, to: 900, text: "帮我查一下天气。", final: true });
    expect(await phone.hears("ended")).toEqual({ type: "ended", reason: "failed" });
    await until("the words to be kept", () => s.wakes() > 0);
    expect(await s.messages()).toMatchObject([{ role: "owner", text: "帮我查一下天气。" }]);
    expect(s.failures).toContain("front: Error: no graphics card today");
  }, 30_000);

  it("[ADR-0393] starts two graphics cards, talks through the one that answers first and turns the other away", async () => {
    let letSlowOneIn: () => void = () => undefined;
    const slow = new Promise<void>((resolve) => {
      letSlowOneIn = resolve;
    });
    const s = await voiceCallServer({
      classNames: NEAR_AND_FAR,
      before: (attempt) => (attempt === 1 ? slow : Promise.resolve()),
    });
    const callId = randomUUID();
    const phone = await s.dial(callId);
    await phone.hears("state", ({ state }) => state === "live");
    expect(s.host.tickets).toHaveLength(2);
    expect(s.host.stops).toBe(0);
    letSlowOneIn();
    await until("the slower card to be turned away", () => s.host.turnedAway === 1);
    expect(s.host.toFront.filter(({ type }) => type === "session.start")).toHaveLength(1);
    phone.tell({ type: "end" });
    expect(await phone.hears("ended")).toEqual({ type: "ended", reason: "owner" });
    expect(s.host.stops).toBe(0);
    expect(s.failures).toEqual([]);
  }, 30_000);

  it("[ADR-0393] goes on with the other graphics card when one cannot start, and fails only when neither can", async () => {
    const one = await voiceCallServer({
      classNames: NEAR_AND_FAR,
      before: async (attempt) => {
        if (attempt === 1) throw new Error("no graphics card here");
        await new Promise((resolve) => setTimeout(resolve, 200));
      },
    });
    const phone = await one.dial(randomUUID());
    await phone.hears("state", ({ state }) => state === "live");
    expect(one.failures).toEqual(["front: Error: no graphics card here"]);

    const none = await voiceCallServer({
      classNames: NEAR_AND_FAR,
      before: async (attempt) => {
        throw new Error(`no graphics card ${attempt}`);
      },
    });
    const unlucky = await none.dial(randomUUID());
    expect(await unlucky.hears("ended")).toEqual({ type: "ended", reason: "failed" });
    expect(none.failures).toEqual([
      "front: Error: no graphics card 1",
      "front: Error: no graphics card 2",
      "front: Error: VOICE_FRONT_FAILED",
    ]);
  }, 30_000);

  it("[ADR-0404] turns both graphics cards away when the owner hangs up before either answers, without cutting off their start", async () => {
    const s = await voiceCallServer({
      classNames: NEAR_AND_FAR,
      before: () => new Promise((resolve) => setTimeout(resolve, 500)),
    });
    const phone = await s.dial(randomUUID());
    await until("both cards to be asked for", () => s.host.tickets.length === 2);
    phone.tell({ type: "end" });
    await phone.hears("ended");
    await until("both cards to be turned away", () => s.host.turnedAway === 2);
    expect(s.host.stops).toBe(0);
    expect(s.host.toFront).toEqual([]);
  }, 30_000);

  describe("[ADR-0404] a near graphics card and a far one", () => {
    const later = (milliseconds: number) =>
      new Promise<void>((resolve) => setTimeout(resolve, milliseconds));

    it("talks through the near one when it is ready in time, even when the far one was ready first", async () => {
      const s = await voiceCallServer({
        classNames: NEAR_AND_FAR,
        preferFirstSeconds: 20,
        before: (_, className) => (className === NEAR ? later(600) : Promise.resolve()),
      });
      const phone = await s.dial(randomUUID());
      await phone.hears("state", ({ state }) => state === "live");
      expect(s.host.talkedThrough).toEqual([NEAR]);
      await until("the far card to be stopped", () => s.host.stops === 1);
      expect(s.failures).toEqual([]);
    }, 30_000);

    it("takes the far one once the near one has had its time, and turns the near one away", async () => {
      let letNearIn: () => void = () => undefined;
      const near = new Promise<void>((resolve) => {
        letNearIn = resolve;
      });
      const s = await voiceCallServer({
        classNames: NEAR_AND_FAR,
        preferFirstSeconds: 1,
        before: (_, className) => (className === NEAR ? near : Promise.resolve()),
      });
      const dialed = Date.now();
      const phone = await s.dial(randomUUID());
      await phone.hears("state", ({ state }) => state === "live");
      expect(Date.now() - dialed).toBeGreaterThanOrEqual(900);
      expect(s.host.talkedThrough).toEqual([FAR]);
      letNearIn();
      await until("the near card to be turned away", () => s.host.turnedAway === 1);
      expect(s.host.talkedThrough).toEqual([FAR]);
      expect(s.failures).toEqual([]);
    }, 30_000);

    it("lets one that nobody took finish starting, and stops it only when it never does", async () => {
      const s = await voiceCallServer({
        classNames: NEAR_AND_FAR,
        startupSeconds: 2,
        before: (_, className) => (className === NEAR ? new Promise(() => undefined) : later(0)),
      });
      const phone = await s.dial(randomUUID());
      await phone.hears("state", ({ state }) => state === "live");
      await later(1000);
      expect(s.host.stops).toBe(0);
      await until("the near card to be stopped", () => s.host.stops === 1);
      phone.tell({ type: "end" });
      expect(await phone.hears("ended")).toEqual({ type: "ended", reason: "owner" });
      expect(s.failures).toEqual([]);
    }, 30_000);

    it("does not stop one that left by itself", async () => {
      const s = await voiceCallServer({
        classNames: NEAR_AND_FAR,
        startupSeconds: 1,
        before: (_, className) => later(className === NEAR ? 400 : 0),
      });
      const phone = await s.dial(randomUUID());
      await phone.hears("state", ({ state }) => state === "live");
      await until("the near card to be turned away", () => s.host.turnedAway === 1);
      await later(1500);
      expect(s.host.stops).toBe(0);
    }, 30_000);

    it("does not wait for a near one that cannot start", async () => {
      const s = await voiceCallServer({
        classNames: NEAR_AND_FAR,
        preferFirstSeconds: 3600,
        before: async (_, className) => {
          if (className === FAR) return;
          await later(300);
          throw new Error("no graphics card nearby");
        },
      });
      const phone = await s.dial(randomUUID());
      await phone.hears("state", ({ state }) => state === "live");
      expect(s.host.talkedThrough).toEqual([FAR]);
      expect(s.failures).toEqual(["front: Error: no graphics card nearby"]);
    }, 30_000);

    it("still talks through the near one when the far one leaves while it is being held", async () => {
      let letNearIn: () => void = () => undefined;
      const near = new Promise<void>((resolve) => {
        letNearIn = resolve;
      });
      const s = await voiceCallServer({
        classNames: NEAR_AND_FAR,
        preferFirstSeconds: 20,
        before: (_, className) => (className === NEAR ? near : Promise.resolve()),
      });
      const phone = await s.dial(randomUUID());
      await until("the far card to dial back", () => s.host.dialedBack === 1);
      await later(200);
      s.host.leave();
      await until("the far card to be given up", () => s.failures.length === 1);
      letNearIn();
      await phone.hears("state", ({ state }) => state === "live");
      expect(s.host.talkedThrough).toEqual([NEAR]);
      expect(s.failures).toEqual(["front: Error: VOICE_FRONT_LEFT_EARLY"]);
    }, 30_000);

    it("stops the held far one and turns the near one away when the owner hangs up", async () => {
      const s = await voiceCallServer({
        classNames: NEAR_AND_FAR,
        preferFirstSeconds: 20,
        before: (_, className) => (className === NEAR ? later(800) : Promise.resolve()),
      });
      const phone = await s.dial(randomUUID());
      await until("the far card to dial back", () => s.host.dialedBack === 1);
      phone.tell({ type: "end" });
      expect(await phone.hears("ended")).toEqual({ type: "ended", reason: "owner" });
      await until("the far card to be stopped", () => s.host.stops === 1);
      await until("the near card to be turned away", () => s.host.turnedAway === 1);
      expect(s.host.talkedThrough).toEqual([]);
      expect(s.failures).toEqual([]);
    }, 30_000);
  });

  it("refuses callers without a device signature, a front without its one-time ticket, and a call without a number", async () => {
    const s = await voiceCallServer();
    const path = `/api/device/v1/threads/${s.threadId}/voice`;
    expect(await statusOf(connect(s.h, null, s.port, path, `call=${randomUUID()}`))).toBe(401);
    expect(await statusOf(connect(s.h, s.client, s.port, path, "call=1"))).toBe(400);
    expect(
      await statusOf(
        connect(
          s.h,
          s.client,
          s.port,
          "/api/device/v1/threads/nobody/voice",
          `call=${randomUUID()}`,
        ),
      ),
    ).toBe(404);
    const phone = await s.dial(randomUUID());
    await phone.hears("state", ({ state }) => state === "live");
    for (const authorization of ["", "Bearer nothing", `Bearer ${s.host.tickets[0]}`])
      expect(
        await statusOf(
          new WebSocket(`ws://127.0.0.1:${s.port}/api/device/v1/voice/front`, {
            headers: { host: new URL(s.h.origin).host, authorization },
          }),
        ),
      ).toBe(401);
    expect(s.host.tickets).toHaveLength(1);
  }, 30_000);
});
