import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { agentId, ownerId } from "../fixtures/device-api-harness.ts";
import {
  humanVoiceFromTheMicrophone,
  lowThenHighFromTheMicrophone,
  toneSpeech,
  windFromTheMicrophone,
} from "../fixtures/tone-speech.ts";
import { closeVoiceCallServers, until, voiceCallServer } from "../fixtures/voice-call-server.ts";

const BYTES_PER_MS = 32;
const quiet = (ms: number) => Buffer.alloc(ms * BYTES_PER_MS);
const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  await closeVoiceCallServers();
  await Promise.all(cleanups.splice(0).map((clean) => clean()));
});

async function callWithAnEar(options?: Parameters<typeof toneSpeech>[0]) {
  const { speech, close } = await toneSpeech(options);
  cleanups.push(close);
  const s = await voiceCallServer({ ear: { open: () => speech.listen() } });
  const phone = await s.dial(randomUUID());
  await phone.hears("state");
  return { s, phone };
}

async function reportOf({ s, phone }: Awaited<ReturnType<typeof callWithAnEar>>) {
  phone.tell({ type: "end" });
  const [report] = await until("the call's report", () => s.reports.length > 0 && s.reports);
  return report;
}

describe("[ADR-0444] a call opened by saying the name", () => {
  it("[ADR-0444-D5][ADR-0444-D6] keeps with each sentence whether everyone hears the answer, and asks ahead with the same words", async () => {
    const ahead: unknown[] = [];
    const s = await voiceCallServer({
      ahead: {
        begin: ({ messageId, aloud }) => void ahead.push({ messageId, aloud }),
        drop: () => undefined,
      },
    });
    const phone = await s.dial(randomUUID());
    await phone.hears("state");
    const says = async (heard: string, text: string) => {
      const before = phone.told.filter(({ type }) => type === "kept").length;
      phone.tell({ type: "called", heard });
      phone.says(text);
      await until(
        "it to be kept",
        () => phone.told.filter(({ type }) => type === "kept").length > before,
      );
      const message = (await s.messages()).findLast(({ role }) => role === "owner");
      const source = await s.h.repository
        .runExecutionSource(ownerId, agentId)
        .read(message?.runId as never);
      return { messageId: message?.id, viaCall: source?.viaCall, aloud: source?.aloud };
    };
    const kept = [
      await says("owner", "明天几点开会"),
      await says("maybe_owner", "和谁开"),
      await says("ears", "在哪开"),
    ];
    expect(kept.map(({ viaCall, aloud }) => [viaCall, aloud])).toEqual([
      [true, "owner"],
      [true, "maybe_owner"],
      [true, undefined],
    ]);
    expect(ahead).toEqual(kept.map(({ messageId, aloud }) => ({ messageId, aloud })));
    expect(s.failures).toEqual([]);
  }, 30_000);

  it("[ADR-0444-D4] ends by itself once he called the name and said nothing", async () => {
    const s = await voiceCallServer();
    const phone = await s.dial(randomUUID());
    await phone.hears("state");
    phone.tell({ type: "called", heard: "ears" });
    expect(await phone.hears("ended")).toMatchObject({ reason: "quiet" });
  }, 30_000);
});

describe("what a call hears when the phone writes nothing down", () => {
  it("[I-261229-wg94] still writes down what he says and asks it when the phone's own dictation has failed", async () => {
    const call = await callWithAnEar();
    const { s, phone } = call;
    phone.tell({ type: "condition", microphone: "processed-48000-1-heard", words: "failed" });
    const spoken = phone.sounds(
      Buffer.concat([quiet(500), await lowThenHighFromTheMicrophone(), quiet(4_000)]),
    );
    expect(await phone.hears("heard", ({ text }) => text.includes("低"))).toMatchObject({
      text: "低",
    });
    await phone.hears("kept");
    expect((await s.messages()).map(({ role, text }) => ({ role, text }))).toEqual([
      { role: "owner", text: "低高" },
    ]);
    await spoken;
    const report = await reportOf(call);
    expect(s.conditions).toEqual([{ microphone: "processed-48000-1-heard", words: "failed" }]);
    expect(report).toMatchObject({ reason: "owner", phonePieces: 0 });
    expect(report?.speechSeconds).toBeGreaterThan(0.5);
    expect(report?.ownPieces).toBeGreaterThan(0);
    expect(s.failures).toEqual([]);
  }, 30_000);

  it("[I-261229-dft1] REVERSE: a silent microphone asks nothing, and the report says it was silent", async () => {
    const call = await callWithAnEar();
    await call.phone.sounds(quiet(3_000));
    const report = await reportOf(call);
    expect(report).toMatchObject({ speechSeconds: 0, ownPieces: 0, loudestDecibels: null });
    expect(report?.silentSeconds).toBe(report?.micSeconds);
    expect(report?.micSeconds).toBeGreaterThan(2);
    expect(await call.s.messages()).toEqual([]);
  }, 30_000);

  it("[I-261229-dft1] REVERSE: wind and its own voice leaking into the microphone write no words and do not stop it; a short word he says does", async () => {
    const call = await callWithAnEar();
    const { s, phone } = call;
    phone.tell({
      type: "condition",
      microphone: "processed-heard-restarts-1-48000-1",
      words: "ready-others-1-judged-3-like-5-31",
    });
    phone.says("喂");
    await phone.hears("kept");
    await s.answer("这是一句很长的话，用来看看风声和我自己的声音会不会把我打断。");
    const { reply } = await phone.hears("said");
    await phone.sounds(
      Buffer.concat([
        await humanVoiceFromTheMicrophone(),
        quiet(1_000),
        windFromTheMicrophone(2),
        quiet(2_000),
      ]),
    );
    expect(phone.told.filter(({ type }) => type === "stop" || type === "heard")).toEqual([]);
    phone.says("停");
    expect(await phone.hears("stop")).toMatchObject({ reply });
    await until(
      "the short word to be kept",
      () => phone.told.filter(({ type }) => type === "kept").length === 2,
    );
    expect(await reportOf(call)).toMatchObject({ ownPieces: 0 });
    expect(
      (await s.messages()).filter(({ role }) => role === "owner").map(({ text }) => text),
    ).toEqual(["喂", "停"]);
  }, 40_000);

  it("[I-261229-dft1] REVERSE: when the phone cannot write, wind still writes no words, and a person speaking does", async () => {
    const { s, phone } = await callWithAnEar({ onlyHumanVoice: true });
    phone.tell({
      type: "condition",
      microphone: "processed-heard-restarts-1-48000-1",
      words: "failed",
    });
    await phone.sounds(Buffer.concat([windFromTheMicrophone(4), quiet(1_000)]));
    expect(phone.told.filter(({ type }) => type === "heard")).toEqual([]);
    expect(await s.messages()).toEqual([]);
    const spoken = phone.sounds(Buffer.concat([await humanVoiceFromTheMicrophone(), quiet(4_000)]));
    await phone.hears("kept");
    expect((await s.messages())[0]?.text).not.toBe("");
    await spoken;
  }, 40_000);
});
