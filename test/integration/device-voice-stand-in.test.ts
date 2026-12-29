import { randomUUID } from "node:crypto";
import { ExecutionLiveFeed } from "@himawari-agent/application";
import { VOICE_STAND_IN, VOICE_STAND_IN_MARKS } from "@himawari-agent/prompt-catalog";
import { afterEach, describe, expect, it } from "vitest";
import { type QuickTalker, startQuickTalker } from "../fixtures/quick-talker.ts";
import {
  humanVoiceFromTheMicrophone,
  lowThenHighFromTheMicrophone,
  toneSpeech,
  windFromTheMicrophone,
} from "../fixtures/tone-speech.ts";
import {
  closeVoiceCallServers,
  until,
  VOICE_CREDIT_MICROS,
  voiceCallServer,
} from "../fixtures/voice-call-server.ts";

const SPEAKS_ITSELF = "&voice=phone";
const talkers: QuickTalker[] = [];
const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  await closeVoiceCallServers();
  await Promise.all(talkers.splice(0).map((talker) => talker.close()));
  await Promise.all(cleanups.splice(0).map((clean) => clean()));
});

async function talker(answer: Parameters<typeof startQuickTalker>[0]): Promise<QuickTalker> {
  const started = await startQuickTalker(answer);
  talkers.push(started);
  return started;
}

type Server = Awaited<ReturnType<typeof voiceCallServer>>;
type Phone = Awaited<ReturnType<Server["dial"]>>;

function says(phone: Phone, from: number, text: string): void {
  phone.tell({ type: "mic", at: from + 2_000 });
  phone.tell({ type: "heard", from, to: from + 1_900, text, final: true });
}

async function hearsOut(phone: Phone, matches: (text: string) => boolean): Promise<string> {
  const spoken = (reply: number) =>
    phone.told
      .flatMap((message) =>
        message.type === "saying" && message.reply === reply ? [message.text] : [],
      )
      .join("");
  const { reply } = await phone.hears("said", (message) => matches(spoken(message.reply)));
  phone.tell({ type: "played", reply, playedMs: 1_000 });
  return spoken(reply);
}

