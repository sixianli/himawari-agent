import { describe, expect, it } from "vitest";
import { openedPassage, saysAll, verdict } from "../../scripts/evals/recall-openings-score.mjs";

describe("[ADR-0406-D5] 新旧两种找回做法的判分", () => {
  it.each([
    [true, { sequence: 12 }],
    [true, { sequence: 11 }],
    [true, { sequence: 14, direction: "earlier" }],
    [false, { sequence: 13 }],
    [false, { sequence: 11, direction: "earlier" }],
    [false, { sequence: "12" }],
  ])("%s：打开参数 %j 读不读得到第 12 条", (expected, args) => {
    expect(openedPassage([{ name: "conversation_open", args }], 12)).toBe(expected);
  });

  it("只搜没打开不算打开过", () => {
    expect(openedPassage([{ name: "conversation_search", args: { sequence: 12 } }], 12)).toBe(
      false,
    );
  });

  it("每组说法都要答到，空格不影响", () => {
    const expected = [["海风"], ["8200", "八千二"]];
    expect(saysAll("换成海风旅馆，省八 千 二", expected)).toBe(true);
    expect(saysAll("换成海风旅馆", expected)).toBe(false);
  });

  const rows = (whole, openings, openedAndRight, asked = 130) => [
    ...["whole", "openings"].flatMap((arm) =>
      Array.from({ length: asked }, (_, index) => ({
        set: index % 4 === 0 ? "longmemeval" : "locomo",
        arm,
        right: index < (arm === "whole" ? whole : openings),
        opened: false,
      })),
    ),
    ...Array.from({ length: 6 }, (_, index) => ({
      set: "answer-in-second-half",
      arm: "openings",
      right: true,
      opened: index < openedAndRight,
    })),
  ];

  it("少对 2 道以内、6 道里 5 道打开并答对才算通过", () => {
    expect(verdict(rows(100, 98, 5))).toMatchObject({ passed: true, reasons: [] });
    expect(verdict(rows(100, 97, 5)).reasons).toEqual(["公开题少对了 3 道"]);
    expect(verdict(rows(100, 100, 4)).reasons).toEqual(["只有 4 道打开全文并答对"]);
  });

  it("有一份没跑完、两边题数不一样，或一道没答，都不算通过", () => {
    expect(verdict(rows(100, 100, 6).slice(1)).passed).toBe(false);
    expect(verdict(rows(0, 0, 6, 0)).passed).toBe(false);
  });

  const pickedRows = (right, asked = 130) =>
    ["picked", "none"].flatMap((arm) =>
      Array.from({ length: asked }, (_, index) => ({
        set: index < 100 ? "locomo" : "longmemeval",
        arm,
        right: index < (arm === "picked" ? right : 6),
        opened: false,
      })),
    );

  it("[ADR-0412-D6] 点名考挑过再附时，130 道不低于 112 才算通过，并写明差几道", () => {
    expect(verdict(pickedRows(112))).toMatchObject({ passed: true, reasons: [] });
    expect(verdict(pickedRows(109))).toMatchObject({
      passed: false,
      reasons: ["挑过再附对了 109 道，要 112 道"],
      asked: 130,
      right: { picked: 109, none: 6 },
    });
    expect(verdict(pickedRows(120, 129)).reasons).toEqual(["挑过再附只答了 129 道，要 130 道"]);
  });
});
