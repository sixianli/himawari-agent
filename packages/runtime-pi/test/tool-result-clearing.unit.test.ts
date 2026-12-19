import { describe, expect, it } from "vitest";
import {
  clearedToolResultIds,
  clearToolResults,
  recallToolResult,
  type ToolResultClearingSettings,
} from "../src/tool-result-clearing.js";

const settings: ToolResultClearingSettings = {
  triggerTokens: 100_000,
  compactionTokens: 150_000,
  keepToolUses: 3,
  keepToolNames: new Set(["plan_update"]),
  model: { provider: "magpie", id: "claude" },
};

const page = (tokens: number) => "a".repeat(tokens * 3);
const MINUTE = 60_000;

let clock = 0;
const user = (text: string, at = ++clock) => {
  clock = at;
  return { role: "user", content: text, timestamp: at };
};
const assistant = (
  input: number,
  options: {
    stopReason?: string;
    oneHour?: number | undefined;
    model?: string | undefined;
    written?: number | undefined;
  } = {},
) => ({
  role: "assistant",
  content: [],
  provider: "magpie",
  model: options.model ?? "claude",
  stopReason: options.stopReason ?? "toolUse",
  usage: {
    input,
    output: 10,
    cacheRead: 0,
    cacheWrite: options.written ?? 0,
    ...(options.oneHour === undefined ? {} : { cacheWrite1h: options.oneHour }),
  },
  timestamp: ++clock,
});
const result = (id: string, tokens: number, toolName = "web_fetch") => ({
  role: "toolResult",
  toolCallId: id,
  toolName,
  content: [{ type: "text" as const, text: page(tokens) }],
  isError: false,
  timestamp: ++clock,
});

function turn(
  prefix: string,
  lastUsage: number,
  sizes: readonly number[],
  options: {
    at?: number;
    oneHour?: number;
    written?: number;
    names?: readonly string[];
    model?: string;
  } = {},
) {
  return [
    user("读这些网页", options.at),
    ...sizes.flatMap((size, index) => [
      assistant(index === sizes.length - 1 ? lastUsage : 1_000, {
        oneHour: options.oneHour,
        written: options.written ?? options.oneHour,
        model: options.model,
      }),
      result(`${prefix}-${index}`, size, options.names?.[index]),
    ]),
    assistant(lastUsage + (sizes.at(-1) ?? 0), {
      stopReason: "stop",
      oneHour: options.oneHour,
      written: options.written ?? options.oneHour,
      model: options.model,
    }),
  ];
}

function sent(messages: readonly { role: string }[]) {
  return clearToolResults(messages, settings) ?? messages;
}

