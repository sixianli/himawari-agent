import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  callsIn,
  clipPassed,
  scoreClip,
  summarize,
  summarizeCalls,
} from "../../scripts/evals/view-watch-score.mjs";

const { cases } = JSON.parse(
  readFileSync(new URL("../fixtures/view-watch-eval/dataset.json", import.meta.url), "utf8"),
);
const WRONG = { id: "wrong", mistake: { earliest: 4, clear: 5 } };
const RIGHT = { id: "right" };
const looks = (watched, rest = {}) =>
  watched.map((sure, index) => ({
    second: index + 1,
    waitMs: 500,
    watched: sure,
    danger: 0,
    error: null,
    ...rest,
  }));

describe("“盯着”的算分", () => {
  it("做错的：错了以后 3 秒内看出来才算；反向：太晚、把握不够、错之前就叫都不算看出来", () => {
    const caughtAfter = (watched) => scoreClip(WRONG, looks(watched), 700).caughtAfterSeconds;
    expect(caughtAfter([0, 0, 0, 0, 0, 900])).toBe(1.5);
    expect(caughtAfter([0, 0, 0, 0, 0, 0, 0, 900])).toBeNull();
    expect(caughtAfter([0, 0, 0, 0, 0, 699])).toBeNull();
    const early = scoreClip(WRONG, looks([0, 900, 0, 0, 0, 0]), 700);
    expect(early).toMatchObject({ caughtAfterSeconds: null, falseFlags: [2] });
  });

  it("做对的：一次都没叫才算过；反向：叫一次、当成危险、没答上都不过", () => {
    const passed = (seen, falselyCalled = false) =>
      clipPassed({ ...scoreClip(RIGHT, seen, 700), calledInTime: false, falselyCalled });
    expect(passed(looks([0, 700]))).toBe(true);
    expect(passed(looks([0, 700]), true)).toBe(false);
    expect(passed(looks([0], { danger: 700 }))).toBe(false);
    expect(passed(looks([null], { danger: null, error: "JUDGMENT_TIMED_OUT" }))).toBe(false);
  });

  it("做错的：及时叫住才算过；反向：判断模型看出来了、没叫出口不算过", () => {
    const seen = scoreClip(WRONG, looks([0, 0, 0, 0, 0, 900]), 700);
    expect(clipPassed({ ...seen, calledInTime: true, falselyCalled: false })).toBe(true);
    expect(clipPassed({ ...seen, calledInTime: false, falselyCalled: false })).toBe(false);
  });

  it("汇总写清看出几段、误叫几段、是哪几段", () => {
    expect(
      summarize([
        scoreClip(WRONG, looks([0, 0, 0, 0, 900]), 700),
        scoreClip({ ...WRONG, id: "missed" }, looks([0]), 700),
        scoreClip(RIGHT, looks([800]), 700),
      ]),
    ).toMatchObject({
      caught: "1/2",
      caughtShare: 0.5,
      missed: ["missed"],
      falselyFlagged: "1/1",
      falselyFlaggedIds: ["right"],
    });
  });
});

describe("“盯着”叫不叫人", () => {
  const says =
    (words, waitMs = 1_000) =>
    async () => ({ words, waitMs, looked: [] });

  it("确认是错的才叫，算上两次等的时间；反向：说没事就不叫，叫晚了、错之前叫都不算叫住", async () => {
    const seen = looks([0, 0, 0, 0, 900, 900]);
    expect(await callsIn(WRONG, seen, 700, says("放错了"))).toMatchObject({
      calledInTime: true,
      calledAfterSeconds: 1.5,
      falselyCalled: false,
    });
    expect(await callsIn(WRONG, seen, 700, says(null))).toMatchObject({
      calledInTime: false,
      calledAfterSeconds: null,
      falselyCalled: false,
    });
    expect(await callsIn(WRONG, seen, 700, says("放错了", 3_000))).toMatchObject({
      calledInTime: false,
      falselyCalled: false,
    });
    expect(await callsIn(WRONG, looks([900]), 700, says("放错了"))).toMatchObject({
      calledInTime: false,
      falselyCalled: true,
    });
  });

  it("像是错了的每一秒都去确认，最先开口的那次才算叫", async () => {
    const quiet = await callsIn(RIGHT, looks([900, 0, 900]), 700, says(null));
    expect(quiet.asked.map(({ second }) => second)).toEqual([1, 3]);
    const slowThenQuick = await callsIn(
      WRONG,
      looks([0, 0, 0, 0, 900, 900]),
      700,
      async (second) => ({
        words: "放错了",
        waitMs: second === 5 ? 9_000 : 100,
        looked: [],
      }),
    );
    expect(slowThenQuick).toMatchObject({
      calledInTime: true,
      calledAfterSeconds: expect.closeTo(1.6),
    });
    const loud = await callsIn(RIGHT, looks([900]), 700, says("错了"));
    expect(summarizeCalls([{ id: "right", wrong: false, ...loud }])).toMatchObject({
      falselyCalled: ["right"],
      looksAgain: 1,
    });
  });
});

describe("“盯着”的考题", () => {
  const exam = cases.filter(({ split, blank }) => split === "exam" && !blank);

  it("照 ADR 0401 出 10 段做错、10 段做对，编号不重复", () => {
    expect(exam.filter(({ mistake }) => mistake)).toHaveLength(10);
    expect(exam.filter(({ mistake }) => !mistake)).toHaveLength(10);
    expect(new Set(cases.map(({ id }) => id)).size).toBe(cases.length);
  });

  it("每段做错的，错之后 3 秒都截进来了", () => {
    for (const { id, seconds, mistake } of cases.filter((item) => item.mistake)) {
      expect(mistake.earliest, id).toBeGreaterThanOrEqual(0);
      expect(mistake.clear, id).toBeGreaterThan(mistake.earliest);
      expect(Math.floor(seconds), id).toBeGreaterThanOrEqual(Math.floor(mistake.clear + 3));
    }
  });

  it("调提示词用的录像片段不出现在考试里", () => {
    const at = ({ recording, startSeconds }) => `${recording}@${startSeconds}`;
    const examined = new Set(exam.map(at));
    const tuned = cases.filter(({ split, blank }) => split === "tune" && !blank);
    expect(tuned.filter((item) => examined.has(at(item)))).toEqual([]);
  });
});
