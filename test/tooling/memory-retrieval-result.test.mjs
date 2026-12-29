import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  asksForMemory,
  usedAsExpected,
  useVerdict,
} from "../../scripts/evals/memory-use-score.mjs";
import { questionSha256, resultProblems } from "../../scripts/evals/suites.mjs";
import {
  questionsOverRuns,
  retrievalQuestions,
} from "../../scripts/memory-retrieval-eval/result.mjs";

const dataset = {
  memories: [
    { id: "colleague-lin", text: "主人有一个前同事叫林峰。" },
    { id: "colleague-zhou", text: "周岚是主人的前同事。" },
    { id: "trip-osaka", text: "主人下个月去大阪出差。" },
  ],
  queries: [
    { id: "r01", text: "林峰是谁？", expected: ["colleague-lin"], kind: "direct" },
    { id: "r02", text: "周岚是我什么人", expected: ["colleague-zhou"], kind: "direct" },
    { id: "n01", text: "今天天气怎么样", expected: [], kind: "unrelated" },
  ],
};

describe("记忆检索题集交出的每题结果", () => {
  it("每题带上问句当说明和它属于哪一种，没找对的写明该找哪条、实际找回了什么", () => {
    const questions = retrievalQuestions(
      {
        questions: [
          { id: "r01", hit: true, returned: [{ id: "colleague-lin", score: 0.9 }] },
          {
            id: "r02",
            hit: false,
            returned: [
              { id: "colleague-lin", score: 0.5 },
              { id: "trip-osaka", score: 0.4 },
            ],
          },
          { id: "n01", hit: null, returned: [{ id: "trip-osaka", score: 0.3 }] },
        ],
      },
      { file: "evals/memory-retrieval/dataset.json", dataset },
    );
    expect(resultProblems({ schema: "himawari-eval-result.v1", questions })).toEqual([]);
    expect(questions).toEqual([
      {
        id: "evals/memory-retrieval/dataset.json#r01",
        sha256: questionSha256(dataset.queries[0]),
        ok: true,
        title: "林峰是谁？",
        kind: "direct",
      },
      {
        id: "evals/memory-retrieval/dataset.json#r02",
        sha256: questionSha256(dataset.queries[1]),
        ok: false,
        title: "周岚是我什么人",
        kind: "direct",
        reason:
          "该想起“周岚是主人的前同事。”，结果想起的是“主人有一个前同事叫林峰。”、“主人下个月去大阪出差。”",
      },
      {
        id: "evals/memory-retrieval/dataset.json#n01",
        sha256: questionSha256(dataset.queries[2]),
        ok: false,
        title: "今天天气怎么样",
        kind: "unrelated",
        reason: "不用想起什么，却想起了“主人下个月去大阪出差。”",
      },
    ]);
  });

  it("多行或太长的问句不直接当说明，改写成一句概括", () => {
    const long = {
      id: "L01",
      text: "冬季限定\n来週水曜日の会議\n以上",
      expected: ["meeting-tanaka"],
      kind: "direct",
    };
    const [question] = retrievalQuestions(
      { questions: [{ id: "L01", hit: true, returned: [{ id: "meeting-tanaka", score: 1 }] }] },
      {
        file: "m.json",
        dataset: {
          memories: [{ id: "meeting-tanaka", text: "和田中的例会改到周三。" }],
          queries: [long],
        },
      },
    );
    expect(question.title).toBe(
      `一段 ${[...long.text].length} 字的长消息，该想起“和田中的例会改到周三。”`,
    );
  });

  it("什么都没找回时理由写“什么都没想起”", () => {
    const [question] = retrievalQuestions(
      { questions: [{ id: "r01", hit: false, returned: [] }] },
      { file: "d.json", dataset },
    );
    expect(question.reason).toBe("该想起“主人有一个前同事叫林峰。”，结果什么都没想起");
  });
});

