import { randomUUID } from "node:crypto";
import { ExecutionLiveFeed } from "@himawari-agent/application";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { send, signedRequest } from "../fixtures/device-api-harness.ts";
import {
  closeVoiceCallServers,
  connect,
  statusOf,
  until,
  voiceCallServer,
} from "../fixtures/voice-call-server.ts";

afterEach(closeVoiceCallServers);

describe("a voice call over the real device server", () => {
  it("[ADR-0428-D1] every sentence goes to the main conversation, and the phone reads what it writes", async () => {
    const live = new ExecutionLiveFeed();
    const s = await voiceCallServer({ live });
    const callId = randomUUID();
    const phone = await s.dial(callId);
    expect(await phone.hears("state")).toEqual({ type: "state", state: "live", now: "listening" });
    phone.says("明天几点开会");

    const kept = await phone.hears("kept");
    const [message] = await s.messages();
    expect(message).toMatchObject({
      id: kept.ownerMessageId,
      role: "owner",
      text: "明天几点开会",
    });
    expect(message?.runId).not.toBeNull();
    expect(await s.speech([kept.ownerMessageId as string])).toMatchObject([{ callId }]);
    expect(s.wakes()).toBe(1);

    await s.writes("明天上午十点，在三楼开会。记得");
    await phone.hears("saying");
    expect(phone.said()).toEqual(["明天上午十点，在三楼开会。"]);
    await s.answer("明天上午十点，在三楼开会。记得带电脑。");
    await phone.hears("said");
    expect(phone.said().join("")).toBe("明天上午十点，在三楼开会。记得带电脑。");
    expect(phone.states()).toEqual(["listening", "thinking", "speaking"]);

    phone.tell({ type: "end" });
    expect(await phone.hears("ended")).toEqual({ type: "ended", reason: "owner" });
    await until("the end to be written down", () => s.calls()[0]?.endReason);
    expect(s.calls()).toMatchObject([{ callId, endReason: "owner" }]);
    expect(s.reports).toMatchObject([{ reason: "owner", sentences: 1, replies: 1 }]);
    expect(s.failures).toEqual([]);
  }, 30_000);

  it("[ADR-0428-D7] hangs up at once when the main conversation decides to", async () => {
    const s = await voiceCallServer();
    const phone = await s.dial(randomUUID());
    await phone.hears("state");
    phone.says("好吧你退下");
    await phone.hears("kept");
    s.liveCalls.hangUp((await s.messages())[0]?.runId as string);

    expect(await phone.hears("ended")).toEqual({ type: "ended", reason: "owner" });
    expect(phone.said()).toEqual([]);
  }, 30_000);

  it("[ADR-0428-D11] tells how a round ended even when the call never heard news of it", async () => {
    const s = await voiceCallServer({ missesRunNews: true });
    const phone = await s.dial(randomUUID());
    await phone.hears("state");
    phone.says("明天早上有什么安排");
    await phone.hears("kept");
    await s.answer("明天上午十点开会。");
    await phone.hears("said");
    phone.tell({ type: "played", reply: 1, playedMs: 900 });
    phone.says("帮我订明天的票");
    await until("the second", () => phone.told.filter(({ type }) => type === "kept").length === 2);
    await s.fail();
    await phone.hears("said", ({ reply }) => reply === 2);

    expect(phone.said()).toEqual([
      "明天上午十点开会。",
      "这次没答上来。你那句话留在聊天里，点一下就能再试。",
    ]);
    expect((await s.messages()).filter(({ role }) => role === "owner")).toHaveLength(2);
    expect(s.failures).toEqual([]);
  }, 30_000);

  it("[I-261230-cn48] [ADR-0428-D4] reads each word as it is written, however late the news of the round is, so an answer is still said after its first remark was cut short", async () => {
    const s = await voiceCallServer({ missesRunNews: true });
    const phone = await s.dial(randomUUID());
    await phone.hears("state");
    phone.says("仙台明天冷不冷");
    await phone.hears("kept");
    const runId = (await s.messages())[0]?.runId as string;
    await s.writes("我查查仙台。", 1, runId);
    await phone.hears("saying", ({ text }) => text === "我查查仙台。");
    phone.says("查到没有");
    await phone.hears("stop");
    await until("the second", () => phone.told.filter(({ type }) => type === "kept").length === 2);
    await s.writes("明天大风，最高三度", 2, runId);
    await s.answer("我查查仙台。\n\n明天大风，最高三度", runId);
    await phone.hears("said", ({ reply }) => reply === 2);

    expect(phone.said()).toEqual(["我查查仙台。", "明天大风，最高三度"]);
    expect(s.failures).toEqual([]);
  }, 30_000);

  it("keeps the call when the phone's connection drops and comes back, and ends it when another call starts", async () => {
    const s = await voiceCallServer();
    const callId = randomUUID();
    const first = await s.dial(callId);
    await first.hears("state");
    first.socket.terminate();
    const again = await s.dial(callId);
    expect(await again.hears("state")).toMatchObject({ state: "live" });

    const other = await s.dial(randomUUID());
    expect(await again.hears("ended")).toEqual({ type: "ended", reason: "elsewhere" });
    expect(await other.hears("state")).toMatchObject({ state: "live" });
    const late = await s.dial(callId);
    expect(await late.hears("ended")).toEqual({ type: "ended", reason: "elsewhere" });
  }, 30_000);

  it("[I-261230-2bhj] a phone that dials again before the end is written down still hears why it ended", async () => {
    let write: () => void = () => undefined;
    const s = await voiceCallServer({
      endWritten: new Promise((resolve) => {
        write = resolve;
      }),
    });
    const callId = randomUUID();
    const phone = await s.dial(callId);
    await phone.hears("state");
    phone.tell({ type: "end" });
    await phone.hears("ended");
    const again = s.dial(callId);
    setTimeout(write, 200);
    expect(await (await again).hears("ended")).toEqual({ type: "ended", reason: "owner" });
    expect(s.failures).toEqual([]);
  }, 30_000);

  it("[ADR-0365] tells the phone the call is over when the service stops, and does not wait for a phone that has gone quiet", async () => {
    const s = await voiceCallServer();
    const callId = randomUUID();
    const quiet = await s.dial(callId);
    await quiet.hears("state");
    quiet.socket.pause();
    const phone = await s.dial(callId);
    expect(await phone.hears("state")).toMatchObject({ state: "live" });

    await s.stop();
    expect(await phone.hears("ended")).toEqual({ type: "ended", reason: "closing" });
    expect(s.calls()).toMatchObject([{ callId, endReason: "closing" }]);
    expect(s.failures).toEqual([]);
  }, 60_000);

  it("[ADR-0428-D16] rents no graphics card and has no credit to count", async () => {
    const s = await voiceCallServer();
    const usage = await send(
      s.h,
      signedRequest(s.h, s.client, { method: "GET", path: "/api/device/v1/voice/usage" }),
    );
    expect(usage.statusCode).toBe(404);
  }, 30_000);

  it("refuses callers without a device signature, a call without a number, and a front nobody asked for", async () => {
    const s = await voiceCallServer();
    const path = `/api/device/v1/threads/${s.threadId}/voice`;
    const asks = () => `call=${randomUUID()}&voice=phone`;
    expect(await statusOf(connect(s.h, null, s.port, path, asks()))).toBe(401);
    expect(await statusOf(connect(s.h, s.client, s.port, path, "call=1&voice=phone"))).toBe(400);
    expect(await statusOf(connect(s.h, s.client, s.port, path, `call=${randomUUID()}`))).toBe(400);
    expect(
      await statusOf(connect(s.h, s.client, s.port, "/api/device/v1/threads/nobody/voice", asks())),
    ).toBe(404);
    for (const authorization of ["", "Bearer nothing"])
      expect(
        await statusOf(
          new WebSocket(`ws://127.0.0.1:${s.port}/api/device/v1/voice/front`, {
            headers: { host: new URL(s.h.origin).host, authorization },
          }),
        ),
      ).toBe(401);
  }, 30_000);
});