describe("[ADR-0339-D4] clearing old tool results only when the cache is gone or the compaction line is reached", () => {
  it("keeps every request a continuation of the one before while the cache is alive, even over the clearing line", () => {
    const first = turn("old", 110_000, [4_000, 4_000, 4_000, 4_000, 4_000], { oneHour: 2_000 });
    const messages: { role: string; timestamp?: unknown }[] = [
      ...first,
      user("再看几页", clock + 10 * MINUTE),
    ];
    const requests: (readonly { role: string }[])[] = [sent(messages)];
    for (let call = 0; call < 10; call++) {
      messages.push(assistant(115_000 + call * 3_000, { oneHour: 1_000, written: 1_000 }));
      messages.push(result(`now-${call}`, 3_000));
      requests.push(sent(messages));
    }
    for (const [index, request] of requests.entries()) {
      const previous = requests[index - 1];
      if (previous) expect(request.slice(0, previous.length)).toEqual(previous);
    }
    expect(clearedToolResultIds(messages, settings).size).toBe(0);
  });

  it("REVERSE: clears the older results at the start of a turn once the one-hour cache has expired", () => {
    const messages = [
      ...turn("old", 110_000, [4_000, 4_000, 4_000, 4_000, 4_000], { oneHour: 2_000 }),
      user("一个多小时后再问", clock + 61 * MINUTE),
    ];
    expect([...clearedToolResultIds(messages, settings)]).toEqual(["old-0", "old-1"]);
  });

  it("REVERSE: a five-minute cache counts as expired after five minutes, not before", () => {
    const fresh = [
      ...turn("old", 110_000, [4_000, 4_000, 4_000, 4_000], { oneHour: 0, written: 900 }),
      user("四分钟后", clock + 4 * MINUTE),
    ];
    expect(clearedToolResultIds(fresh, settings).size).toBe(0);
    const messages = [
      ...turn("old", 110_000, [4_000, 4_000, 4_000, 4_000], { oneHour: 0, written: 900 }),
      user("六分钟后", clock + 6 * MINUTE),
    ];
    expect([...clearedToolResultIds(messages, settings)]).toEqual(["old-0"]);
  });

  it("REVERSE: clears at the start of a turn sent to another model", () => {
    const messages = [
      ...turn("old", 110_000, [4_000, 4_000, 4_000, 4_000, 4_000], {
        oneHour: 2_000,
        model: "deepseek",
      }),
      user("换了模型", clock + MINUTE),
    ];
    expect([...clearedToolResultIds(messages, settings)]).toEqual(["old-0", "old-1"]);
  });

  it("leaves history alone at the start of a turn when the model never said how long it keeps its cache", () => {
    const messages = [
      ...turn("old", 110_000, [4_000, 4_000, 4_000, 4_000, 4_000]),
      user("一天以后", clock + 24 * 60 * MINUTE),
    ];
    expect(clearedToolResultIds(messages, settings).size).toBe(0);
  });

  it("REVERSE: stays put below the clearing line even when the cache expired", () => {
    const messages = [
      ...turn("old", 60_000, [4_000, 4_000, 4_000, 4_000, 4_000], { oneHour: 2_000 }),
      user("两小时后", clock + 120 * MINUTE),
    ];
    expect(clearedToolResultIds(messages, settings).size).toBe(0);
  });

  it("at the compaction line clears oldest first down to the clearing line, this turn's results last", () => {
    const messages = [
      ...turn("old", 60_000, [10_000, 10_000], { oneHour: 2_000 }),
      user("接着做", clock + MINUTE),
      assistant(140_000, { oneHour: 1_000, written: 1_000 }),
      result("now-0", 20_000),
      assistant(20_000, { oneHour: 1_000, written: 1_000 }),
      result("now-1", 30_000),
    ];
    expect([...clearedToolResultIds(messages, settings)]).toEqual(["old-0", "old-1", "now-0"]);
  });

  it("REVERSE: never clears a tool that asks to keep its results", () => {
    const messages = [
      ...turn("old", 110_000, [4_000, 4_000, 4_000, 4_000, 4_000], {
        oneHour: 2_000,
        names: ["plan_update", "plan_update"],
      }),
      user("过期后", clock + 61 * MINUTE),
    ];
    expect(clearedToolResultIds(messages, settings).size).toBe(0);
  });

  it("REVERSE: never clears a result that names a password, since later copies of the value are masked only because of it", () => {
    const messages = [
      ...turn("old", 110_000, [4_000, 6_000, 4_000, 4_000, 4_000], { oneHour: 2_000 }),
      user("过期后", clock + 61 * MINUTE),
    ];
    const first = messages[2] as ReturnType<typeof result>;
    messages[2] = {
      ...first,
      content: [{ type: "text", text: `${page(4_000)}\n密码：Qz7mWx42Lp` }],
    };
    expect([...clearedToolResultIds(messages, settings)]).toEqual(["old-1"]);
  });

  it("gives the same answer for an earlier request after more messages are appended", () => {
    const first = [
      ...turn("old", 110_000, [4_000, 4_000, 4_000, 4_000, 4_000], { oneHour: 2_000 }),
      user("过期后", clock + 61 * MINUTE),
    ];
    const cleared = clearToolResults(first, settings);
    const later = [
      ...first,
      assistant(60_000, { oneHour: 1_000, written: 1_000 }),
      result("now-0", 4_000),
      assistant(61_000, { stopReason: "stop", oneHour: 0 }),
      user("再看看", clock + 2 * MINUTE),
    ];
    const again = clearToolResults(later, settings);
    expect(again?.slice(0, first.length)).toEqual(cleared);
  });

  it("does not trust token counts measured before a compaction", () => {
    const kept = turn("old", 160_000, [4_000, 4_000, 4_000, 4_000, 4_000], { oneHour: 2_000 });
    const summary = {
      role: "compactionSummary",
      summary: "s",
      tokensBefore: 1,
      timestamp: ++clock,
    };
    expect(
      clearedToolResultIds([summary, ...kept.map((m) => ({ ...m, timestamp: 0 }))], settings).size,
    ).toBe(0);
  });

  it("REVERSE: does not throw on a tool result whose content is not well formed", () => {
    const broken = [
      {
        role: "toolResult",
        toolCallId: "odd-0",
        toolName: "web_fetch",
        content: [null, { type: "text" }],
        isError: false,
        timestamp: ++clock,
      },
      {
        role: "toolResult",
        toolCallId: "odd-1",
        content: [{ type: "text", text: "x" }],
        isError: false,
        timestamp: ++clock,
      },
    ];
    const messages = [
      ...broken,
      ...turn("old", 110_000, [4_000, 4_000, 4_000, 4_000, 4_000], { oneHour: 2_000 }),
      user("过期后", clock + 61 * MINUTE),
    ];
    expect(() => clearToolResults(messages, settings)).not.toThrow();
    expect([...clearedToolResultIds(messages, settings)]).toEqual(["odd-0", "old-0", "old-1"]);
  });

  it("returns nothing to change when nothing is cleared", () => {
    expect(clearToolResults(turn("old", 10, [4_000]), settings)).toBeUndefined();
  });
});

