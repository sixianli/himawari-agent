import {
  RUN_GAP_COULD_START,
  RUN_GAP_PROMISED,
  RUN_GAP_UNPROVEN,
  RUN_GAP_UNTRIED,
} from "@himawari-agent/prompt-catalog";
import { describe, expect, it } from "vitest";
import type {
  RunEndingAnswer,
  RunEndingCheckRequest,
  RunEndingChoice,
  RunEndingRecord,
  RunEndingReview,
  RunEndingWait,
  RuntimeRequest,
  RunStep,
} from "../src/index.js";
import { parseRunEndingDecision, RunEndingReviewer } from "../src/index.js";

const request = { ownerId: "owner", agentId: "agent", runId: "run" } as unknown as RuntimeRequest;

const step = (site: string, outcome: RunStep["outcome"] = "succeeded"): RunStep => ({
  toolCallId: `call-${site}-${outcome}`,
  name: "browser_open",
  arguments: { site },
  outcome,
});

const answer = (
  shares: Partial<Record<RunEndingChoice, number>>,
  untested = 0.02,
): RunEndingAnswer => ({
  ending: {
    delivered: 0,
    needs_user: 0,
    waiting: 0,
    cannot: 0,
    stopped_short: 0,
    asked_back: 0,
    promised_later: 0,
    ...shares,
  },
  proof:
    untested >= 0.5
      ? { choice: "untested", confidence: Math.round(untested * 1000) }
      : { choice: "fine", confidence: Math.round((1 - untested) * 1000) },
});

const review = (input: Partial<RunEndingReview> = {}): RunEndingReview => ({
  request,
  reply: "没查到。",
  steps: [step("news", "failed")],
  tools: ["browser_open"],
  stepsAtNote: null,
  unshownReply: null,
  ...input,
});

function reviewer(
  answers: readonly (RunEndingAnswer | Error | "never")[],
  {
    waiting = [],
    earlierSteps = [],
    reviewed = true,
  }: {
    waiting?: readonly RunEndingWait[];
    earlierSteps?: readonly RunStep[];
    reviewed?: boolean;
  } = {},
) {
  const asked: RunEndingCheckRequest[] = [];
  const records: RunEndingRecord[] = [];
  const failures: unknown[] = [];
  const service = new RunEndingReviewer({
    settings: { minConfidence: 700, timeoutMs: 20 },
    check: {
      check: async (input, signal) => {
        asked.push(input);
        const next = answers[asked.length - 1];
        if (next === undefined) throw new Error("UNEXPECTED_CHECK");
        if (next === "never")
          return new Promise((_resolve, reject) => {
            signal.addEventListener("abort", () => reject(signal.reason), { once: true });
          });
        if (next instanceof Error) throw next;
        return next;
      },
    },
    context: async () =>
      reviewed
        ? {
            before: [{ from: "user", text: "你好" }],
            ask: ["今天有什么新闻"],
            waiting,
            earlierSteps,
          }
        : undefined,
    store: { recordEnding: async (record) => void records.push(record) },
    now: () => "2026-12-23T12:00:00.000Z",
    onFailure: (error) => failures.push(error),
  });
  return { service, asked, records, failures };
}

