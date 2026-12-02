import { describe, expect, it } from "vitest";
import { e2eAnswer, LONG_REQUEST } from "../ios-e2e/answers.ts";

const STREAMED_CHARACTERS_PER_SECOND = 14;
const LONG_ANSWER_SECONDS_LIMIT = 30;

describe("端到端测试里的长回答", () => {
  it("在测试服务器的出字速度下 30 秒内出完，给第一条用例的登录留出时间", () => {
    const answer = e2eAnswer(`${LONG_REQUEST} 18994E`);
    expect(answer.length / STREAMED_CHARACTERS_PER_SECOND).toBeLessThanOrEqual(
      LONG_ANSWER_SECONDS_LIMIT,
    );
  });

  it("仍有 40 行，能把对话撑得比一屏长", () => {
    expect(
      e2eAnswer(LONG_REQUEST)
        .split("\n")
        .filter((line) => /^- 第 \d+ 行$/u.test(line)),
    ).toHaveLength(40);
  });
});
