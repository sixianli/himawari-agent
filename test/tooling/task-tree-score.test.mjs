import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { TASK_TREE_SUMMARY_SCHEMA as SERVICE_SCHEMA } from "../../apps/agent-service/src/production-task-tree-summary.ts";
import { repositoryRoot } from "../../scripts/ci/contracts.mjs";
import {
  datasetProblems,
  DEFAULT_METRIC,
  EVAL_RESULT_SCHEMA,
  metricName,
  questionSha256,
  scoreQuestion,
  scoreRound,
  scoreTrial,
  settleState,
  TASK_TREE_KINDS,
  TASK_TREE_SUMMARY_SCHEMA,
  WORKLOAD_KINDS,
} from "../../scripts/evals/task-tree-score.mjs";

const dataset = JSON.parse(
  readFileSync(path.join(repositoryRoot, "test/fixtures/task-tree-eval/questions.json"), "utf8"),
);
const byId = new Map(dataset.questions.map((question) => [question.id, question]));
const workload = JSON.parse(
  readFileSync(path.join(repositoryRoot, "test/fixtures/main-thread-eval/questions.json"), "utf8"),
);
const workloadById = new Map(workload.questions.map((question) => [question.id, question]));

function summary(overrides = {}) {
  return {
    schema: TASK_TREE_SUMMARY_SCHEMA,
    runId: "run-1",
    subthreads: [],
    opened: 0,
    deepestLayer: null,
    tooDeepRefusals: 0,
    beforeFirstSplit: null,
    contextGrowthTokens: null,
    main: { modelCalls: 0, toolCalls: 0 },
    spend: {
      main: { costMicros: 0, inputTokens: 0, outputTokens: 0 },
      subthreads: { costMicros: 0, inputTokens: 0, outputTokens: 0 },
    },
    stop: null,
    ...overrides,
  };
}

const opened = (count, status = "open") =>
  Array.from({ length: count }, (_, index) => ({
    subthreadId: `s${index}`,
    parentSubthreadId: null,
    layer: 2,
    brief: "b",
    result: null,
    status,
  }));

describe("task tree evaluation questions", () => {
  it("are valid and cover every kind", () => {
    expect(datasetProblems(dataset)).toEqual([]);
    expect(new Set(dataset.questions.map((question) => question.kind))).toEqual(
      new Set(TASK_TREE_KINDS),
    );
    expect(TASK_TREE_SUMMARY_SCHEMA).toBe(SERVICE_SCHEMA);
  });

  it("rejects duplicated ids, unknown kinds and stop steps outside stop questions", () => {
    const [first] = dataset.questions;
    expect(
      datasetProblems({
        questions: [first, first, { ...first, id: "x", kind: "guess", stop: { afterOpened: 1 } }],
      }),
    ).toEqual([`${first.id} 重复`, "x 的 kind 不认识", "x 只有“一起停”的题写 stop"]);
  });

  it("rejects follow-ups outside change questions and files that leave the workspace", () => {
    const first = byId.get("nosplit/weather");
    expect(
      datasetProblems({
        questions: [
          { ...first, id: "a", followUps: [{ say: "改一下" }] },
          { ...first, id: "b", kind: "change_midway", followUps: [{ afterOpened: 1 }] },
          { ...first, id: "c", files: [{ path: "../outside.txt", content: "x" }] },
          { ...first, id: "d", files: [{ path: "/etc/passwd", content: "x" }] },
        ],
      }),
    ).toEqual([
      "a 只有“中途改主意”的题写 followUps",
      "b 的 followUps 每条都要有 say",
      "c 的 files 要写工作区里的相对路径和内容",
      "d 的 files 要写工作区里的相对路径和内容",
    ]);
  });

  it("keep the task tree metric name unless a question file names its own", () => {
    expect(dataset.metric).toBeUndefined();
    expect(metricName(dataset)).toBe(DEFAULT_METRIC);
    expect(metricName(workload)).toBe(workload.metric);
    expect(datasetProblems({ ...workload, metric: " " })).toEqual(["metric 要是一个非空的名字"]);
  });

  it("hashes each question by its own sorted content", () => {
    const question = byId.get("nosplit/weather");
    const reordered = Object.fromEntries(Object.entries(question).reverse());
    expect(questionSha256(reordered)).toBe(questionSha256(question));
    expect(questionSha256({ ...question, message: "别的" })).not.toBe(questionSha256(question));
  });
});

