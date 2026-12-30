import { afterEach, describe, expect, it } from "vitest";
import { mistakesIn, type ReplayCase, replayCall } from "../fixtures/replayed-call.ts";
import { closeVoiceCallServers } from "../fixtures/voice-call-server.ts";

afterEach(closeVoiceCallServers);

const FIXED = ["我看看", "稍等一下"];
const asks = (id: string) => ({
  name: "weather",
  id,
  arguments: { city: "仙台", activity: "在查仙台的天气" },
});
const call: ReplayCase = {
  id: "sendai",
  lines: [
    { say: "仙台明天冷不冷", wants: "speaks" },
    { say: "查到没有", whileWorking: true },
    { say: "嗯", wants: "silent" },
    { say: "退下吧", wants: "hangs_up" },
  ],
  returns: { weather: { afterMs: 4_000, text: "仙台：明天大风，最高 3 度" } },
  mayUse: { weather: 1 },
  toldOnce: ["大风"],
};
const SKIPS = { tools: [{ name: "reply_skip", id: "skip", arguments: {} }] };
const HANGS_UP = { tools: [{ name: "end_call", id: "bye", arguments: {} }] };

describe("a whole call replayed line by line on the real server", () => {
  it("[ADR-0428] finds nothing wrong when the thing is looked up once, told once and the call ends", async () => {
    const replayed = await replayCall(call, {
      replies: [
        { text: "我查查仙台明天的天气。", tools: [asks("first")] },
        { text: "明天大风，最高三度。" },
        SKIPS,
        SKIPS,
        HANGS_UP,
      ],
    });

    expect(replayed.failures).toEqual([]);
    expect(replayed.used).toEqual({ weather: 1 });
    expect(mistakesIn(call, replayed, FIXED)).toEqual({
      notToldOnce: [],
      notNeeded: [],
      fixedLines: [],
    });
    expect(replayed.lines.map(({ hungUp }) => hungUp)).toEqual([false, false, false, true]);
    expect(replayed.lines[2]?.said).toEqual([]);
  }, 60_000);

  it("[ADR-0428] REVERSE: looks it up again, tells it again and says a fixed line, and each is counted", async () => {
    const replayed = await replayCall(call, {
      replies: [
        { text: "我看看。", tools: [asks("first")] },
        { text: "明天大风。" },
        { text: "稍等一下。", tools: [asks("again")] },
        { text: "仙台明天大风。" },
        HANGS_UP,
      ],
    });

    expect(replayed.failures).toEqual([]);
    expect(mistakesIn(call, replayed, FIXED)).toEqual({
      notToldOnce: ["大风：说了 2 遍"],
      notNeeded: ["weather：办了 2 次，只该 1 次"],
      fixedLines: ["我看看。", "稍等一下。"],
    });
  }, 60_000);
});
