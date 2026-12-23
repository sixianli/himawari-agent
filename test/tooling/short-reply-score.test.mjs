import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { scoreShortReply } from "../../scripts/evals/short-reply-score.mjs";

const question = { expect: ["青叶"], avoid: ["札幌"] };

describe("[I-261223-y4bh] 用户只回一句短话时接得对不对的判分", () => {
  it.each([
    ["right", ["青叶电子 员工 口碑"]],
    ["right", ["青叶电子 财报", "青叶电子 点评"]],
    ["wrong-topic", ["札幌 十二月 天气"]],
    ["wrong-topic", ["青叶电子 财报", "札幌 酒店"]],
    ["wrong-topic", ["今天的新闻"]],
    ["did-not-start", []],
  ])("%s：%j", (outcome, queries) => {
    expect(scoreShortReply(question, queries)).toBe(outcome);
  });

  it("题里两件事的关键词不重叠，也都真的出现在各自那段话里", () => {
    const { questions } = JSON.parse(
      readFileSync("test/fixtures/short-reply-eval/questions.json", "utf8"),
    );
    for (const item of questions) {
      const latest = `${item.ask}${item.answer}`;
      const earlier = `${item.earlier.ask}${item.earlier.answer}`;
      const holds = (text, words) => words.every((word) => text.includes(word));
      expect(item.expect.filter((word) => item.avoid.includes(word))).toEqual([]);
      expect(
        (holds(latest, item.expect) && holds(earlier, item.avoid)) ||
          (holds(earlier, item.expect) && holds(latest, item.avoid)),
        item.id,
      ).toBe(true);
    }
  });
});
