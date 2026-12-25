import { describe, expect, it } from "vitest";
import {
  firstReplyFrom,
  scoreFirstWords,
  summarizeFirstWords,
} from "../../scripts/evals/first-words-score.mjs";

const lookup = { id: "weather", kind: "lookup", said: "要不要带伞？", tools: ["web_search"] };

const start = { type: "message_start", message: { usage: { cache_read_input_tokens: 900 } } };
const end = {
  type: "message_delta",
  delta: { stop_reason: "tool_use" },
  usage: { input_tokens: 10, output_tokens: 20 },
};
const thinks = [
  { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "" } },
  { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "先查" } },
];
const speaks = (index) => [
  { type: "content_block_start", index, content_block: { type: "text", text: "" } },
  { type: "content_block_delta", index, delta: { type: "text_delta", text: "我看下天气" } },
];
const calls = (index) => [
  {
    type: "content_block_start",
    index,
    content_block: { type: "tool_use", id: "call", name: "web_search" },
  },
  {
    type: "content_block_delta",
    index,
    delta: { type: "input_json_delta", partial_json: '{"query":' },
  },
  {
    type: "content_block_delta",
    index,
    delta: { type: "input_json_delta", partial_json: '"雨"}' },
  },
];

function replyTo(events) {
  const bytes = new TextEncoder().encode(
    events.map((event) => `event: x\ndata: ${JSON.stringify(event)}\n\n`).join(""),
  );
  let time = 0;
  const inPieces = (async function* () {
    for (let at = 0; at < bytes.length; at += 7) yield bytes.slice(at, at + 7);
  })();
  return firstReplyFrom(inPieces, () => {
    time += 100;
    return time;
  });
}

describe("多久说出第一句的判分", () => {
  it("数出首字时刻、想了多少字、先开口再查，拆到一半的中文也接得上", async () => {
    const reply = await replyTo([start, ...thinks, ...speaks(1), ...calls(2), end]);
    expect(reply).toMatchObject({
      firstByteMs: 100,
      firstTextMs: 500,
      firstToolMs: 600,
      thoughtCharacters: 2,
      text: "我看下天气",
      spokeBeforeTool: true,
      toolNames: ["web_search"],
      stopReason: "tool_use",
      usage: { input: 10, output: 20, cacheRead: 900, cacheWrite: 0 },
    });
    expect(reply.content.at(-1)).toMatchObject({ input: { query: "雨" } });
    expect(scoreFirstWords(lookup, reply)).toEqual({ ok: true, reasons: [] });
  });

  it("REVERSE: 闷头去查、查完才说的不算先开口", async () => {
    const silent = await replyTo([start, ...calls(0), end]);
    expect(silent.firstTextMs).toBeNull();
    expect(scoreFirstWords(lookup, silent).reasons).toEqual(["没先开口"]);
    const late = await replyTo([start, ...calls(0), ...speaks(1), end]);
    expect(scoreFirstWords(lookup, late).reasons).toEqual(["没先开口"]);
  });

  it("REVERSE: 说了要查却没查，算不对", async () => {
    const promised = await replyTo([start, ...speaks(0), end]);
    expect(scoreFirstWords(lookup, promised).reasons).toEqual(["没去查"]);
  });

  it("REVERSE: 要做东西却只说不动手，算不对", async () => {
    const make = { id: "game", kind: "make", said: "做个小游戏", tools: ["write"] };
    const promised = await replyTo([start, ...speaks(0), end]);
    expect(scoreFirstWords(make, promised).reasons).toEqual(["没动手"]);
  });

  it("写到字数上限被截断的工具调用不当成程序错误，内容留空", async () => {
    const cut = { ...end, delta: { stop_reason: "max_tokens" } };
    const reply = await replyTo([start, ...speaks(0), ...calls(1).slice(0, 2), cut]);
    expect(reply.content.at(-1)).toMatchObject({ type: "tool_use", input: {} });
    expect(reply.stopReason).toBe("max_tokens");
  });

  it("REVERSE: 没到上限却拼不成完整参数，仍然报错", async () => {
    await expect(replyTo([start, ...calls(0).slice(0, 2), end])).rejects.toThrow(SyntaxError);
  });

  it("REVERSE: 流里报错就停，不当成答完", async () => {
    await expect(replyTo([start, { type: "error", error: { message: "busy" } }])).rejects.toThrow(
      "EVAL_STREAM",
    );
  });

  it("难题按答案里的数判", () => {
    const question = { id: "cash", kind: "hard", said: "还剩多少？", includes: ["5 ?万|50,?000"] };
    expect(scoreFirstWords(question, { text: "还剩 5 万日元", toolNames: [] }).ok).toBe(true);
    expect(scoreFirstWords(question, { text: "还剩 3 万日元", toolNames: [] }).ok).toBe(false);
  });

  it("按档位和题型分开汇总", () => {
    const row = (arm, firstTextMs, spokeBeforeTool) => ({
      arm,
      kind: "lookup",
      ok: spokeBeforeTool,
      firstTextMs,
      spokeBeforeTool,
      toolNames: ["web_search"],
      thoughtCharacters: 0,
    });
    expect(
      summarizeFirstWords([row("off", 900, true), row("off", null, false), row("low", 5000, true)]),
    ).toEqual([
      expect.objectContaining({
        arm: "off",
        answers: 2,
        right: 1,
        spokeFirst: 0.5,
        firstTextMedianMs: 900,
      }),
      expect.objectContaining({ arm: "low", answers: 1, firstTextSlowestMs: 5000 }),
    ]);
  });
});
