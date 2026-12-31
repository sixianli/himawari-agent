import { expect, it } from "vitest";
import { UsualFirstReaction } from "../src/usual-first-reaction.js";

const LIMITS = { otherRouteAfterMs: 2_500, noAnswerAfterMs: 8_000 };

const having = (...reactions: number[]) => {
  const usual = new UsualFirstReaction();
  for (const reaction of reactions) usual.heard("normal", reaction);
  return usual.askAgainAfterMs("normal", LIMITS);
};

it("[ADR-0428-D11] 平时就要三秒多，等到比平时慢了才再问一次", () => {
  expect(having(2_900, 3_000, 3_100, 3_200, 3_300, 3_400, 3_500, 3_600, 3_700, 3_800)).toBe(3_800);
});

it("[ADR-0428-D11] 反向：平时很快，仍照 2.5 秒；没量过几次也照 2.5 秒", () => {
  expect(having(700, 800, 900, 1_000, 1_100)).toBe(2_500);
  expect(having(3_500, 3_600)).toBe(2_500);
});

it("[ADR-0428-D11] 再问的那次要赶得上时限", () => {
  expect(having(3_000, 3_000, 3_000, 3_000, 7_800)).toBe(5_000);
});

it("[ADR-0428-D11] 只看最近的，慢过一阵、后来快了就跟着变快", () => {
  expect(having(...Array(20).fill(4_000), ...Array(20).fill(1_000))).toBe(2_500);
});

it("[ADR-0428-D11] 别的模型慢，不拖累这个模型", () => {
  const usual = new UsualFirstReaction();
  for (let count = 0; count < 5; count += 1) usual.heard("slow", 5_000);
  expect(usual.askAgainAfterMs("normal", LIMITS)).toBe(2_500);
});