describe("recalling a cleared result", () => {
  it("returns the original content by id", () => {
    const messages = turn("call", 120_000, [4_000, 4_000]);
    const recalled = recallToolResult(messages, "call-0", undefined, 20_000);
    expect(recalled.found).toBe(true);
    expect(recalled.content).toEqual([{ type: "text", text: page(4_000) }]);
  });

  it("returns what an earlier recall returned when that recall's own result was cleared", () => {
    const messages = [
      ...turn("call", 120_000, [4_000, 4_000, 4_000, 4_000, 4_000]),
      assistant(1_000),
      result("recall-1", 4_000, "tool_result_get"),
    ];
    const recalled = recallToolResult(messages, "recall-1", undefined, 20_000);
    expect(recalled.found).toBe(true);
    expect(recalled.content).toEqual([{ type: "text", text: page(4_000) }]);
  });

  it("REVERSE: an earlier recall that found nothing still counts as not found", () => {
    const messages = [
      ...turn("call", 120_000, [4_000]),
      assistant(1_000),
      { ...result("recall-1", 10, "tool_result_get"), isError: true },
    ];
    expect(recallToolResult(messages, "recall-1", undefined, 20_000).found).toBe(false);
  });

  it("REVERSE: says so when the id is unknown or empty", () => {
    const messages = turn("call", 120_000, [4_000]);
    for (const id of ["call-9", "", 42]) {
      const recalled = recallToolResult(messages, id, undefined, 20_000);
      expect(recalled.found).toBe(false);
      expect(JSON.stringify(recalled.content)).toContain("没有编号为");
    }
  });

  it("REVERSE: a missing id does not tell the model to redo an operation that has consequences", () => {
    const text = JSON.stringify(
      recallToolResult(turn("call", 120_000, [4_000]), "call-9", undefined, 20_000).content,
    );
    expect(text).not.toContain("重新执行那次工具");
    expect(text).toContain("有后果的操作不要为了看结果重做");
  });
});