describe("[ADR-0400] reviewing how a run ends", () => {
  it.each([
    ["stopped_short", RUN_GAP_UNTRIED.text, "untried"],
    ["asked_back", RUN_GAP_COULD_START.text, "could_start"],
    ["promised_later", RUN_GAP_PROMISED.text, "promised"],
  ] as const)("asks the model to go on after %s", async (choice, words, ending) => {
    const { service, asked, records } = reviewer([answer({ [choice]: 0.9, delivered: 0.1 })]);
    const verdict = await service.review(review());
    expect(verdict.goOn).toContain(words);
    expect(asked[0]).toEqual({
      before: [{ from: "user", text: "你好" }],
      ask: ["今天有什么新闻"],
      reply: "没查到。",
      steps: [{ tool: "browser_open", outcome: "failed" }],
      tools: ["browser_open"],
      waiting: [],
    });
    expect(records).toMatchObject([
      { ending, confidence: 900, stepsSucceeded: 0, stepsFailed: 1, waiting: 0, wentOn: true },
    ]);
  });

  it("asks the model to open what it made when it handed it over untested", async () => {
    const { service, records } = reviewer([answer({ delivered: 1 }, 0.95)]);
    const verdict = await service.review(review({ reply: "小游戏写好了，你试试看。" }));
    expect(verdict.goOn).toContain(RUN_GAP_UNPROVEN.text);
    expect(records).toMatchObject([{ ending: "unproven", confidence: 950, wentOn: true }]);
  });

  it.each([
    ["delivered", [step("news")], [], "done"],
    ["delivered", [], [], "chat"],
    ["needs_user", [step("bank")], [], "needs_owner"],
    ["cannot", [step("shop", "failed")], [], "cannot"],
    ["waiting", [step("news")], [{ kind: "command", title: "跑测试" }], "waiting"],
  ] as const)(
    "lets the run stop when it is %s with proof",
    async (choice, steps, waiting, ending) => {
      const { service, records } = reviewer([answer({ [choice]: 1 })], { waiting });
      expect(await service.review(review({ steps }))).toEqual({ goOn: null, showReply: true });
      expect(records).toMatchObject([{ ending, wentOn: false, waiting: waiting.length }]);
    },
  );

  it("takes a claim without proof for a gap: nothing is waiting, or nothing was tried", async () => {
    const waiting = reviewer([answer({ waiting: 1 })]);
    expect((await waiting.service.review(review())).goOn).toContain(RUN_GAP_PROMISED.text);
    const cannot = reviewer([answer({ cannot: 1 })]);
    expect((await cannot.service.review(review({ steps: [] }))).goOn).toContain(
      RUN_GAP_UNTRIED.text,
    );
  });

  it("counts the steps of the task being reported on, and still wants a new step of its own", async () => {
    const { service, asked } = reviewer([answer({ cannot: 1 }), answer({ stopped_short: 1 })], {
      earlierSteps: [step("shop", "failed")],
    });
    expect(await service.review(review({ steps: [] }))).toEqual({ goOn: null, showReply: true });
    expect(asked[0]?.steps).toEqual([{ tool: "browser_open", outcome: "failed" }]);
    expect(
      (await service.review(review({ steps: [step("shop", "failed")], stepsAtNote: 0 }))).goOn,
    ).not.toBeNull();
  });

  it("adds up the ways of not being done, and stops below the configured confidence", async () => {
    const together = reviewer([answer({ stopped_short: 0.45, asked_back: 0.3, delivered: 0.25 })]);
    expect((await together.service.review(review())).goOn).toContain(RUN_GAP_UNTRIED.text);
    const unsure = reviewer([answer({ stopped_short: 0.699, delivered: 0.301 })]);
    expect((await unsure.service.review(review())).goOn).toBeNull();
    expect(unsure.records).toMatchObject([{ ending: "untried", confidence: 699, wentOn: false }]);
  });

  it("goes on again while each stretch brings a new step, and stops when it does not", async () => {
    const short = answer({ stopped_short: 1 });
    const { service, asked, records } = reviewer([short, short]);
    const first = step("news", "failed");
    expect((await service.review(review({ steps: [first] }))).goOn).not.toBeNull();
    expect(
      (await service.review(review({ steps: [first, step("radio", "failed")], stepsAtNote: 1 })))
        .goOn,
    ).not.toBeNull();
    const again = { ...first, toolCallId: "again" };
    expect(
      await service.review(
        review({ steps: [first, step("radio", "failed"), again], stepsAtNote: 2 }),
      ),
    ).toEqual({ goOn: null, showReply: false });
    expect(asked).toHaveLength(2);
    expect(records.map(({ wentOn }) => wentOn)).toEqual([true, true, false]);
    expect(records.at(-1)).toMatchObject({ ending: "untried", stepsFailed: 3 });
  });

  it("counts the same step as new once it works", async () => {
    const { service, asked } = reviewer([answer({ stopped_short: 1 }), answer({ delivered: 1 })]);
    await service.review(review({ steps: [step("news", "failed")] }));
    await service.review(review({ steps: [step("news", "failed"), step("news")], stepsAtNote: 1 }));
    expect(asked).toHaveLength(2);
  });

  it.each(["没有要补的", "没有要补的。", " “没有要补的” "])(
    "keeps the way out %j to itself without asking again",
    async (words) => {
      const { service, asked, records } = reviewer([answer({ stopped_short: 1 })]);
      await service.review(review());
      expect(await service.review(review({ stepsAtNote: 1, unshownReply: words }))).toEqual({
        goOn: null,
        showReply: false,
      });
      expect(asked).toHaveLength(1);
      expect(records.at(-1)).toMatchObject({ ending: "untried", wentOn: false });
    },
  );

  it("shows words written while going on only when they clear up how it ended", async () => {
    const { service, asked, records } = reviewer([
      answer({ promised_later: 1 }),
      answer({ needs_user: 1 }),
      answer({ promised_later: 1 }),
      answer({ promised_later: 1 }),
    ]);
    const words = "我不会自己回来，要你明天再问一次。";
    await service.review(review({ reply: "恢复后告诉你。" }));
    expect(
      await service.review(
        review({ reply: "恢复后告诉你。", stepsAtNote: 1, unshownReply: words }),
      ),
    ).toEqual({ goOn: null, showReply: true });
    expect(asked[1]?.reply).toBe(`恢复后告诉你。\n\n${words}`);
    expect(records.at(-1)).toMatchObject({ ending: "needs_owner" });
    await service.review(review({ reply: "恢复后告诉你。" }));
    expect(
      await service.review(
        review({ reply: "恢复后告诉你。", stepsAtNote: 1, unshownReply: "等恢复。" }),
      ),
    ).toEqual({ goOn: null, showReply: false });
  });

  it("stops as before and writes down why when the check fails or takes too long", async () => {
    const failing = reviewer([Object.assign(new Error("RUN_ENDING_HTTP_503"))]);
    expect(await failing.service.review(review())).toEqual({ goOn: null, showReply: false });
    expect(failing.records).toMatchObject([
      { ending: "unchecked", confidence: null, uncheckedReason: "RUN_ENDING_HTTP_503" },
    ]);
    const slow = reviewer(["never"]);
    expect(await slow.service.review(review())).toEqual({ goOn: null, showReply: false });
    expect(slow.records).toMatchObject([
      { ending: "unchecked", uncheckedReason: "RUN_ENDING_TIMED_OUT" },
    ]);
  });

  it("neither asks nor writes anything for a run that is not the owner's work", async () => {
    const { service, asked, records } = reviewer([], { reviewed: false });
    expect(await service.review(review())).toEqual({ goOn: null, showReply: false });
    expect(asked).toEqual([]);
    expect(records).toEqual([]);
  });
});

