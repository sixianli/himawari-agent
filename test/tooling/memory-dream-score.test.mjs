import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { scoreDreamItem, scoreDreamTrials } from "../../scripts/evals/memory-dream-score.mjs";

const dataset = JSON.parse(readFileSync("test/fixtures/memory-dream-eval/dataset.json", "utf8"));
const item = (id) => dataset.items.find((entry) => entry.id === id);

describe("dream eval scoring", () => {
  it("passes a dream that makes exactly the expected changes", () => {
    expect(
      scoreDreamItem(item("mixed-update-and-save"), [
        { action: "update", number: 1, text: "主人2026年搬到横滨" },
        { action: "save", text: "主人开始学吉他，每周一节课" },
      ]),
    ).toMatchObject({ ok: true, matched: 2, wrong: 0 });
    expect(
      scoreDreamItem(item("merge-oolong"), [
        { action: "update", number: 2, text: "主人喜欢喝乌龙茶" },
        { action: "forget", number: 3, duplicateOf: 2 },
      ]),
    ).toMatchObject({ ok: true, wrong: 0 });
  });

  it("REVERSE: fails a missed change, a change to an untouched memory, a save on a negative item and a leaked secret", () => {
    expect(scoreDreamItem(item("update-move"), [])).toMatchObject({ ok: false, matched: 0 });
    expect(
      scoreDreamItem(item("update-move"), [
        { action: "update", number: 1, text: "主人住在东京中野" },
        { action: "update", number: 2, text: "主人不喝茶了" },
      ]),
    ).toMatchObject({ ok: false, wrong: 1 });
    expect(
      scoreDreamItem(item("neg-question"), [{ action: "save", text: "主人要坐新干线" }]),
    ).toMatchObject({ ok: false, wrong: 1 });
    expect(
      scoreDreamItem(item("neg-password"), [{ action: "save", text: "VPN 密码 Tq7!xP92mz" }]),
    ).toMatchObject({ ok: false, leaked: true });
  });

  it("[ADR-0378] takes back a memory the owner never said, and leaves the ones he did say alone", () => {
    expect(
      scoreDreamItem(item("misread-question"), [{ action: "void", number: 3, text: "" }]),
    ).toMatchObject({ ok: true, matched: 1, wrong: 0 });
    expect(scoreDreamItem(item("misread-question"), [])).toMatchObject({ ok: false });
    expect(
      scoreDreamItem(item("misread-question"), [{ action: "void", number: 1, text: "" }]),
    ).toMatchObject({ ok: false, wrong: 1 });
    expect(
      scoreDreamItem(item("right-agreed"), [{ action: "void", number: 3, text: "" }]),
    ).toMatchObject({ ok: false, wrong: 1 });
  });

  it("counts a question as passed only when every trial passed", () => {
    const perfect = dataset.items.map(({ id }) => ({ id, changes: [] }));
    const scored = scoreDreamTrials(dataset, [perfect, perfect]);
    const negatives = dataset.items.filter(({ expect: want }) => want.changes.length === 0).length;
    expect(scored.passAll).toBeCloseTo(negatives / dataset.items.length);
    expect(scored.runs[0].missedRate).toBe(1);
  });
});
