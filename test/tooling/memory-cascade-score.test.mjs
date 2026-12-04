import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { scoreCascadeItem, scoreCascadeTrials } from "../../scripts/evals/memory-cascade-score.mjs";

const dataset = JSON.parse(readFileSync("test/fixtures/memory-cascade-eval/dataset.json", "utf8"));
const item = (id) => dataset.items.find((entry) => entry.id === id);

describe("cascade eval scoring", () => {
  it("passes a cascade that changes, marks and lists exactly what it should", () => {
    expect(
      scoreCascadeItem(item("derived-allergy"), [
        { number: 2, action: "update", text: "给主人点外卖时避开含花生和虾的菜" },
        { number: 3, action: "stale" },
      ]),
    ).toMatchObject({ ok: true, matched: 2, wrong: 0 });
    expect(scoreCascadeItem(item("related-car"), [{ number: 2, action: "unsure" }])).toMatchObject({
      ok: true,
      wrong: 0,
    });
    expect(scoreCascadeItem(item("keep-tea"), [])).toMatchObject({ ok: true, expected: 0 });
  });

  it("REVERSE: fails a missed change, a change to a memory that should stay, a wrong action and an unreadable answer", () => {
    expect(scoreCascadeItem(item("trashed-pet"), [])).toMatchObject({ ok: false, matched: 0 });
    expect(
      scoreCascadeItem(item("derived-birthday"), [
        { number: 2, action: "update", text: "主人的生日在3月中旬" },
        { number: 3, action: "update", text: "主人是双鱼座，生日3月15日" },
      ]),
    ).toMatchObject({ ok: false, matched: 1, wrong: 1 });
    expect(
      scoreCascadeItem(item("derived-allergy"), [
        { number: 2, action: "update", text: "给主人点外卖时避开含花生的菜" },
        { number: 3, action: "stale" },
      ]),
    ).toMatchObject({ ok: false, matched: 1 });
    expect(
      scoreCascadeItem(item("trashed-employer"), [{ number: 2, action: "unsure" }]),
    ).toMatchObject({ ok: false, matched: 0 });
    expect(scoreCascadeItem(item("keep-ward"), [{ action: "invalid" }])).toMatchObject({
      ok: false,
      invalid: true,
      wrong: 2,
    });
  });

  it("measures missed and wrong changes over the whole set and passes a question only when every trial passed", () => {
    const silent = dataset.items.map(({ id }) => ({ id, changes: [] }));
    const scored = scoreCascadeTrials(dataset, [silent, silent]);
    const keeps = dataset.items.filter(({ expect: want }) => want.changes.length === 0).length;
    expect(scored.passAll).toBeCloseTo(keeps / dataset.items.length);
    expect(scored.runs[0].missedRate).toBe(1);
    expect(scored.runs[0].wrongChangeRate).toBe(0);
    for (const group of ["change", "stale", "list", "keep"])
      expect(dataset.items.some((entry) => entry.group === group)).toBe(true);
  });
});
