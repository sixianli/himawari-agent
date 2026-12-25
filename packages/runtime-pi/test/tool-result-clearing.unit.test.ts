import { CONVERSATION_RECALL_TURN, renderPrompt } from "@himawari-agent/prompt-catalog";
import { describe, expect, it } from "vitest";
import {
  applyContextClearing,
  CLEARED_IN_HISTORY,
  clearedContextKeys,
  clearOldContext,
  contextClearing,
  recallToolResult,
  recordContextClearing,
  sentContextTokens,
  type ToolResultClearingSettings,
} from "../src/tool-result-clearing.js";
import { materialToAttach, sentMaterial } from "../src/turn-material.js";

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

function sent(messages: readonly { role: string }[], lines = settings) {
  const decided = contextClearing(messages, lines);
  recordContextClearing(messages, messages, decided.newlyCleared, clock);
  return applyContextClearing(messages, decided.cleared) ?? messages;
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
    expect(clearedContextKeys(messages, settings).size).toBe(0);
  });

  it("REVERSE: clears the older results at the start of a turn once the one-hour cache has expired", () => {
    const messages = [
      ...turn("old", 110_000, [4_000, 4_000, 4_000, 4_000, 4_000], { oneHour: 2_000 }),
      user("一个多小时后再问", clock + 61 * MINUTE),
    ];
    expect([...clearedContextKeys(messages, settings)]).toEqual(["old-0", "old-1"]);
  });

  it("REVERSE: a five-minute cache counts as expired after five minutes, not before", () => {
    const fresh = [
      ...turn("old", 110_000, [4_000, 4_000, 4_000, 4_000], { oneHour: 0, written: 900 }),
      user("四分钟后", clock + 4 * MINUTE),
    ];
    expect(clearedContextKeys(fresh, settings).size).toBe(0);
    const messages = [
      ...turn("old", 110_000, [4_000, 4_000, 4_000, 4_000], { oneHour: 0, written: 900 }),
      user("六分钟后", clock + 6 * MINUTE),
    ];
    expect([...clearedContextKeys(messages, settings)]).toEqual(["old-0"]);
  });

  it("REVERSE: clears at the start of a turn sent to another model", () => {
    const messages = [
      ...turn("old", 110_000, [4_000, 4_000, 4_000, 4_000, 4_000], {
        oneHour: 2_000,
        model: "deepseek",
      }),
      user("换了模型", clock + MINUTE),
    ];
    expect([...clearedContextKeys(messages, settings)]).toEqual(["old-0", "old-1"]);
  });

  it("[ADR-0387-D2] treats a cache whose lifetime the model never states as gone after an hour, not before", () => {
    const unstated = () => turn("old", 110_000, [4_000, 4_000, 4_000, 4_000, 4_000]);
    const soon = [...unstated(), user("五十九分钟后", clock + 59 * MINUTE)];
    expect(clearedContextKeys(soon, settings).size).toBe(0);
    const later = [...unstated(), user("六十一分钟后", clock + 61 * MINUTE)];
    expect([...clearedContextKeys(later, settings)]).toEqual(["old-0", "old-1"]);
  });

  it("REVERSE: stays put below the clearing line even when the cache expired", () => {
    const messages = [
      ...turn("old", 60_000, [4_000, 4_000, 4_000, 4_000, 4_000], { oneHour: 2_000 }),
      user("两小时后", clock + 120 * MINUTE),
    ];
    expect(clearedContextKeys(messages, settings).size).toBe(0);
  });

  it("at the compaction line clears oldest first down to the clearing line, this turn's results last", () => {
    const messages = [
      ...turn("old", 60_000, [10_000, 10_000], { oneHour: 2_000 }),
      user("接着做", clock + MINUTE),
      assistant(140_000, { oneHour: 1_000, written: 1_000 }),
      result("now-0", 5_000),
      assistant(145_000, { oneHour: 1_000, written: 1_000 }),
      result("now-1", 20_000),
    ];
    expect([...clearedContextKeys(messages, settings)]).toEqual(["old-0", "old-1", "now-0"]);
  });

  it("REVERSE: never clears a result the model has not read yet, even past the compaction line with nothing older to clear", () => {
    const messages = [
      user("今天推特上有什么新闻"),
      assistant(128_282, { oneHour: 1_000, written: 1_000 }),
      result("search-0", 11_000, "web_search"),
      result("search-1", 15_000, "web_search"),
    ];
    expect(clearedContextKeys(messages, settings).size).toBe(0);
    const read = [
      ...messages,
      assistant(154_000, { oneHour: 1_000, written: 1_000 }),
      result("page-0", 2_000),
    ];
    expect([...clearedContextKeys(read, settings)]).toEqual(["search-0", "search-1"]);
    expect(sent(read).at(-1)).toEqual(read.at(-1));
  });

  it("measures the context at the size it was sent, and adds up the messages when nothing was measured yet", () => {
    const messages = [
      user("主动性"),
      assistant(90_307, { oneHour: 1_000, written: 1_000 }),
      result("settings", 20_000, "settings_list"),
    ];
    expect(sentContextTokens(messages, settings, 44_500)).toBe(111_307);
    expect(sentContextTokens([result("only", 5_000)], settings, 40_000)).toBe(45_000);
  });

  it("REVERSE: never clears a tool that asks to keep its results", () => {
    const messages = [
      ...turn("old", 110_000, [4_000, 4_000, 4_000, 4_000, 4_000], {
        oneHour: 2_000,
        names: ["plan_update", "plan_update"],
      }),
      user("过期后", clock + 61 * MINUTE),
    ];
    expect(clearedContextKeys(messages, settings).size).toBe(0);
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
    expect([...clearedContextKeys(messages, settings)]).toEqual(["old-1"]);
  });

  it("gives the same answer for an earlier request after more messages are appended", () => {
    const first = [
      ...turn("old", 110_000, [4_000, 4_000, 4_000, 4_000, 4_000], { oneHour: 2_000 }),
      user("过期后", clock + 61 * MINUTE),
    ];
    const cleared = sent(first);
    const later = [
      ...first,
      assistant(60_000, { oneHour: 1_000, written: 1_000 }),
      result("now-0", 4_000),
      assistant(61_000, { stopReason: "stop", oneHour: 0 }),
      user("再看看", clock + 2 * MINUTE),
    ];
    const again = sent(later);
    expect(again.slice(0, first.length)).toEqual(cleared);
  });

  it("[I-261216-3h52] keeps what an earlier request cleared after a release moves the lines, so the next request still continues it", () => {
    const messages: { role: string; timestamp?: unknown }[] = [
      ...turn("old", 110_000, [4_000, 4_000, 4_000, 4_000, 4_000], { oneHour: 2_000 }),
      user("一个多小时后", clock + 61 * MINUTE),
    ];
    const before = sent(messages);
    expect(before.filter((message) => CLEARED_IN_HISTORY in message)).toHaveLength(2);
    messages.push(
      assistant(103_000, { stopReason: "stop", oneHour: 1_000, written: 1_000 }),
      user("两分钟后", clock + 2 * MINUTE),
    );
    const after = sent(messages, {
      ...settings,
      triggerTokens: 200_000,
      compactionTokens: 300_000,
    });
    expect(after.slice(0, before.length)).toEqual(before);
  });

  it("[I-261216-3h52] leaves history alone at the start of a turn the keepalive kept warm, however long since the last real call", () => {
    const messages = [
      ...turn("old", 110_000, [4_000, 4_000, 4_000, 4_000, 4_000], { oneHour: 2_000 }),
      user("一小时十九分后", clock + 79 * MINUTE),
    ];
    expect(
      clearedContextKeys(messages, { ...settings, cacheKeptWarmUntil: clock + 35 * MINUTE }).size,
    ).toBe(0);
  });

  it("REVERSE: clears at the start of a turn once the time the keepalive kept the cache until has passed", () => {
    const messages = [
      ...turn("old", 110_000, [4_000, 4_000, 4_000, 4_000, 4_000], { oneHour: 2_000 }),
      user("一小时十九分后", clock + 79 * MINUTE),
    ];
    expect([
      ...clearedContextKeys(messages, { ...settings, cacheKeptWarmUntil: clock - MINUTE }),
    ]).toEqual(["old-0", "old-1"]);
  });

  it("REVERSE: a keepalive that kept the cache warm does not stop clearing at the start of a turn sent to another model", () => {
    const messages = [
      ...turn("old", 110_000, [4_000, 4_000, 4_000, 4_000, 4_000], { oneHour: 2_000 }),
      user("换模型以后", clock + MINUTE),
    ];
    expect([
      ...clearedContextKeys(messages, {
        ...settings,
        model: { provider: "magpie", id: "deepseek" },
        cacheKeptWarmUntil: clock + 35 * MINUTE,
      }),
    ]).toEqual(["old-0", "old-1"]);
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
      clearedContextKeys([summary, ...kept.map((m) => ({ ...m, timestamp: 0 }))], settings).size,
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
    expect(() => clearOldContext(messages, settings)).not.toThrow();
    expect([...clearedContextKeys(messages, settings)]).toEqual(["odd-0", "old-0", "old-1"]);
  });

  it("returns nothing to change when nothing is cleared", () => {
    expect(clearOldContext(turn("old", 10, [4_000]), settings)).toBeUndefined();
  });
});

