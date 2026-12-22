import { describe, expect, it } from "vitest";
import {
  ANSWER_TOKENS_PER_SECOND,
  e2eAnswer,
  LONG_REQUEST,
  STOP_ANSWER_LINES,
  STOP_REQUEST,
} from "../ios-e2e/answers.ts";

const STREAMED_CHARACTERS_PER_SECOND = 14;
const LONG_ANSWER_SECONDS_LIMIT = 30;
const FAUX_CHARACTERS_PER_TOKEN = 4;
const STOP_TEST_WAITS_BEFORE_TAPPING_SECONDS = 60 + 5;
const SLOW_SIMULATOR_HEADROOM_SECONDS = 55;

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

  it("等叫停的回答在最快出字速度下也比停止钮测试点下去之前的全部等待长，模拟器查询慢时不会先自己写完", () => {
    const answer = e2eAnswer(`${STOP_REQUEST} 18994E`);
    const fastestSeconds = answer.length / (ANSWER_TOKENS_PER_SECOND * FAUX_CHARACTERS_PER_TOKEN);
    expect(fastestSeconds).toBeGreaterThanOrEqual(
      STOP_TEST_WAITS_BEFORE_TAPPING_SECONDS + SLOW_SIMULATOR_HEADROOM_SECONDS,
    );
    expect(answer.split("\n").filter((line) => /^- 第 \d+ 行$/u.test(line))).toHaveLength(
      STOP_ANSWER_LINES,
    );
  });
});
