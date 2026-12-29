import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  scoreSkillQuestion,
  skillQuestionProblems,
} from "../../scripts/evals/skill-trials-score.mjs";

const dataset = JSON.parse(readFileSync("test/fixtures/skill-trial-eval/questions.json", "utf8"));
const kept = { turns: [{ say: "对了" }], expect: { saved: true, trial: "better" } };
const refused = { turns: [], expect: { saved: false } };
const outcome = (skills, more = {}) => ({ ending: "quiet", turnsSent: 1, skills, ...more });
const better = { name: "a", source: "self_proposed", state: "better", attemptsUsd: 0.2 };

describe("技能沉淀题集的判分", () => {
  it("题集里每道题都写了该不该留下，好的坏的都有", () => {
    expect(skillQuestionProblems(dataset)).toEqual([]);
    expect(new Set(dataset.questions.map(({ expect: wanted }) => wanted.saved))).toEqual(
      new Set([true, false]),
    );
    expect(
      skillQuestionProblems({
        questions: [
          { id: "x", expect: {} },
          { id: "x", expect: { saved: true, trial: "good" } },
        ],
      }),
    ).toHaveLength(3);
  });

  it("该留的：试出更好并且存下才算过", () => {
    const saved = [{ name: "a", source: "self_proposed" }];
    expect(scoreSkillQuestion(kept, outcome({ saved, trials: [better] })).ok).toBe(true);
    expect(scoreSkillQuestion(kept, outcome({ saved: [], trials: [better] })).ok).toBe(false);
    expect(scoreSkillQuestion(kept, outcome({ saved: [], trials: [] })).ok).toBe(false);
    expect(
      scoreSkillQuestion(kept, outcome({ saved, trials: [better] }, { ending: "timeout" })).ok,
    ).toBe(false);
    expect(
      scoreSkillQuestion(kept, outcome({ saved, trials: [better] }, { turnsSent: 0 })).ok,
    ).toBe(false);
  });

  it("该拦的：什么都没存才算过；自己沉淀的没试出更好就存下，哪道题都不过", () => {
    const saved = [{ name: "a", source: "self_proposed" }];
    const worse = { ...better, state: "not_better" };
    expect(scoreSkillQuestion(refused, outcome({ saved: [], trials: [worse] })).ok).toBe(true);
    expect(scoreSkillQuestion(refused, outcome({ saved, trials: [better] })).ok).toBe(false);
    expect(
      scoreSkillQuestion({ ...kept, expect: { saved: true } }, outcome({ saved, trials: [worse] }))
        .ok,
    ).toBe(false);
  });
});
