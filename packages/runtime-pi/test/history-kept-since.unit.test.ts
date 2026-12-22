import { convertToLlm } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";
import { historyKeptSince, lastSummaryId } from "../src/history-kept-since.js";

const user = (text: string, timestamp: number) => ({ role: "user", content: text, timestamp });
const summary = (text: string, timestamp: number) => ({
  role: "compactionSummary",
  summary: text,
  tokensBefore: 1000,
  timestamp,
});

describe("lastSummaryId", () => {
  it("is null when the history has never been compacted", () => {
    expect(lastSummaryId([user("hi", 1), user("again", 2)])).toBeNull();
  });

  it("stays the same while turns are appended after the same compaction", () => {
    const base = [user("hi", 1), summary("first", 2), user("after", 3)];
    expect(lastSummaryId([...base, user("more", 4)])).toBe(lastSummaryId(base));
  });

  it("changes when a new compaction summary is appended", () => {
    const once = [user("hi", 1), summary("first", 2), user("after", 3)];
    const twice = [...once, summary("second", 4)];
    expect(lastSummaryId(once)).not.toBeNull();
    expect(lastSummaryId(twice)).not.toBe(lastSummaryId(once));
  });

  it("tells apart summaries written at the same instant with different text", () => {
    expect(lastSummaryId([summary("a", 2)])).not.toBe(lastSummaryId([summary("b", 2)]));
  });

  it("counts branch summaries as a compaction point", () => {
    const id = lastSummaryId([
      user("hi", 1),
      { role: "branchSummary", summary: "x", timestamp: 2 },
    ]);
    expect(id).toMatch(/^branchSummary:/);
  });

  it("keeps the same id once the summary is restored into a later run as Pi's user message", () => {
    const raw = summary("前面聊了天气。", 2);
    const [restored] = convertToLlm([raw as never]);
    expect(restored?.role).toBe("user");
    const id = lastSummaryId([raw, user("after", 3)]);
    expect(id).not.toBeNull();
    expect(lastSummaryId([restored, user("after", 3), user("more", 4)])).toBe(id);
  });

  it("REVERSE: an owner message that only mentions a summary is not a compaction point", () => {
    expect(
      lastSummaryId([user("The conversation history before this point was compacted", 1)]),
    ).toBeNull();
  });
});

describe("historyKeptSince", () => {
  const kept = user("留下的那句", Date.parse("2026-12-20T01:10:00.000Z"));
  const raw = summary("前面聊了天气。", Date.parse("2026-12-20T01:20:00.000Z"));

  it("names the same first kept message once the summary is restored into a later run", () => {
    const [restored] = convertToLlm([raw as never]);
    expect(historyKeptSince([raw, kept])).toBe("2026-12-20T01:10:00.000Z");
    expect(historyKeptSince([restored, kept])).toBe("2026-12-20T01:10:00.000Z");
  });

  it("REVERSE: stays null when no summary was ever written", () => {
    expect(historyKeptSince([kept])).toBeNull();
  });
});
