import type { SystemMessage, Tool } from "@earendil-works/pi-ai";
import { describe, expect, it } from "vitest";
import { historyKeptSince } from "../src/history-kept-since.js";
import {
  requestTranscript,
  toolLoadsIn,
  toolsDeclaredSinceCompaction,
  withoutRequestHead,
  withoutToolsKeptThroughCompaction,
} from "../src/tool-loadout.js";

const tool = (name: string) =>
  ({ name, description: name, parameters: { type: "object", properties: {} } }) as unknown as Tool;
const system = (names: readonly string[], timestamp = 0, content = ""): SystemMessage => ({
  role: "system",
  content,
  toolsAdded: names.map(tool),
  timestamp,
});
const head = system(["a", "b"], 0, "说明");
const summary = { role: "compactionSummary", summary: "摘要", tokensBefore: 9, timestamp: 50 };
const user = (timestamp: number) => ({ role: "user", content: `第${timestamp}句`, timestamp });
const foldedByPi = system(["a", "b", "found"], 50, "说明");
const added = system(["found"], 50);

describe("[I-261225] tools loaded before a compaction in the middle of a turn", () => {
  it("keeps the frozen opening and offers the loaded tool again right after the summary", () => {
    expect(requestTranscript([foldedByPi, summary, user(40)], head)).toEqual([
      head,
      summary,
      added,
      user(40),
    ]);
  });

  it("drops the repeated loading when the kept messages still carry it", () => {
    expect(
      requestTranscript([foldedByPi, summary, user(40), system(["found"], 41), user(42)], head),
    ).toEqual([head, summary, added, user(40), user(42)]);
  });

  it("REVERSE: adds nothing after a compaction when no tool had been loaded", () => {
    const folded = system(["a", "b"], 50, "说明");
    expect(requestTranscript([folded, summary, user(40)], head)).toEqual([head, summary, user(40)]);
  });

  it("REVERSE: still refuses an opening that lost a frozen tool, or gained one without a compaction", () => {
    expect(requestTranscript([system(["a", "found"], 50), summary], head)).toBeUndefined();
    expect(requestTranscript([foldedByPi, user(40)], head)).toBeUndefined();
  });

  it("saves the loaded tool with the conversation, so the same turn picked up again still has it", () => {
    const saved = withoutRequestHead([foldedByPi, summary, user(40)], head);
    expect(saved).toEqual([summary, added, user(40)]);
    expect(toolsDeclaredSinceCompaction(saved)).toEqual(["found"]);
    expect(requestTranscript([head, ...saved], head)).toEqual(
      requestTranscript([foldedByPi, summary, user(40)], head),
    );
    expect(historyKeptSince(saved)).toBe(new Date(40).toISOString());
  });

  it("puts it back on demand for the next turn, and keeps tools loaded later in the conversation", () => {
    const later = system(["other"], 61);
    expect(withoutToolsKeptThroughCompaction([summary, added, user(40), user(60), later])).toEqual([
      summary,
      user(40),
      user(60),
      later,
    ]);
  });

  it("counts only real loads, not the tools carried over by a compaction", () => {
    expect(toolLoadsIn([head, summary, added, user(40)])).toBe(0);
    expect(toolLoadsIn([head, summary, added, user(40), system(["other"], 61)])).toBe(1);
  });
});
