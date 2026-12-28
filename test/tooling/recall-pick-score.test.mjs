import { describe, expect, it } from "vitest";
import { verdict } from "../../scripts/evals/recall-pick-score.mjs";

const sheet = (run, set, kind, right, of) =>
  Array.from({ length: of }, (_, index) => ({
    set,
    run,
    id: `${kind}-${index}`,
    kind,
    ok: index < right,
    answered: true,
  }));
const round = (
  run,
  { direct = 106, inferential = 46, unrelated = 125, asked = 17, notAsked = 17 } = {},
) => [
  ...sheet(run, "dataset", "direct", direct, 108),
  ...sheet(run, "holdout", "inferential", inferential, 48),
  ...sheet(run, "conversations", "unrelated", unrelated, 138),
  ...sheet(run, "follow-ups", "direct", asked, 18),
  ...sheet(run, "follow-ups", "unrelated", notAsked, 18),
];
const three = (last) => [...round(1), ...round(2), ...round(3, last)];

describe("[ADR-0412-D6] 旧题和接话题挑得对不对的判分", () => {
  it("三遍都不低于方案写的那几条线才算通过", () => {
    expect(verdict(three(), 36)).toMatchObject({ passed: true, reasons: [] });
  });

  it.each([
    [{ direct: 105 }, "第 3 遍直接问的对了 105 道，要 106 道"],
    [{ inferential: 45 }, "第 3 遍要联想的对了 45 道，要 46 道"],
    [{ unrelated: 124 }, "第 3 遍不相关的对了 124 道，要 125 道"],
    [{ asked: 16 }, "第 3 遍接话题里接着问的对了 16 道，要 17 道"],
    [{ notAsked: 16 }, "第 3 遍接话题里没接着问的对了 16 道，要 17 道"],
  ])("REVERSE: 有一遍的一类低一道就不通过 %j", (last, reason) => {
    expect(verdict(three(last), 36)).toMatchObject({ passed: false, reasons: [reason] });
  });

  it("REVERSE: 只考两遍、少答一道、有一道没答上来，都不通过", () => {
    expect(verdict([...round(1), ...round(2)], 36).reasons).toEqual(["只考了 2 遍，要 3 遍"]);
    expect(verdict(three().slice(1), 36).passed).toBe(false);
    const silent = three();
    silent[0] = { ...silent[0], answered: false };
    expect(verdict(silent, 36).reasons).toEqual(["第 1 遍有 1 道没答上来"]);
  });
});