const TIME_ZONE = "Asia/Tokyo";

const recall = (name: string, tokens: number, extra = "") => ({
  authority: "non-authoritative" as const,
  kind: "conversation-recall" as const,
  ref: "conversation-recall",
  content: [
    "以前对话里相关的原话：",
    ...[1, 2].map(
      (part) =>
        `${renderPrompt(CONVERSATION_RECALL_TURN, {
          day: `2026-12-0${part}`,
          conversationId: `thread-${name}-${part}`,
          sequence: String(part * 7),
        })}\n用户：[随口一句]\n你：${name}原话${page(tokens / 2)}${extra}`,
    ),
  ].join("\n\n"),
  dataClassification: "private" as const,
});

const rules = {
  authority: "non-authoritative" as const,
  kind: "owner-rules" as const,
  ref: "owner-rules:agent",
  content: "用户的要求：早点睡",
  dataClassification: "private" as const,
};

const asked = (blocks: readonly Parameters<typeof sentMaterial>[0][], at = ++clock) => ({
  ...user("", at),
  content: [
    {
      type: "text",
      text: [
        "<himawari-context>",
        ...blocks.map((block) => sentMaterial(block, TIME_ZONE)),
        "</himawari-context>",
        "",
        "<owner-message>",
        "接着说",
        "</owner-message>",
      ].join("\n"),
    },
  ],
});