const choice = (name: string, probabilities: Record<string, number>, picked: string) => ({
  type: "choice",
  name,
  choice: picked,
  confidence: probabilities[picked],
  probabilities: Object.entries(probabilities).map(([value, probability]) => ({
    value,
    probability,
  })),
});
const endings = {
  delivered: 0.1,
  needs_user: 0,
  waiting: 0,
  cannot: 0,
  stopped_short: 0.8,
  asked_back: 0.1,
  promised_later: 0,
};
const proofs = { untested: 0.25, fine: 0.75 };

describe("[ADR-0400] reading the decision model's answer about an ending", () => {
  it("reads both answers", () => {
    expect(
      parseRunEndingDecision(
        {
          model: "judge",
          answers: [choice("ending", endings, "stopped_short"), choice("proof", proofs, "fine")],
        },
        "judge",
      ),
    ).toEqual({ ending: endings, proof: { choice: "fine", confidence: 750 } });
  });

  it.each([
    ["another model", { model: "other", answers: [] }],
    ["a missing answer", { model: "judge", answers: [choice("ending", endings, "delivered")] }],
    [
      "a choice that was not offered",
      {
        model: "judge",
        answers: [
          choice("ending", { ...endings, maybe: 0 }, "stopped_short"),
          choice("proof", proofs, "fine"),
        ],
      },
    ],
    [
      "probabilities that do not add up",
      {
        model: "judge",
        answers: [
          choice("ending", { ...endings, delivered: 0.9 }, "delivered"),
          choice("proof", proofs, "fine"),
        ],
      },
    ],
  ])("refuses %s", (_name, body) => {
    expect(() => parseRunEndingDecision(body, "judge")).toThrow("RUN_ENDING_");
  });
});