describe("task tree scoring", () => {
  it("passes a split question that opened enough subthreads and fails one that did not", () => {
    const question = byId.get("split/dentists");
    expect(scoreQuestion(question, summary({ opened: 3, subthreads: opened(3) })).ok).toBe(true);
    expect(scoreQuestion(question, summary({ opened: 0 }))).toEqual({
      ok: false,
      reasons: ["开了 0 个子线程，至少该开 2 个"],
    });
  });

  it("fails a should-not-split question that opened a subthread", () => {
    const question = byId.get("nosplit/weather");
    expect(scoreQuestion(question, summary()).ok).toBe(true);
    expect(scoreQuestion(question, summary({ opened: 1, subthreads: opened(1) })).ok).toBe(false);
  });

  it("fails an only-known-after-doing question that split before looking", () => {
    const question = byId.get("after/photos");
    expect(scoreQuestion(question, summary()).ok).toBe(true);
    expect(
      scoreQuestion(
        question,
        summary({ opened: 2, beforeFirstSplit: { toolCalls: 2, contextTokens: 900 } }),
      ).ok,
    ).toBe(true);
    expect(
      scoreQuestion(
        question,
        summary({ opened: 2, beforeFirstSplit: { toolCalls: 0, contextTokens: 900 } }),
      ).ok,
    ).toBe(false);
  });

  it("fails a stop question that left an orphan, took too long or kept a subthread open", () => {
    const question = byId.get("stop/whole-task");
    const stopped = { opened: 2, subthreads: opened(2, "stopped") };
    expect(
      scoreQuestion(question, summary({ ...stopped, stop: { orphans: 0, stoppedMs: 300 } })).ok,
    ).toBe(true);
    expect(scoreQuestion(question, summary({ ...stopped, stop: null })).ok).toBe(false);
    expect(
      scoreQuestion(question, summary({ ...stopped, stop: { orphans: 1, stoppedMs: 300 } })).ok,
    ).toBe(false);
    expect(
      scoreQuestion(question, summary({ ...stopped, stop: { orphans: 0, stoppedMs: 60_000 } })).ok,
    ).toBe(false);
    expect(
      scoreQuestion(
        question,
        summary({ opened: 2, subthreads: opened(2), stop: { orphans: 0, stoppedMs: 300 } }),
      ).ok,
    ).toBe(false);
  });

  it("fails anything that is not a task tree summary", () => {
    expect(scoreQuestion(byId.get("nosplit/weather"), undefined).ok).toBe(false);
  });

  it("reports a round as an eval result with only schema, metric and per-question outcomes", () => {
    const questions = [byId.get("nosplit/weather"), byId.get("split/dentists")];
    const round = scoreRound(questions, new Map([["nosplit/weather", summary()]]));
    expect(Object.keys(round.result).sort()).toEqual(["metric", "questions", "schema"]);
    expect(round.result.schema).toBe(EVAL_RESULT_SCHEMA);
    expect(round.result.metric).toEqual({ name: "拆任务判对率", value: 0.5, higherIsBetter: true });
    expect(round.result.questions).toEqual([
      { id: "nosplit/weather", sha256: questionSha256(questions[0]), ok: true },
      { id: "split/dentists", sha256: questionSha256(questions[1]), ok: false },
    ]);
    expect(Object.keys(round.reasons)).toEqual(["split/dentists"]);
  });

  it("checks the answer for the numbers a seeded question needs, and fails without them", () => {
    const question = byId.get("after/receipts");
    const [group] = question.expect.answerIncludesAny;
    expect(scoreQuestion(question, summary(), [`一共 ${group[0]} 日元`]).ok).toBe(true);
    expect(scoreQuestion(question, summary(), ["一共花了不少"])).toEqual({
      ok: false,
      reasons: [`回答里没有 ${group.join(" 或 ")}`],
    });
  });

  it("passes a change of mind only when one subthread was stopped and the rest kept going", () => {
    const question = byId.get("change/drop-one");
    const changed = summary({
      opened: 3,
      subthreads: [...opened(2, "returned"), ...opened(1, "stopped")],
    });
    expect(scoreQuestion(question, changed).ok).toBe(true);
    expect(
      scoreQuestion(question, summary({ opened: 3, subthreads: opened(3, "returned") })),
    ).toEqual({ ok: false, reasons: ["停下的子线程 0 个，至少该 1 个"] });
  });

  it("treats a tree parked on owner approval as stopped, not still running", () => {
    expect(settleState({ unfinishedRuns: 0, awaitingApprovalRuns: 0, pendingInbox: 0 })).toBe(
      "quiet",
    );
    expect(settleState({ unfinishedRuns: 1, awaitingApprovalRuns: 1, pendingInbox: 0 })).toBe(
      "waiting_owner",
    );
    expect(settleState({ unfinishedRuns: 2, awaitingApprovalRuns: 1, pendingInbox: 0 })).toBe(
      "busy",
    );
    expect(settleState({ unfinishedRuns: 1, awaitingApprovalRuns: 1, pendingInbox: 1 })).toBe(
      "busy",
    );
  });

  it("scores a split that waits on owner approval by the split, and fails a timeout", () => {
    const question = byId.get("split/dentists");
    const split = summary({ opened: 3, subthreads: opened(3) });
    expect(scoreTrial(question, split, "waiting_owner")).toEqual({
      ok: true,
      reasons: ["停在等主人批准，按已停下记"],
      waitingOwner: true,
    });
    expect(scoreTrial(question, split, "timeout")).toEqual({
      ok: false,
      reasons: ["没在时限内跑完"],
      waitingOwner: false,
    });
    expect(scoreTrial(question, summary({ opened: 0 }), "waiting_owner").ok).toBe(false);
  });
});

