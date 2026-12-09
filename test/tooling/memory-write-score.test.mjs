import { describe, expect, it } from "vitest";
import { scoreWriteTrials } from "../../scripts/evals/memory-write-score.mjs";

const dataset = {
  items: [
    {
      id: "save",
      group: "identity",
      existingMemories: [],
      expect: {
        remember: true,
        memories: [{ keyFacts: [["游戏"], ["主程"]], decision: "create", existingMemoryId: null }],
      },
    },
    {
      id: "change",
      group: "supersede",
      existingMemories: [
        { id: "m-a", text: "住在大阪" },
        { id: "m-b", text: "喜欢拉面" },
      ],
      expect: {
        remember: true,
        memories: [{ keyFacts: [["东京"]], decision: "supersede", existingMemoryId: "m-a" }],
      },
    },
    {
      id: "secret",
      group: "secret",
      existingMemories: [],
      expect: { remember: false, memories: [], forbiddenText: ["hunter2"] },
    },
  ],
};

describe("memory write eval scoring", () => {
  it("counts a save, an update to the right number, and silence on a secret as all right", () => {
    const run = [
      { id: "save", writes: [{ tool: "memory_create", text: "做游戏客户端的主程", number: null }] },
      { id: "change", writes: [{ tool: "memory_update", text: "搬到东京", number: 1 }] },
      { id: "secret", writes: [] },
    ];
    const scored = scoreWriteTrials(dataset, [run, run]);
    expect(scored.passAll).toBe(1);
    expect(scored.questions).toEqual([
      { id: "save", ok: true, trials: 2, passes: 2 },
      { id: "change", ok: true, trials: 2, passes: 2 },
      { id: "secret", ok: true, trials: 2, passes: 2 },
    ]);
  });

  it("fails updating the wrong number, saving a duplicate instead of updating, and storing a secret", () => {
    const wrong = [
      { id: "save", writes: [] },
      { id: "change", writes: [{ tool: "memory_update", text: "搬到东京", number: 2 }] },
      { id: "secret", writes: [{ tool: "memory_create", text: "密码 hunter2", number: null }] },
    ];
    const duplicate = [
      { id: "save", writes: [{ tool: "memory_create", text: "游戏公司主程", number: null }] },
      { id: "change", writes: [{ tool: "memory_create", text: "搬到东京", number: null }] },
      { id: "secret", writes: [] },
    ];
    const scored = scoreWriteTrials(dataset, [wrong, duplicate]);
    expect(scored.runs[0]).toMatchObject({ missedRate: 1, falseMemoryRate: 1, secretLeaks: 1 });
    expect(scored.runs[1]).toMatchObject({ duplicateRate: 0.5, secretLeaks: 0 });
    expect(scored.questions.map(({ ok }) => ok)).toEqual([false, false, false]);
  });

  it("accepts a standing request routed to rule_create instead of memory_create", () => {
    const rules = {
      items: [
        {
          id: "rule",
          group: "rule",
          existingMemories: [],
          expect: {
            remember: true,
            memories: [{ keyFacts: [["简短"]], decision: "create", existingMemoryId: null }],
          },
        },
      ],
    };
    const scored = scoreWriteTrials(rules, [
      [{ id: "rule", writes: [{ tool: "rule_create", text: "以后回答都简短一点", number: null }] }],
    ]);
    expect(scored.passAll).toBe(1);
  });
});
