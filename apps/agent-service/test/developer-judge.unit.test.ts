import { DEVELOPER_JUDGEMENT_DEFAULTS } from "@himawari-agent/application";
import { describe, expect, it } from "vitest";
import {
  chanceOfDifference,
  changeDay,
  compareShares,
  judgeShare,
  shareRange,
} from "../src/developer-screens/judge.js";

const RULES = DEVELOPER_JUDGEMENT_DEFAULTS;

const days = (shares: readonly (readonly [number, number])[]) =>
  shares.map(([hits, total], index) => ({ key: `day-${index + 1}`, hits, total }));

describe("[ADR-0386] judging whether a number is good, bad or not yet known", () => {
  it("gives the range a share could really be in", () => {
    const range = shareRange(5, 30, RULES);
    expect(range.low).toBeCloseTo(0.0734, 3);
    expect(range.high).toBeCloseTo(0.3356, 3);
    expect(shareRange(60, 60, RULES).high).toBe(1);
  });

  it.each([
    ["the whole range is below the target", 5, 30, "bad"],
    ["the whole range is above the target", 60, 60, "good"],
    ["the range straddles the target", 18, 20, "unsure"],
    ["there are fewer rounds than needed, however bad they look", 0, 19, "unsure"],
    ["there is nothing to judge", 0, 0, "unsure"],
  ] as const)("when %s", (_, hits, total, expected) => {
    expect(judgeShare({ hits, total }, 0.9, RULES)).toBe(expected);
  });

  it("works out how likely a difference is to be chance", () => {
    expect(chanceOfDifference({ hits: 13, total: 24 }, { hits: 5, total: 30 })).toBeCloseTo(
      0.00797,
      4,
    );
    expect(chanceOfDifference({ hits: 12, total: 20 }, { hits: 11, total: 20 })).toBeCloseTo(1, 6);
  });

  it.each([
    ["clearly fewer hits", [13, 24], [5, 30], "worse"],
    ["clearly more hits", [5, 30], [13, 24], "better"],
    ["a difference chance explains", [12, 20], [11, 20], "same"],
    ["too few rounds on one side", [19, 19], [0, 30], "unsure"],
  ] as const)("compares two stretches with %s", (_, before, after, expected) => {
    expect(
      compareShares(
        { hits: before[0], total: before[1] },
        { hits: after[0], total: after[1] },
        RULES,
      ),
    ).toBe(expected);
  });

  it("names the day a share dropped and what it was on each side", () => {
    expect(
      changeDay(
        days([
          [9, 10],
          [9, 10],
          [10, 10],
          [1, 10],
          [2, 10],
          [1, 10],
        ]),
        RULES,
      ),
    ).toEqual({
      key: "day-4",
      direction: "worse",
      before: { hits: 28, total: 30 },
      after: { hits: 4, total: 30 },
    });
  });

  it("asks more of a day the more days it tried, so the same drop spread over many days is not named", () => {
    const drop = [
      [13, 24],
      [5, 30],
    ] as const;
    expect(changeDay(days(drop), RULES)?.key).toBe("day-2");
    const spread = Array.from(
      { length: 6 },
      (_, index) =>
        [
          [2, 4],
          [3, 4],
          [2, 4],
          [2, 4],
          [2, 4],
          [2, 4],
        ][index],
    ) as [number, number][];
    expect(
      changeDay(days([...spread, [1, 5], [1, 5], [1, 5], [1, 5], [1, 5], [0, 5]]), RULES),
    ).toBeNull();
  });

  it("names no day when nothing changed or a side has too few rounds", () => {
    expect(
      changeDay(
        days([
          [8, 10],
          [9, 10],
          [8, 10],
          [9, 10],
        ]),
        RULES,
      ),
    ).toBeNull();
    expect(
      changeDay(
        days([
          [10, 10],
          [0, 19],
        ]),
        RULES,
      ),
    ).toBeNull();
    expect(changeDay([], RULES)).toBeNull();
  });
});