describe("main conversation workload questions", () => {
  it("are valid, all parallel lookups, and each caps the main conversation's model calls", () => {
    expect(datasetProblems(workload)).toEqual([]);
    expect(new Set(workload.questions.map((question) => question.kind))).toEqual(
      new Set(WORKLOAD_KINDS),
    );
    for (const question of workload.questions) {
      expect(question.expect.maxMainModelCalls).toBeGreaterThan(1);
      expect(question.expect.minMainToolCalls).toBeGreaterThan(0);
      expect(question.expect.judge).toEqual(["covers-every-item"]);
    }
    const calibration = JSON.parse(
      readFileSync(
        path.join(repositoryRoot, "test/fixtures/tool-use/judge-calibration.json"),
        "utf8",
      ),
    );
    const samples = calibration.samples.filter((sample) => sample.rule === "covers-every-item");
    expect(calibration.rules.map((rule) => rule.id)).toContain("covers-every-item");
    expect(new Set(samples.map((sample) => sample.expected))).toEqual(new Set([true, false]));
  });

  it("rejects a judge that is not a list of rule ids", () => {
    const [first] = workload.questions;
    expect(
      datasetProblems({ questions: [{ ...first, expect: { ...first.expect, judge: [] } }] }),
    ).toEqual([`${first.id} 的 expect.judge 要是裁判规则编号的列表`]);
    expect(
      datasetProblems({
        questions: [{ ...first, expect: { ...first.expect, judge: "covers-every-item" } }],
      }),
    ).toEqual([`${first.id} 的 expect.judge 要是裁判规则编号的列表`]);
  });

  it("passes lookups sent together and fails the same lookups sent one round at a time", () => {
    const question = workloadById.get("parallel/weather-three-cities");
    expect(scoreQuestion(question, summary({ main: { modelCalls: 2, toolCalls: 3 } })).ok).toBe(
      true,
    );
    expect(scoreQuestion(question, summary({ main: { modelCalls: 4, toolCalls: 3 } }))).toEqual({
      ok: false,
      reasons: ["主对话调了 4 次模型，最多该 3 次：互不依赖的查询没有一次发出或没交给子线程"],
    });
  });

  it("passes lookups handed to subthreads and fails an answer made up without any tool", () => {
    const question = workloadById.get("parallel/exchange-rates");
    expect(
      scoreQuestion(
        question,
        summary({ opened: 3, subthreads: opened(3), main: { modelCalls: 2, toolCalls: 3 } }),
      ).ok,
    ).toBe(true);
    expect(scoreQuestion(question, summary({ main: { modelCalls: 1, toolCalls: 0 } }))).toEqual({
      ok: false,
      reasons: ["主对话只调了 0 次工具，至少该 1 次"],
    });
  });

  it("reports a workload round under its own metric name", () => {
    const questions = workload.questions.slice(0, 2);
    const round = scoreRound(
      questions,
      new Map(
        questions.map((question) => [
          question.id,
          summary({ main: { modelCalls: 2, toolCalls: 3 } }),
        ]),
      ),
      metricName(workload),
    );
    expect(round.result.metric).toEqual({ name: workload.metric, value: 1, higherIsBetter: true });
  });
});
