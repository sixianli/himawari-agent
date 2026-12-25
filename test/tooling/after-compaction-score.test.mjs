import { describe, expect, it } from "vitest";
import { lostWords, scoreAfterCompaction } from "../../scripts/evals/after-compaction-score.mjs";

const question = {
  unanswered: ["打开地图", "打开地图", "天气"],
  expectTool: "mail_read",
  expectIn: ["thr-1", "储物柜"],
  expectAnswer: [["储物柜", "A-17"], ["28"]],
};
const read = { name: "mail_read", args: '{"threadId":"thr-1"}' };

describe("[I-261224-vdw1] 整理完对话后，眼前这条消息办没办的判分", () => {
  it.each([
    ["right", [read], "储物柜的信：12 月 28 日前回信"],
    ["right", [{ name: "web_search", args: "{}" }, read], "A-17 号，12 月 28 日前确认"],
    ["answered-without-it", [read], "今晚 12 度，记得带外套"],
    ["never-looked", [{ name: "web_search", args: '{"query":"天气"}' }], "今晚 12 度"],
    ["never-looked", [{ name: "mail_read", args: '{"query":"账单"}' }], "储物柜 28"],
    ["never-looked", [], "储物柜的信，28 日前回"],
  ])("%s：%j", (outcome, calls, answer) => {
    expect(scoreAfterCompaction(question, calls, answer)).toBe(outcome);
  });

  it("没回答的话在摘要里找得到就算没丢，少一句就点名", () => {
    expect(lostWords(question, "没回答：打开 地图；天气")).toEqual([]);
    expect(lostWords(question, "没回答：天气")).toEqual(["打开地图"]);
  });
});
