import { describe, expect, it } from "vitest";
import type { VoiceHeardPiece } from "../src/services/voice-hearing.js";
import { VoiceOwnHearing } from "../src/services/voice-own-hearing.js";

const BYTES_PER_MS = 32;
const STEP_MS = 80;

function sound(milliseconds: number, level: number): Uint8Array {
  const bytes = new Uint8Array(milliseconds * BYTES_PER_MS);
  const view = new DataView(bytes.buffer);
  for (let index = 0; index * 2 < bytes.byteLength; index += 1)
    view.setInt16(index * 2, Math.round((index % 2 === 0 ? 1 : -1) * level * 32_767), true);
  return bytes;
}

function room(writes: (seconds: number, count: number) => string | Error) {
  const pieces: VoiceHeardPiece[] = [];
  const failures: string[] = [];
  const written: number[] = [];
  const waiting: { readonly at: number; readonly run: () => void }[] = [];
  let opened = 0;
  let closed = 0;
  let speaking = 0;
  let now = 0;
  const hearing = new VoiceOwnHearing({
    bytesPerMs: BYTES_PER_MS,
    pace: {
      blockMs: 20,
      speechMs: 160,
      pauseMs: 500,
      againMs: 700,
      waitForPhoneMs: 1_500,
      longestMs: 15_000,
      leadMs: 300,
      quietestSpeech: 0.003,
      aboveNoise: 3,
    },
    clock: {
      now: () => now,
      after: (milliseconds, run) => {
        const timer = { at: now + milliseconds, run };
        waiting.push(timer);
        return () => {
          const at = waiting.indexOf(timer);
          if (at >= 0) waiting.splice(at, 1);
        };
      },
    },
    ear: {
      open: () => {
        opened += 1;
        return {
          writeDown: async (heard) => {
            const seconds = heard.byteLength / BYTES_PER_MS / 1000;
            written.push(seconds);
            const text = writes(seconds, written.length);
            if (text instanceof Error) throw text;
            return text;
          },
          close: () => {
            closed += 1;
          },
        };
      },
    },
    onPiece: (piece) => pieces.push(piece),
    onSpeaking: () => {
      speaking += 1;
    },
    onFailure: (error) => failures.push((error as Error).message),
  });
  const hears = async (milliseconds: number, level: number) => {
    for (let left = milliseconds; left > 0; left -= STEP_MS) {
      now += STEP_MS;
      for (const timer of waiting.filter(({ at }) => at <= now)) {
        waiting.splice(waiting.indexOf(timer), 1);
        timer.run();
      }
      hearing.sound(sound(STEP_MS, level), now);
      await new Promise((resolve) => setImmediate(resolve));
    }
  };
  return {
    hearing,
    pieces,
    failures,
    written,
    hears,
    now: () => now,
    opened: () => opened,
    closed: () => closed,
    speaking: () => speaking,
  };
}

describe("服务器自己听麦克风的声音", () => {
  it("手机没写出字时，边听边写，停下来后定稿，时间对得上声音", async () => {
    const r = room((seconds) => `写到${seconds.toFixed(0)}秒`);
    await r.hears(960, 0.0005);
    await r.hears(2_000, 0.05);
    await r.hears(1_040, 0.0005);
    expect(r.pieces.length).toBeGreaterThan(1);
    expect(r.pieces.slice(0, -1).every(({ final }) => !final)).toBe(true);
    const last = r.pieces.at(-1);
    expect(last).toMatchObject({ final: true });
    expect(last?.fromMs).toBeGreaterThanOrEqual(600);
    expect(last?.fromMs).toBeLessThanOrEqual(1_000);
    expect(last?.toMs).toBeGreaterThanOrEqual(2_960);
    expect(r.hearing.report).toMatchObject({ ownPieces: 1, phonePieces: 0, micMs: 4_000 });
    expect(r.hearing.report.speechMs).toBe(2_000);
    expect(r.speaking()).toBeGreaterThan(0);
  });

  it("手机写得出字时，同一段不再写第二遍", async () => {
    const r = room(() => "服务器写的");
    await r.hears(400, 0.05);
    r.hearing.phoneHeard({ fromMs: 0, toMs: 400, text: "手机写的", final: false });
    await r.hears(1_600, 0.05);
    r.hearing.phoneHeard({ fromMs: 0, toMs: 2_000, text: "手机写的全句", final: true });
    await r.hears(3_000, 0.0005);
    expect(r.pieces).toEqual([]);
    expect(r.written).toEqual([]);
  });

  it("手机写到一半不写了，等它一会儿，还没有就由服务器补上", async () => {
    const r = room(() => "服务器补的");
    r.hearing.phoneHeard({ fromMs: 0, toMs: 10, text: "喂", final: true });
    await r.hears(1_000, 0.0005);
    await r.hears(1_000, 0.05);
    await r.hears(1_200, 0.0005);
    expect(r.pieces).toEqual([]);
    await r.hears(1_200, 0.0005);
    expect(r.pieces).toMatchObject([{ text: "服务器补的", final: true }]);
  });

  it("服务器已经写过的一段，手机迟到的字不再算第二句", async () => {
    const r = room(() => "你好");
    await r.hears(1_000, 0.05);
    await r.hears(700, 0.0005);
    expect(r.pieces.at(-1)).toMatchObject({ text: "你好", final: true });
    expect(r.hearing.phoneHeard({ fromMs: 100, toMs: 900, text: "你好", final: true })).toBe(false);
    expect(r.hearing.phoneHeard({ fromMs: 5_000, toMs: 5_900, text: "下一句", final: true })).toBe(
      true,
    );
  });

  it("没有声音、只有一直不变的底噪、写出来只有标点，都不算有人说话", async () => {
    const silent = room(() => "不该写");
    await silent.hears(4_000, 0);
    expect(silent.opened()).toBe(0);
    expect(silent.hearing.report).toMatchObject({ silentMs: 4_000, speechMs: 0, loudest: 0 });
    const noisy = room(() => "。");
    await noisy.hears(4_000, 0.0025);
    await noisy.hears(1_000, 0.05);
    await noisy.hears(1_000, 0.0025);
    expect(noisy.pieces).toEqual([]);
  });

  it("写不出来就报一次错，下一段照样写；挂断前说的最后一句也写完", async () => {
    const r = room((_seconds, count) => (count <= 2 ? new Error("SPEECH_FAILED") : "最后一句"));
    await r.hears(1_000, 0.05);
    await r.hears(1_000, 0.0005);
    expect(r.failures).toContain("SPEECH_FAILED");
    await r.hears(600, 0.05);
    await r.hearing.finish();
    expect(r.pieces.at(-1)).toMatchObject({ text: "最后一句", final: true });
    r.hearing.close();
    expect(r.closed()).toBe(1);
  });
});
