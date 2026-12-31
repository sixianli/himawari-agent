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

  it("[ADR-0428-D12] answers something else at once while the long job goes on, then tells its result once", async () => {
    const replayed = await replayCall(
      {
        ...call,
        lines: [
          { say: "仙台明天冷不冷", wants: "speaks" },
          { say: "对了，一打鸡蛋是几个", whileWorking: true },
        ],
        returns: { weather: { afterMs: 8_000, text: "仙台：明天大风，最高 3 度" } },
      },
      {
        judge: {
          settings: () => ({ modelRef: "judge", minConfidence: 900, timeoutMs: 1_000 }),
          judge: async () => ({ choice: "something_else", confidence: 990 }) as never,
        },
        replies: [
          { text: "我查查仙台明天的天气。", tools: [asks("first")] },
          { text: "十二个。" },
          { text: "明天大风，最高三度。" },
        ],
      },
    );

    expect(replayed.failures).toEqual([]);
    expect(replayed.lines[1]?.said).toEqual(["十二个。", "明天大风，最高三度。"]);
    expect(replayed.lines[1]?.firstSaidMs).toBeLessThan(5_000);
    expect(replayed.used).toEqual({ weather: 1 });
  }, 60_000);

  const judged = (...choices: readonly string[]) => {
    const waiting = [...choices];
    return {
      settings: () => ({ modelRef: "judge", minConfidence: 900, timeoutMs: 1_000 }),
      judge: async () => ({ choice: waiting.shift() ?? "separate", confidence: 990 }) as never,
    };
  };
  const urged = (afterMs: number, ...said: readonly string[]) => ({
    ...call,
    lines: [
      { say: "仙台明天冷不冷", wants: "speaks" as const },
      ...said.map((say) => ({ say, whileWorking: true })),
    ],
    returns: { weather: { afterMs, text: "仙台：明天大风，最高 3 度" } },
  });

  it("[ADR-0437-D2] says the result alone when the look-up is over before either urging was answered aloud", async () => {
    const replayed = await replayCall(urged(2_500, "仙台明天", "就是冷不冷"), {
      judge: judged("still_job_1", "still_job_1"),
      replies: [
        { tools: [asks("first")] },
        { text: "还在查仙台的天气。", silentForMs: 2_200 },
        { text: "明天大风，最高三度。", silentForMs: 2_200 },
        { text: "正在查，查到马上说。" },
      ],
    });

    expect(replayed.failures).toEqual([]);
    expect(replayed.replies).toEqual([["明天大风，最高三度。"]]);
    expect(replayed.staleAnswers).toEqual([]);
    expect(replayed.used).toEqual({ weather: 1 });
  }, 60_000);

  it("[ADR-0437-D2] REVERSE: a long job still gets its urging answered at once, then its result", async () => {
    const replayed = await replayCall(urged(9_000, "查到没有"), {
      judge: judged("still_job_1"),
      replies: [
        { tools: [asks("first")] },
        { text: "还在查仙台的天气。" },
        { text: "明天大风，最高三度。" },
      ],
    });

    expect(replayed.failures).toEqual([]);
    expect(replayed.replies).toEqual([["还在查仙台的天气。"], ["明天大风，最高三度。"]]);
    expect(replayed.lines[1]?.firstSaidMs).toBeLessThan(5_000);
  }, 60_000);

  const parting = (choice: "leaves" | "stays", afterMs = 0) => ({
    settings: () => ({ modelRef: "judge", minConfidence: 900, timeoutMs: 4_000 }),
    judge: async () => {
      await new Promise((resolve) => setTimeout(resolve, afterMs));
      return { choice, confidence: 990 } as never;
    },
  });
  const goodbye: ReplayCase = {
    ...call,
    lines: [{ say: "好吧退下", wants: "hangs_up" }],
    returns: {},
    mayUse: {},
    toldOnce: [],
  };
  const endedAfterMs = ({ timeline }: { readonly timeline: readonly string[] }) => {
    const at = (what: string) =>
      Number(timeline.find((line) => line.includes(what))?.split(" ")[0]);
    return at("挂断") - at("用户");
  };

  it("[ADR-0439-D2] hangs up at once when told to leave, however slow the main conversation is, and says nothing", async () => {
    const replayed = await replayCall(goodbye, {
      callJudge: parting("leaves", 500),
      replies: [{ text: "好的，那我先退下了。", silentForMs: 6_000 }],
    });

    expect(replayed.failures).toEqual([]);
    expect(replayed.lines[0]?.hungUp).toBe(true);
    expect(endedAfterMs(replayed)).toBeLessThan(2_000);
    expect(replayed.replies).toEqual([]);
    expect(replayed.answers).toEqual([]);
  }, 60_000);

  it("[ADR-0439-D2] REVERSE: anything else is left to the main conversation, which answers it", async () => {
    const replayed = await replayCall(
      { ...goodbye, lines: [{ say: "他退下了吗", wants: "speaks" }] },
      { callJudge: parting("stays"), replies: [{ text: "你说的是谁？" }] },
    );

    expect(replayed.failures).toEqual([]);
    expect(replayed.replies).toEqual([["你说的是谁？"]]);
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