describe("一点就聊：手机先陪着说，显卡在后面开", () => {
  it("[ADR-0423] answers before any graphics card is up, hands the errand over once, then lets the graphics card take over with what was said", async () => {
    let open: () => void = () => undefined;
    const starting = new Promise<void>((resolve) => {
      open = resolve;
    });
    const talk = await talker((said) =>
      said.includes("提醒") ? "【转交】好，我看一下。" : "【闲聊】你好呀，听得见。",
    );
    const s = await voiceCallServer({
      talk,
      before: () => starting,
      handOver: (said) => said.includes("提醒"),
    });
    const phone = await s.dial(randomUUID(), s.client, SPEAKS_ITSELF);
    expect(await phone.hears("state", ({ state }) => state === "live")).toEqual({
      type: "state",
      state: "live",
      voice: "phone",
      why: null,
    });
    says(phone, 0, "你好，听得见吗");
    expect(await hearsOut(phone, (text) => text.includes("听得见"))).toBe("你好呀，听得见。");
    says(phone, 3_000, "提醒我后天八点打电话");
    await hearsOut(phone, (text) => text.includes("看一下"));
    phone.tell({ type: "settled", through: 5_000 });
    await phone.hears("kept", ({ reply }) => reply === 2);
    expect(
      (await s.messages()).filter(({ role }) => role === "owner").map(({ text }) => text),
    ).toEqual(["你好，听得见吗", "提醒我后天八点打电话"]);
    await s.answer("后天八点会提醒你。");
    expect(await hearsOut(phone, (text) => text.includes("后天八点"))).toBe("后天八点会提醒你。");
    expect(phone.soundBytes()).toBe(0);
    expect(s.wakes()).toBe(1);

    open();
    await phone.hears("state", ({ voice }) => voice === "machine");
    const [start] = s.host.toFront.filter(({ type }) => type === "session.start");
    expect(String(start?.["scene_instructions"])).toContain("用户：提醒我后天八点打电话");
    expect(String(start?.["scene_instructions"])).toContain("后天八点会提醒你。");
    expect(talk.used).toEqual(
      Array.from({ length: 2 }, () =>
        expect.objectContaining({ purpose: "other", inputTokens: 40, outputTokens: 12 }),
      ),
    );
    expect(talk.asked.at(1)?.map(({ role }) => role)).toEqual([
      "system",
      "user",
      "assistant",
      "user",
    ]);
    expect(s.failures).toEqual([]);
  }, 40_000);

  it("[I-261229-diyc] reads the first sentence aloud while the answer is still being written, and never twice", async () => {
    const talk = await talker(() => "【转交】好，我看一下。");
    const s = await voiceCallServer({
      talk,
      live: new ExecutionLiveFeed(),
      before: () => new Promise(() => undefined),
    });
    const phone = await s.dial(randomUUID(), s.client, SPEAKS_ITSELF);
    await phone.hears("state", ({ state }) => state === "live");
    says(phone, 0, "周六上野有什么展");
    await hearsOut(phone, (text) => text.includes("看一下"));
    phone.tell({ type: "settled", through: 2_000 });
    await until("the errand", () => s.wakes() === 1);
    await s.writes("周六有两个展。第一个");
    const early = await phone.hears("saying", ({ text }) => text.includes("两个展"));
    expect(early.text).toBe("周六有两个展。");
    expect((await s.messages()).some(({ text }) => text?.includes("两个展"))).toBe(false);
    await s.writes("周六有两个展。第一个是浮世绘。");
    await s.answer("周六有两个展。第一个是浮世绘。");
    const whole = await hearsOut(phone, (text) => text.includes("浮世绘"));
    expect(whole).toBe("周六有两个展。第一个是浮世绘。");
    expect(s.failures).toEqual([]);
  }, 40_000);

  it("[I-261229-x8tf] neither answers nor keeps words meant for someone else in the room, and goes on with the owner", async () => {
    const talk = await talker((said) =>
      said.includes("积木") ? "【闲聊】哇，搭得真高。" : "【闲聊】在呢，你说。",
    );
    const s = await voiceCallServer({
      talk,
      before: () => new Promise(() => undefined),
      handOver: () => false,
      forOthers: (said) => said.includes("积木"),
    });
    const phone = await s.dial(randomUUID(), s.client, SPEAKS_ITSELF);
    await phone.hears("state", ({ state }) => state === "live");
    says(phone, 0, "舅舅快看我搭的积木");
    phone.tell({ type: "settled", through: 2_000 });
    const dropped = await phone.hears("kept", () => true);
    expect(dropped).toMatchObject({ ownerMessageId: null, replyMessageId: null });
    says(phone, 3_000, "在不在");
    expect(await hearsOut(phone, (text) => text.includes("在呢"))).toBe("在呢，你说。");
    phone.tell({ type: "settled", through: 5_000 });
    await phone.hears("kept", ({ ownerMessageId }) => ownerMessageId !== null);
    expect((await s.messages()).map(({ text }) => text)).toEqual(["在不在", "在呢，你说。"]);
    expect(
      phone.told.flatMap((message) => (message.type === "saying" ? [message.text] : [])).join(""),
    ).toBe("在呢，你说。");
    expect(JSON.stringify(talk.asked.at(-1))).not.toContain("积木");
    expect(s.failures).toEqual([]);
  }, 40_000);

  it("[ADR-0417] speaks by the Soul on the phone too, after its own rules, and keeps the same one for the whole call", async () => {
    let soul = "说话\n先给结论。";
    const talk = await talker(() => "【闲聊】在呢。");
    const s = await voiceCallServer({
      talk,
      soul: () => soul,
      before: async () => {
        throw new Error("no graphics card today");
      },
    });
    const systems = () => talk.asked.map(([system]) => String(system?.content));
    const phone = await s.dial(randomUUID(), s.client, SPEAKS_ITSELF);
    await phone.hears("state", ({ state }) => state === "live");
    says(phone, 0, "在吗");
    await hearsOut(phone, (text) => text.includes("在呢"));
    soul = "说话\n只说结论。";
    says(phone, 3_000, "还在吗");
    await phone.hears("said", ({ reply }) => reply === 2);
    const [first, second] = systems();
    expect(first?.startsWith(VOICE_STAND_IN.text)).toBe(true);
    expect(first).toContain("说话 先给结论。");
    expect(second).toBe(first);
  }, 40_000);

  it("[I-261229-dft1] an answer it has read out is closed with silence, so the next stray word does not make it read the answer again", async () => {
    const talk = await talker((said) =>
      said.includes("末班车") ? "【转交】我去看看。" : "【闲聊】没听清，再说一遍？",
    );
    const s = await voiceCallServer({
      talk,
      before: () => new Promise(() => undefined),
      handOver: (said) => said.includes("末班车"),
    });
    const phone = await s.dial(randomUUID(), s.client, SPEAKS_ITSELF);
    await phone.hears("state", ({ state }) => state === "live");
    says(phone, 0, "末班车几点");
    await hearsOut(phone, (text) => text.includes("去看看"));
    phone.tell({ type: "settled", through: 2_000 });
    await phone.hears("kept");
    await s.answer("十一点五十二分。");
    await hearsOut(phone, (text) => text.includes("十一点五十二分"));
    says(phone, 6_000, "Oh.");
    await hearsOut(phone, (text) => text.includes("没听清"));
    const asked = talk.asked.at(-1) ?? [];
    expect(asked.slice(-3)).toEqual([
      expect.objectContaining({
        role: "user",
        content: expect.stringContaining("（结果）十一点五十二分。"),
      }),
      expect.objectContaining({ role: "assistant", content: VOICE_STAND_IN_MARKS.staysQuiet }),
      expect.objectContaining({ role: "user", content: "Oh." }),
    ]);
    expect(String(asked[0]?.content)).toContain(
      `已经念过了，你只写${VOICE_STAND_IN_MARKS.staysQuiet}`,
    );
  }, 40_000);

  it("[I-261229-dft1] a reply that says it is already done is never spoken, and the words still reach the main model", async () => {
    const talk = await talker((said) =>
      said.includes("过敏") ? "【转交】好，这个我记住了。" : "【闲聊】在呢。",
    );
    const s = await voiceCallServer({
      talk,
      before: () => new Promise(() => undefined),
      handOver: (said) => said.includes("过敏"),
      claims: (reply) => reply.includes("记住了"),
    });
    const phone = await s.dial(randomUUID(), s.client, SPEAKS_ITSELF);
    await phone.hears("state", ({ state }) => state === "live");
    says(phone, 0, "我对虾过敏");
    phone.tell({ type: "settled", through: 2_000 });
    await phone.hears("kept");
    await s.answer("虾过敏记下了。");
    await hearsOut(phone, (text) => text.includes("虾过敏记下了"));
    says(phone, 6_000, "在吗");
    await hearsOut(phone, (text) => text.includes("在呢"));
    expect(
      phone.told.flatMap((message) => (message.type === "saying" ? [message.text] : [])).join(""),
    ).toBe("虾过敏记下了。在呢。");
    expect(s.failures).toEqual([]);
  }, 40_000);

  it("[ADR-0423] keeps talking through the phone when no graphics card comes, and says why", async () => {
    const talk = await talker(() => "【闲聊】在呢。");
    const s = await voiceCallServer({
      talk,
      before: async () => {
        throw new Error("no graphics card today");
      },
    });
    const phone = await s.dial(randomUUID(), s.client, SPEAKS_ITSELF);
    await phone.hears("state", ({ voice, why }) => voice === "phone" && why === "failed");
    says(phone, 0, "还在吗");
    expect(await hearsOut(phone, (text) => text !== "")).toBe("在呢。");
    expect(phone.told.some(({ type }) => type === "ended")).toBe(false);
  }, 30_000);

  it("[ADR-0423] starts no graphics card once the credit is used up, and still talks", async () => {
    const talk = await talker(() => "【闲聊】在呢。");
    const s = await voiceCallServer({ talk });
    const first = await s.dial(randomUUID(), s.client, SPEAKS_ITSELF);
    await first.hears("state", ({ voice }) => voice === "machine");
    const started = s.host.tickets.length;
    s.host.spent = { meteredMicros: VOICE_CREDIT_MICROS, billedMicros: 0 };
    const measured = await s.dial(randomUUID(), s.client, SPEAKS_ITSELF);
    await measured.hears("state", ({ why }) => why === "credit");
    const used = s.host.tickets.length;
    expect(used).toBeGreaterThanOrEqual(started);
    const phone = await s.dial(randomUUID(), s.client, SPEAKS_ITSELF);
    await phone.hears("state", ({ why }) => why === "credit");
    says(phone, 0, "还在吗");
    expect(await hearsOut(phone, (text) => text !== "")).toBe("在呢。");
    expect(s.host.tickets).toHaveLength(used);
    expect(phone.told.some(({ type }) => type === "ended")).toBe(false);
  }, 30_000);

  it("[ADR-0423] hands everything over when the quick model is down, and an older App still waits for the graphics card", async () => {
    const talk = await talker(() => null);
    const s = await voiceCallServer({ talk, before: () => new Promise(() => undefined) });
    const phone = await s.dial(randomUUID(), s.client, SPEAKS_ITSELF);
    await phone.hears("state", ({ state }) => state === "live");
    says(phone, 0, "明天早上有什么安排");
    await phone.hears("kept");
    expect(await s.messages()).toMatchObject([{ role: "owner", text: "明天早上有什么安排" }]);
    expect(s.wakes()).toBe(1);
    const older = await s.dial(randomUUID());
    expect(await older.hears("state")).toEqual({ type: "state", state: "connecting" });
  }, 40_000);

  it("keeps a call the phone's microphone ended apart from one he hung up", async () => {
    const talk = await talker(() => "【闲聊】在呢。");
    const s = await voiceCallServer({ talk, before: () => new Promise(() => undefined) });
    const microphone = "gone-lost-direct-nothing-restarts-3-build-NSOSStatusErrorDomain--10875";
    for (const [last, reason] of [
      [microphone, "microphone"],
      ["processed-heard-restarts-1-48000-1", "owner"],
    ] as const) {
      const phone = await s.dial(randomUUID(), s.client, SPEAKS_ITSELF);
      await phone.hears("state", ({ state }) => state === "live");
      phone.tell({ type: "condition", microphone: last, words: "ready" });
      phone.tell({ type: "end" });
      expect(await phone.hears("ended")).toMatchObject({ reason });
    }
    await until("both reports", () => s.reports.length === 2);
    expect(s.reports.map(({ reason }) => reason)).toEqual(["microphone", "owner"]);
    expect(s.conditions[0]).toEqual({ microphone, words: "ready" });
  }, 30_000);

  it("still hears and answers when the phone writes nothing down and no graphics card ever comes", async () => {
    const talk = await talker((said) =>
      said.includes("低") ? "【闲聊】听见了，你说低和高。" : "【闲聊】没听清。",
    );
    const { speech, close } = await toneSpeech();
    cleanups.push(close);
    const s = await voiceCallServer({
      talk,
      ear: { open: () => speech.listen() },
      before: () => new Promise(() => undefined),
      handOver: () => false,
    });
    const phone = await s.dial(randomUUID(), s.client, SPEAKS_ITSELF);
    await phone.hears("state", ({ state }) => state === "live");
    const voice = await lowThenHighFromTheMicrophone();
    phone.tell({ type: "condition", microphone: "processed-48000-1-heard", words: "failed" });
    phone.talkLike({ said: [] }, Buffer.concat([Buffer.alloc(16_000), voice]));
    expect(await phone.hears("heard", ({ text }) => text.includes("低"))).toMatchObject({
      text: "低",
    });
    expect(await hearsOut(phone, (text) => text.includes("听见了"))).toBe("听见了，你说低和高。");
    await phone.hears("kept");
    expect(s.conditions).toEqual([{ microphone: "processed-48000-1-heard", words: "failed" }]);
    expect((await s.messages()).map(({ role, text }) => ({ role, text }))).toEqual([
      { role: "owner", text: "低高" },
      { role: "agent", text: "听见了，你说低和高。" },
    ]);
    phone.tell({ type: "end" });
    const [report] = await until("the call's report", () => s.reports.length > 0 && s.reports);
    expect(report).toMatchObject({
      reason: "owner",
      phonePieces: 0,
      machineMs: null,
    });
    expect(report?.speechSeconds).toBeGreaterThan(0.5);
    expect(report?.phoneSpokeSeconds).toBe(1);
    expect(report?.ownPieces).toBeGreaterThan(0);
    expect(s.failures).toEqual([]);
  }, 30_000);

  it("REVERSE: a silent microphone starts no answer, and the report says it was silent", async () => {
    const talk = await talker(() => "【闲聊】不该说话。");
    const { speech, close } = await toneSpeech();
    cleanups.push(close);
    const s = await voiceCallServer({
      talk,
      ear: { open: () => speech.listen() },
      before: () => new Promise(() => undefined),
    });
    const phone = await s.dial(randomUUID(), s.client, SPEAKS_ITSELF);
    await phone.hears("state", ({ state }) => state === "live");
    phone.talkLike({ said: [] });
    await new Promise((resolve) => setTimeout(resolve, 3_000));
    phone.tell({ type: "end" });
    const [report] = await until("the call's report", () => s.reports.length > 0 && s.reports);
    expect(report).toMatchObject({
      speechSeconds: 0,
      ownPieces: 0,
      loudestDecibels: null,
      replies: 0,
    });
    expect(report?.silentSeconds).toBe(report?.micSeconds);
    expect(report?.micSeconds).toBeGreaterThan(2);
    expect(talk.asked).toEqual([]);
  }, 30_000);

  it("REVERSE: wind and its own voice leaking into the microphone write no words and do not stop it; a short word he says does", async () => {
    const long = "这是一句很长的话，用来看看风声和我自己的声音会不会把我打断。";
    const talk = await talker(() => `【闲聊】${long}`);
    const { speech, close } = await toneSpeech();
    cleanups.push(close);
    const s = await voiceCallServer({
      talk,
      ear: { open: () => speech.listen() },
      before: () => new Promise(() => undefined),
      handOver: () => false,
    });
    const phone = await s.dial(randomUUID(), s.client, SPEAKS_ITSELF);
    await phone.hears("state", ({ state }) => state === "live");
    phone.tell({
      type: "condition",
      microphone: "processed-heard-restarts-1-48000-1",
      words: "ready",
    });
    says(phone, 0, "喂");
    const { reply } = await phone.hears("said");
    const noise = Buffer.concat([
      await humanVoiceFromTheMicrophone(),
      Buffer.alloc(32_000),
      windFromTheMicrophone(2),
      Buffer.alloc(64_000),
    ]);
    phone.talkLike({ said: [] }, noise);
    await new Promise((resolve) => setTimeout(resolve, noise.byteLength / 32));
    expect(phone.told.filter(({ type }) => type === "stop" || type === "heard")).toEqual([]);
    expect(talk.asked).toHaveLength(1);
    phone.tell({ type: "heard", from: 60_000, to: 60_300, text: "停", final: false });
    expect(await phone.hears("stop")).toMatchObject({ reply });
    phone.tell({ type: "end" });
    const [report] = await until("the call's report", () => s.reports.length > 0 && s.reports);
    await phone.hears("ended");
    expect(report).toMatchObject({ ownPieces: 0 });
    expect(
      (await s.messages()).filter(({ role }) => role === "owner").map(({ text }) => text),
    ).toEqual(["喂", "停"]);
  }, 40_000);

  it("REVERSE: when the phone cannot write, wind still writes no words, and a person speaking does", async () => {
    const talk = await talker(() => "【闲聊】听见了。");
    const { speech, close } = await toneSpeech({ onlyHumanVoice: true });
    cleanups.push(close);
    const s = await voiceCallServer({
      talk,
      ear: { open: () => speech.listen() },
      before: () => new Promise(() => undefined),
      handOver: () => false,
    });
    const phone = await s.dial(randomUUID(), s.client, SPEAKS_ITSELF);
    await phone.hears("state", ({ state }) => state === "live");
    phone.tell({
      type: "condition",
      microphone: "processed-heard-restarts-1-48000-1",
      words: "failed",
    });
    const wind = Buffer.concat([windFromTheMicrophone(4), Buffer.alloc(32_000)]);
    phone.talkLike({ said: [] }, Buffer.concat([wind, await humanVoiceFromTheMicrophone()]));
    await new Promise((resolve) => setTimeout(resolve, wind.byteLength / 32));
    expect(phone.told.filter(({ type }) => type === "heard")).toEqual([]);
    expect(talk.asked).toEqual([]);
    await phone.hears("heard", ({ text }) => text !== "");
    expect(await hearsOut(phone, (text) => text !== "")).toBe("听见了。");
  }, 40_000);
});