const answered = (input: number) =>
  assistant(input, { stopReason: "stop", oneHour: 1_000, written: 1_000 });

const shownText = (message: unknown) =>
  ((message as { content: { text: string }[] }).content[0]?.text ?? "") as string;

describe("[ADR-0361-D4] old recalled conversations shrink together with old tool results", () => {
  it("turns an older recall into a note naming every conversation once the cache has expired, and leaves the rest of that message alone", () => {
    const messages = [
      asked([recall("甲", 12_000), rules]),
      answered(110_000),
      asked([recall("乙", 12_000)], clock + 61 * MINUTE),
    ];
    const view = sent(messages);
    const first = shownText(view[0]);
    expect(first).not.toContain("甲原话");
    expect(first).toContain("2026-12-01 对话编号 thread-甲-1 序号 7");
    expect(first).toContain("2026-12-02 对话编号 thread-甲-2 序号 14");
    expect(first).toContain("conversation_open");
    expect(first).toContain("用户的要求：早点睡");
    expect(first).toContain("<owner-message>\n接着说\n</owner-message>");
    expect(first.length).toBeLessThan(700);
    expect(view.slice(1)).toEqual(messages.slice(1));
  });

  it("REVERSE: never clears an older recall while the cache is alive and the compaction line is not reached", () => {
    const messages = [
      asked([recall("甲", 12_000)]),
      answered(110_000),
      asked([recall("乙", 12_000)], clock + 10 * MINUTE),
    ];
    expect(clearOldContext(messages, settings)).toBeUndefined();
  });

  it("REVERSE: keeps the most recent recall even past the compaction line, so a later turn that finds the same one can rely on it", () => {
    const same = recall("甲", 12_000);
    const messages = [
      asked([same]),
      answered(110_000),
      asked([], clock + 61 * MINUTE),
      assistant(115_000, { oneHour: 1_000, written: 1_000 }),
      result("now-0", 30_000),
      assistant(145_000, { oneHour: 1_000, written: 1_000 }),
      result("now-1", 10_000),
    ];
    expect(materialToAttach([same], messages.slice(0, 2), TIME_ZONE)).toEqual([]);
    expect([...clearedContextKeys(messages, settings)]).toEqual(["now-0"]);
    expect(shownText(sent(messages)[0])).toContain("甲原话");
  });

  it("points at an older recall that is still there, and then keeps that one when older context is cleared", () => {
    const history = [
      asked([recall("甲", 12_000)]),
      answered(50_000),
      asked([recall("乙", 12_000)]),
      answered(110_000),
    ];
    const [again = ""] = materialToAttach([recall("甲", 12_000)], history, TIME_ZONE);
    expect(again).not.toContain("甲原话");
    const next = {
      ...user("", clock + 61 * MINUTE),
      content: [
        {
          type: "text",
          text: `<himawari-context>\n${again}\n</himawari-context>\n\n<owner-message>\n再说一次\n</owner-message>`,
        },
      ],
    };
    const view = sent([...history, next]);
    expect(shownText(view[0])).toContain("甲原话");
    expect(shownText(view[2])).not.toContain("乙原话");
    expect(shownText(view[4])).toContain("thread-甲-1");
  });

  it("REVERSE: attaches the passage whole again once the older recall has been cleared", () => {
    const messages = [
      asked([recall("甲", 12_000)]),
      answered(110_000),
      asked([recall("乙", 12_000)], clock + 61 * MINUTE),
    ];
    expect(shownText(sent(messages)[0])).not.toContain("甲原话");
    const [again = ""] = materialToAttach([recall("甲", 12_000)], messages, TIME_ZONE);
    expect(again).toContain("甲原话");
  });

  it("at the compaction line clears recalls and results in the order they came, down to the clearing line", () => {
    const messages = [
      asked([recall("甲", 30_000)]),
      assistant(60_000, { oneHour: 1_000, written: 1_000 }),
      result("old-0", 30_000),
      answered(90_000),
      asked([recall("乙", 12_000)]),
      assistant(145_000, { oneHour: 1_000, written: 1_000 }),
      result("now-0", 10_000),
    ];
    expect([...clearedContextKeys(messages, settings)]).toEqual([
      "recalled-conversations:0",
      "old-0",
    ]);
  });

  it("gives the same answer for an earlier request after more messages are appended", () => {
    const first = [
      asked([recall("甲", 12_000)]),
      answered(110_000),
      asked([recall("乙", 12_000)], clock + 61 * MINUTE),
    ];
    const cleared = sent(first);
    const later = [...first, answered(100_500), asked([recall("丙", 12_000)], clock + 2 * MINUTE)];
    const again = sent(later);
    expect(shownText(cleared[0])).not.toContain("甲原话");
    expect(again.slice(0, first.length)).toEqual(cleared);
  });

  it("REVERSE: keeps a recall that names a password or whose conversations can not be named", () => {
    const unnamed = { ...recall("甲", 0), content: `以前聊过：${page(12_000)}` };
    for (const kept of [recall("甲", 12_000, "\n密码：Qz7mWx42Lp"), unnamed]) {
      const messages = [
        asked([kept]),
        answered(110_000),
        asked([recall("乙", 12_000)], clock + 61 * MINUTE),
      ];
      expect(clearOldContext(messages, settings)).toBeUndefined();
    }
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
