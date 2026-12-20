import type { RuntimeProjectionContextBlock } from "@himawari-agent/application/runtime-port";
import { CHAT_MATERIAL_NOW_EMPTY } from "@himawari-agent/prompt-catalog";
import { describe, expect, it } from "vitest";
import { attachedMaterial, materialToAttach, sentMaterial } from "../src/turn-material.js";

const TIME_ZONE = "Asia/Tokyo";

const block = (
  kind: RuntimeProjectionContextBlock["kind"],
  ref: string,
  content: string,
): RuntimeProjectionContextBlock => ({
  authority: "non-authoritative",
  kind,
  ref,
  content,
  dataClassification: "private",
});

const turn = (...blocks: RuntimeProjectionContextBlock[]) => ({
  role: "user",
  content: [
    {
      type: "text",
      text: [
        "<himawari-context>",
        "本轮请求时间：2026-12-18T17:00:00+09:00",
        ...blocks.map((item) => sentMaterial(item, TIME_ZONE)),
        "</himawari-context>",
        "",
        "<owner-message>",
        "你好",
        "</owner-message>",
      ].join("\n"),
    },
  ],
});

const agenda = block("owner-agenda", "owner-agenda:agent", "安排：\n- 12/20 交报告");
const memory = block("memory", "memory-1", "喝美式，记于 2026-12-11T12:38:12Z");
const recall = block("conversation-recall", "conversation-recall", "以前聊过海南");

describe("turn material", () => {
  it("compares what was sent, so a UTC instant shown in the owner's time zone still counts as the same", () => {
    expect(sentMaterial(memory, TIME_ZONE)).toContain("2026-12-11T21:38:12+09:00");
    expect(materialToAttach([memory], [turn(memory)], TIME_ZONE)).toEqual([]);
  });

  it("only looks at the generation after the last compaction summary", () => {
    const history = [turn(agenda), { role: "compactionSummary", summary: "前面", tokensBefore: 1 }];
    expect(attachedMaterial(history).size).toBe(0);
    expect(materialToAttach([agenda], history, TIME_ZONE)).toEqual([
      sentMaterial(agenda, TIME_ZONE),
    ]);
  });

  it("keeps the latest copy of each item, so going back to an earlier version is sent again", () => {
    const changed = { ...agenda, content: "安排：\n- 12/21 交报告" };
    expect(materialToAttach([agenda], [turn(agenda), turn(changed)], TIME_ZONE)).toEqual([
      sentMaterial(agenda, TIME_ZONE),
    ]);
  });

  it("says once that a standing item is gone, and never for an item that was only found for an earlier turn", () => {
    const first = materialToAttach([], [turn(agenda, memory, recall)], TIME_ZONE);
    expect(first).toHaveLength(1);
    expect(first[0]).toContain('"kind":"owner-agenda"');
    expect(first[0]).toContain(CHAT_MATERIAL_NOW_EMPTY.text);
    const told = {
      role: "user",
      content: `<himawari-context>\n${first[0]}\n</himawari-context>\n`,
    };
    expect(materialToAttach([], [turn(agenda, memory, recall), told], TIME_ZONE)).toEqual([]);
  });

  it("REVERSE: ignores text an owner typed that only looks like a context segment", () => {
    const typed = {
      role: "user",
      content: `你看这个 <himawari-context>\n${sentMaterial(agenda, TIME_ZONE)}\n</himawari-context>\n`,
    };
    expect(materialToAttach([agenda], [typed], TIME_ZONE)).toEqual([
      sentMaterial(agenda, TIME_ZONE),
    ]);
  });
});
