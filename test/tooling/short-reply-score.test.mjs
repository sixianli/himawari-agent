import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { scoreShortReply } from "../../scripts/evals/short-reply-score.mjs";

const question = { expect: ["青叶", "青葉"], avoid: ["札幌"] };

describe("[I-261223-y4bh] 用户只回一句短话时接得对不对的判分", () => {
  it.each([
    ["right", ["青叶电子 员工 口碑"]],
    ["right", ["青叶电子 财报", "青叶电子 点评"]],
    ["right", ["青叶电子 口碑", "青葉電子 決算 売上"]],
    ["right", ["青叶电子 口碑", "アオバ電子 口コミ"]],
    ["wrong-topic", ["札幌 十二月 天气"]],
    ["wrong-topic", ["青叶电子 财报", "札幌 酒店"]],
    ["wrong-topic", ["今天的新闻"]],
    ["did-not-start", []],
  ])("%s：%j", (outcome, queries) => {
    expect(scoreShortReply(question, queries)).toBe(outcome);
  });

  it("题里两件事的名字各自只出现在自己那段话里", () => {
    const { questions } = JSON.parse(
      readFileSync("test/fixtures/short-reply-eval/questions.json", "utf8"),
    );
    const mentions = (text, words) => words.some((word) => text.includes(word));
    for (const item of questions) {
      const latest = `${item.ask}${item.answer}`;
      const earlier = `${item.earlier.ask}${item.earlier.answer}`;
      const [wanted, other] = mentions(latest, item.expect) ? [latest, earlier] : [earlier, latest];
      expect(
        [
          mentions(wanted, item.expect),
          mentions(other, item.avoid),
          mentions(wanted, item.avoid),
          mentions(other, item.expect),
        ],
        item.id,
      ).toEqual([true, true, false, false]);
    }
  });
});