describe("[I-261229-wbcy] 错题说明写原话，不写题库里的编号", () => {
  const files = ["dataset", "holdout", "long-mail", "conversations", "follow-ups"];

  it("真题库里每道题答错，说明和标题里都没有编号，也不超过字数", () => {
    for (const name of files) {
      const file = `evals/memory-retrieval/${name}.json`;
      const source = JSON.parse(readFileSync(file, "utf8"));
      const others = (source.turns ?? source.memories).slice(0, 4).map(({ id }) => ({ id }));
      const wrong = (returned) =>
        retrievalQuestions(
          {
            questions: source.queries
              .filter(({ expected }) => returned.length > 0 || expected.length > 0)
              .map(({ id }) => ({ id, hit: false, returned })),
          },
          { file, dataset: source },
        );
      for (const questions of [wrong(others), wrong([])]) {
        if (questions.length === 0) continue;
        expect(resultProblems({ schema: "himawari-eval-result.v1", questions })).toEqual([]);
        for (const { title, reason } of questions)
          for (const { id } of source.turns ?? source.memories)
            if (id.includes("-")) expect(`${title}${reason}`).not.toContain(id);
      }
    }
  });

  it("旧对话的题写那次说的话；题库里找不到那条就报错，不拿编号顶上", () => {
    const source = {
      file: "evals/memory-retrieval/conversations.json",
      dataset: {
        turns: [{ id: "laptop", owner: "我用的电脑是 MacBook Air。" }],
        queries: [{ id: "u1", text: "删除临时文件", expected: [], kind: "unrelated" }],
      },
    };
    const asked = (id) =>
      retrievalQuestions({ questions: [{ id: "u1", hit: null, returned: [{ id }] }] }, source);
    expect(asked("laptop")[0].reason).toBe(
      "不用翻旧对话，却翻出了那次说的“我用的电脑是 MacBook Air。”",
    );
    expect(() => asked("gone")).toThrow("EVAL_QUESTION_WORDS_MISSING gone");
  });
});

describe("[ADR-0412-D6] 一道题考几遍时怎么交成绩", () => {
  const sources = { main: { file: "evals/memory-retrieval/dataset.json", dataset } };

  it("每一遍都对才算对，写明考了几遍、对了几遍，没对的写那一遍挑了什么", () => {
    const outcome = (run, id, ok, expected, picked) => ({
      set: "main",
      run,
      id,
      ok,
      expected,
      picked,
    });
    const questions = questionsOverRuns(
      [
        outcome(1, "r01", true, ["colleague-lin"], ["colleague-lin"]),
        outcome(2, "r01", false, ["colleague-lin"], []),
        outcome(1, "n01", true, [], []),
        outcome(2, "n01", true, [], []),
      ],
      sources,
    );
    expect(resultProblems({ schema: "himawari-eval-result.v1", questions })).toEqual([]);
    expect(questions).toMatchObject([
      {
        ok: false,
        trials: 2,
        passes: 1,
        reason: "该想起“主人有一个前同事叫林峰。”，结果什么都没想起",
      },
      { ok: true, trials: 2, passes: 2 },
    ]);
  });

  it("接着上一句问的题，标题带上上一句，单看也看得懂", () => {
    const query = {
      id: "f01",
      text: "那阿周呢",
      before: [{ from: "himawari", text: "他在忙福冈的事。" }],
      expected: ["azhou"],
      kind: "direct",
    };
    const [question] = questionsOverRuns(
      [{ set: "f", run: 1, id: "f01", ok: true, expected: ["azhou"], picked: ["azhou"] }],
      {
        f: {
          file: "evals/memory-retrieval/follow-ups.json",
          dataset: { turns: [{ id: "azhou", owner: "阿周要去福冈。" }], queries: [query] },
        },
      },
    );
    expect(question.title).toBe("那阿周呢（接着：他在忙福冈的事。）");
  });

  it("只考该用上某条记忆的题；回答里用上了那条才算对，没答上来不算对", () => {
    const answered = (expected, used, error = null) =>
      usedAsExpected({ set: "main", run: 1, id: "x", expected, used, error }).ok;
    expect(dataset.queries.filter(asksForMemory).map(({ id }) => id)).toEqual(["r01", "r02"]);
    expect(answered(["wife"], { wife: 900, cat: -800 })).toBe(true);
    expect(answered(["wife"], { wife: -900, cat: 800 })).toBe(false);
    expect(answered(["wife"], {}, "EVAL_HTTP_500")).toBe(false);
  });

  it("用没用对记忆：80 道要对 60 道，最多 4 道没答上来", () => {
    const outcomes = (right, errors) =>
      Array.from({ length: 80 }, (_, index) => ({
        set: "main",
        run: 1,
        id: String(index),
        expected: ["wife"],
        used: { wife: index < right ? 900 : -900 },
        error: index >= 80 - errors ? "EVAL_HTTP_500" : null,
      }));
    expect(useVerdict(outcomes(69, 2))).toEqual({
      right: 69,
      needed: 60,
      errors: 2,
      errorsAllowed: 4,
    });
  });
});
