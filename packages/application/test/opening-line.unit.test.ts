import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type ExecutionLiveEvent, ExecutionLiveFeed, OpeningLine } from "../src/index.js";
import { executionMessageItemId } from "../src/services/thread-execution-projection.js";

const threadId = "thread-opening";
const runId = "run-opening";
const OPENING = "我先搜一下昨晚到今早的新闻，再写成简报。";

describe("[ADR-0429] the sentence before the first tool goes on the progress line, not into a bubble", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  const itemId = (timestamp: number) => executionMessageItemId(runId, timestamp);

  function talk() {
    const feed = new ExecutionLiveFeed();
    const line = new OpeningLine(feed);
    const bubbles = new Map<string, string>();
    feed.subscribe((event: ExecutionLiveEvent) => {
      if (event.kind !== "text") return;
      const before = bubbles.get(event.itemId) ?? "";
      bubbles.set(event.itemId, before.slice(0, event.offset) + event.text);
    });
    return {
      feed,
      line,
      shown: () => [...bubbles.values()].filter((text) => text !== ""),
      says: (timestamp: number, text: string) =>
        line.assistantText({ threadId, runId, timestamp, text }),
      calls: (...calls: readonly (readonly [string, string])[]) =>
        line.toolProgress({
          threadId,
          runId,
          calls: calls.map(([id, name]) => ({ id, name, arguments: {}, bytes: 0 })),
        }),
    };
  }

  it("never shows it in a bubble, and drops it once the next reply starts a step", () => {
    const { feed, shown, says, calls } = talk();
    says(1, "我先搜一下");
    says(1, OPENING);
    calls(["call-1", "web_search"]);
    calls(["call-1", "web_search"], ["call-2", "web_search"]);
    calls();
    vi.advanceTimersByTime(5_000);
    expect(shown()).toEqual([]);
    expect(feed.openingOf(runId)).toBe(OPENING);
    calls(["call-3", "bash"]);
    expect(feed.openingOf(runId)).toBeNull();
    expect(shown()).toEqual([]);
  });

  it("REVERSE: an answer without a tool is a bubble, half a second late at most", () => {
    const { feed, shown, says } = talk();
    says(1, "现在是");
    expect(shown()).toEqual([]);
    vi.advanceTimersByTime(500);
    expect(shown()).toEqual(["现在是"]);
    says(1, "现在是六点四十。");
    expect(shown()).toEqual(["现在是六点四十。"]);
    expect(feed.openingOf(runId)).toBeNull();
  });

  it("REVERSE: more than one sentence shows at once and stays a bubble when a tool follows", () => {
    const { feed, shown, says, calls } = talk();
    says(1, "今天有雨。我再看看路况");
    expect(shown()).toEqual(["今天有雨。我再看看路况"]);
    calls(["call-1", "web_fetch"]);
    expect(shown()).toEqual(["今天有雨。我再看看路况"]);
    expect(feed.openingOf(runId)).toBeNull();
  });

  it("REVERSE: a tool that does no visible work leaves the sentence as the answer", () => {
    const { feed, shown, says, calls } = talk();
    says(1, "好，记下了。");
    calls(["call-1", "tool_search"]);
    expect(shown()).toEqual(["好，记下了。"]);
    expect(feed.openingOf(runId)).toBeNull();
  });

  it("takes a late one back out of its bubble", () => {
    const { feed, shown, says, calls } = talk();
    says(1, OPENING);
    vi.advanceTimersByTime(900);
    expect(shown()).toEqual([OPENING]);
    calls(["call-1", "web_search"]);
    expect(shown()).toEqual([]);
    expect(feed.openingOf(runId)).toBe(OPENING);
  });

  it("puts one that still matters above the answer, and leaves one that has expired out", () => {
    const kept = talk();
    kept.says(1, OPENING);
    kept.calls(["call-1", "web_search"]);
    kept.calls();
    kept.says(2, "写好了。");
    expect(kept.shown()).toEqual([OPENING, "写好了。"]);

    const expired = talk();
    expired.says(1, OPENING);
    expired.calls(["call-1", "web_search"]);
    expired.calls();
    expired.line.withdraw({ threadId, runId, timestamp: 1 });
    expired.says(2, "写好了。");
    expect(expired.shown()).toEqual(["写好了。"]);
  });

  it("counts the moment it reached the line as her first words", () => {
    const { feed, says, calls } = talk();
    says(1, OPENING);
    expect(feed.firstEmittedAt(runId)).toBeNull();
    calls(["call-1", "web_search"]);
    expect(feed.firstEmittedAt(runId)).not.toBeNull();
  });

  it("is not handed again to someone who opens the conversation", () => {
    const { feed, says, calls } = talk();
    says(1, OPENING);
    calls(["call-1", "web_search"]);
    expect(feed.current(threadId)).toEqual([]);
    expect(feed.isWithdrawn({ runId, itemId: itemId(1) })).toBe(true);
  });

  it("[I-261231-h6ak] taken back while it is still held, it never reaches the screen", () => {
    const { line, shown, says } = talk();
    says(1, "Now Tool Now Go");
    line.withdraw({ threadId, runId, timestamp: 1 });
    vi.advanceTimersByTime(5_000);
    expect(shown()).toEqual([]);
    says(2, "写好了。");
    vi.advanceTimersByTime(500);
    expect(shown()).toEqual(["写好了。"]);
  });

  it("[I-261231-ik1j] a later sentence taken back does not bring the first one back, nor the other way round", () => {
    const { feed, line, shown, says, calls } = talk();
    says(1, OPENING);
    calls(["call-1", "web_search"]);
    calls();
    line.withdraw({ threadId, runId, timestamp: 1 });
    says(2, "我再打开第一家看看。");
    calls(["call-2", "browser"]);
    line.withdraw({ threadId, runId, timestamp: 2 });
    says(3, "找到了。");
    expect(shown()).toEqual(["找到了。"]);
    expect([1, 2, 3].map((at) => feed.isWithdrawn({ runId, itemId: itemId(at) }))).toEqual([
      true,
      true,
      false,
    ]);
  });

  it("stops holding the moment the reply ends without a tool", () => {
    const { shown, says, calls } = talk();
    says(1, "六点四十。");
    calls();
    expect(shown()).toEqual(["六点四十。"]);
  });

  it("[ADR-0365] keeps the words of a call that is read aloud, at once and whole", () => {
    const early = talk();
    early.line.readAloud(runId);
    early.says(1, OPENING);
    early.calls(["call-1", "web_search"]);
    expect(early.shown()).toEqual([OPENING]);
    const late = talk();
    late.says(1, OPENING);
    late.calls(["call-1", "web_search"]);
    late.line.readAloud(runId);
    expect(late.shown()).toEqual([OPENING]);
    expect(late.feed.openingOf(runId)).toBeNull();
  });
});
