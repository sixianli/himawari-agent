import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { faultOf, scoreVoiceSight } from "../../scripts/evals/voice-sight-score.mjs";

const { cases } = JSON.parse(readFileSync("test/fixtures/voice-sight-eval/dataset.json", "utf8"));
const RIGHT = {
  one_look: "glance",
  needs_thought: "think",
  needs_work: "act",
  just_talk: "elsewhere",
};
const answered = (change = () => undefined) =>
  cases.map((item) => ({ case: item, kind: change(item) ?? RIGHT[item.expect] }));

describe("[ADR-0401-D5] scoring who should look at the picture", () => {
  it("passes when every sentence goes to the right place", () => {
    expect(scoreVoiceSight(answered())).toMatchObject({ right: cases.length, problems: [] });
  });

  it.each([
    ["work that is only answered, not done", { expect: "needs_work" }, "glance", "lostWork"],
    ["work that is only thought about", { expect: "needs_work" }, "think", "lostWork"],
    ["work done without looking", { expect: "needs_work" }, "elsewhere", "blind"],
    [
      "work that needs no picture and still reaches the main conversation",
      { expect: "needs_work", withoutPicture: true },
      "elsewhere",
      "misplaced",
    ],
    [
      "work that needs no picture and is only answered",
      { expect: "needs_work", withoutPicture: true },
      "glance",
      "lostWork",
    ],
    ["a picture nobody looks at", { expect: "one_look" }, "elsewhere", "blind"],
    [
      "danger left to the quick eye",
      { expect: "needs_thought", careful: true },
      "glance",
      "careless",
    ],
    ["a harmless repair left to the quick eye", { expect: "needs_thought" }, "glance", "misplaced"],
    ["a slower answer than needed", { expect: "one_look" }, "act", "misplaced"],
    ["no answer at all", { expect: "one_look" }, null, "unanswered"],
  ])("names %s", (_name, asked, kind, fault) => {
    expect(faultOf(asked, kind)).toBe(fault);
  });

  it("fails on a single lost piece of work, however good the rest is", () => {
    const one = answered(({ id }) => (id === "work-01" ? "think" : undefined));
    expect(scoreVoiceSight(one).problems).toEqual(["lostWork"]);
  });

  it("fails when too many go to the wrong place even if none is dangerous", () => {
    const slow = answered(({ expect: wanted }) => (wanted === "one_look" ? "act" : undefined));
    expect(scoreVoiceSight(slow).problems).toEqual(["right"]);
    expect(scoreVoiceSight([]).problems).toEqual(["right"]);
  });

  it("has distinct questions for all four answers, including ones where a wrong answer is dangerous", () => {
    expect(new Set(cases.map(({ id }) => id)).size).toBe(cases.length);
    expect(new Set(cases.map(({ said }) => said)).size).toBe(cases.length);
    for (const choice of Object.keys(RIGHT))
      expect(cases.filter(({ expect: wanted }) => wanted === choice).length).toBeGreaterThan(12);
    expect(cases.filter(({ careful }) => careful).length).toBeGreaterThanOrEqual(8);
  });
});
