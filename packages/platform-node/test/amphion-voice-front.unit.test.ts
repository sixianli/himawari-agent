import type { VoiceFrontEvent } from "@himawari-agent/application";
import { describe, expect, it } from "vitest";
import { AmphionVoiceFront } from "../src/amphion-voice-front.js";

function setup() {
  const results: { readonly text: string; readonly spoken: string }[] = [];
  const events: VoiceFrontEvent[] = [];
  const front = new AmphionVoiceFront({
    session: { voice: "serena", promptLanguage: "zh", decode: {}, guidelines: [] },
    words: { restIsWritten: "", failed: "", asksOwner: (title) => title, said: () => "" },
    pace: { progressGapMs: 8_000, progressSettleMs: 3_200, ownerPauseMs: 800 },
    handlers: {
      onConnected: () => undefined,
      onReady: () => undefined,
      onSound: () => undefined,
      onEvent: (event) => void events.push(event),
      onGone: () => undefined,
    },
    redact: (value) => value,
    now: () => 0,
  });
  front.connected({
    send: (frame) => {
      if (typeof frame !== "string") return;
      const { role, text, spoken } = JSON.parse(frame);
      if (role === "tool") results.push({ text, spoken });
    },
    close: () => undefined,
  });
  const receive = (message: object) => front.received(JSON.stringify(message));
  receive({ type: "session.ready", output_sample_rate: 48_000 });
  const second = () => front.hear(new Uint8Array(32_000));
  const piece = (text: string, last = false) =>
    front.readOn({ part: { runId: "r", partId: "one" }, messageId: null, text, last });
  const starts = () => {
    receive({ type: "input.read", role: "tool" });
    receive({ type: "reply.started" });
  };
  return { results, events, receive, second, piece, starts };
}

describe("[I-261229-diyc] 显卡前台边写边念", () => {
  it("第一句先念；念的时候写出来的几句合成一次接着念", () => {
    const { results, events, receive, second, piece, starts } = setup();
    piece("有两个展。");
    second();
    starts();
    piece("第一个是浮世绘。");
    piece("第二个是陶器。", true);
    second();
    expect(results.map(({ spoken }) => spoken)).toEqual(["有两个展。"]);
    receive({ type: "reply.done", text: "有两个展。", reason: "eos" });
    second();
    expect(results.map(({ spoken }) => spoken)).toEqual([
      "有两个展。",
      "第一个是浮世绘。第二个是陶器。",
    ]);
    expect(events[0]).toMatchObject({
      type: "reply_started",
      reads: { kind: "answer", part: { runId: "r", partId: "one" } },
    });
  });

  it("念到一半被打断，排着的后几句不再念", () => {
    const { results, receive, second, piece, starts } = setup();
    piece("有两个展。");
    second();
    starts();
    piece("第一个是浮世绘。");
    receive({ type: "reply.done", text: "有两", reason: "yield" });
    second();
    expect(results).toHaveLength(1);
  });
});
