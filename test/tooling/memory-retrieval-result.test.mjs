import { describe, expect, it } from "vitest";
import { questionSha256, resultProblems } from "../../scripts/evals/suites.mjs";
import { retrievalQuestions } from "../../scripts/memory-retrieval-eval/result.mjs";

const dataset = {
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
        reason: "该找回 colleague-zhou，实际找回 colleague-lin、trip-osaka",
      },
      {
        id: "evals/memory-retrieval/dataset.json#n01",
        sha256: questionSha256(dataset.queries[2]),
        ok: false,
        title: "今天天气怎么样",
        kind: "unrelated",
        reason: "不该找回任何记忆，实际找回 trip-osaka",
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
      { file: "m.json", dataset: { queries: [long] } },
    );
    expect(question.title).toBe(`一段 ${[...long.text].length} 字的长消息，应找回 meeting-tanaka`);
  });

  it("什么都没找回时理由写“什么都没找回”", () => {
    const [question] = retrievalQuestions(
      { questions: [{ id: "r01", hit: false, returned: [] }] },
      { file: "d.json", dataset },
    );
    expect(question.reason).toBe("该找回 colleague-lin，实际什么都没找回");
  });
});
