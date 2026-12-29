import { describe, expect, it } from "vitest";
import {
  maySayNothingToAdd,
  saysNothingToAdd,
  wordsWorthShowing,
} from "../src/services/nothing-to-add.js";

const shown = (...texts: string[]) =>
  wordsWorthShowing(texts.map((text) => ({ text }))).map(({ text }) => text);

describe("[ADR-0365-D1] 没有新内容就不出声", () => {
  it("只有整句就是“没有要补的”才算，带了别的话就照常给用户看", () => {
    expect(["没有要补的", "没有要补的。", " 没有 要补的 "].map(saysNothingToAdd)).toEqual([
      true,
      true,
      true,
    ]);
    expect(["", "没有", "没有要补的，明天下雨", "补：没有要补的"].map(saysNothingToAdd)).toEqual([
      false,
      false,
      false,
      false,
    ]);
  });

  it("还没写完时先不放出来，一写偏就放出来", () => {
    expect(["没", "没有要补", "没有要补的。"].map(maySayNothingToAdd)).toEqual([true, true, true]);
    expect(["", "没事", "没有要带的"].map(maySayNothingToAdd)).toEqual([false, false, false]);
  });

  it("和真话一起写时只去掉这句，只有这句时留着给后面判断", () => {
    expect(shown("今晚有雨。", "没有要补的。")).toEqual(["今晚有雨。"]);
    expect(shown("没有要补的。")).toEqual(["没有要补的。"]);
    expect(shown("  ", "没有要补的。")).toEqual(["  ", "没有要补的。"]);
  });
});
