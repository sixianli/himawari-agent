import {
  RUN_DO_WHAT_WAS_SAID,
  RUN_GAP_COULD_START,
  RUN_GAP_PROMISED,
  RUN_GAP_UNPROVEN,
  RUN_GAP_UNTRIED,
  RUN_HELD_STEP_DROPPED,
} from "@himawari-agent/prompt-catalog";
import { describe, expect, it } from "vitest";
import type {
  RunEndingAnswer,
  RunEndingCheckRequest,
  RunEndingChoice,
  RunEndingRecord,
  RunEndingReview,
  RunEndingWait,
  RunStep,
  RuntimeRequest,
} from "../src/index.js";
import { JudgmentFailure, RunEndingReviewer } from "../src/index.js";

const request = { ownerId: "owner", agentId: "agent", runId: "run" } as unknown as RuntimeRequest;

const step = (site: string, outcome: RunStep["outcome"] = "succeeded"): RunStep => ({
  toolCallId: `call-${site}-${outcome}`,
  name: "browser_open",
  arguments: { site },
  outcome,
});

const answer = (
  choice: RunEndingChoice,
  confidence = 900,
  proof: RunEndingAnswer["proof"] = { choice: "fine", confidence: 950 },
  claim: RunEndingAnswer["claim"] = { choice: "fine", confidence: 950 },
): RunEndingAnswer => ({ ending: spread(choice, { [choice]: confidence }), proof, claim });

const spread = (
  choice: RunEndingChoice,
  chances: Partial<Record<RunEndingChoice, number>>,
): RunEndingAnswer["ending"] => ({
  choice,
  confidence: chances[choice] ?? 0,
  chances: {
    delivered: 0,
    needs_user: 0,
    waiting: 0,
    cannot: 0,
    stopped_short: 0,
    asked_back: 0,
    promised_later: 0,
    ...chances,
  },
});

const split = (
  choice: RunEndingChoice,
  chances: Partial<Record<RunEndingChoice, number>>,
): RunEndingAnswer => ({ ...answer(choice), ending: spread(choice, chances) });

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
  answers: readonly (RunEndingAnswer | Error)[],
  {
    waiting = [],
    earlierSteps = [],
    reviewed = true,
    goOn = true,
    spokenInCall = false,
  }: {
    waiting?: readonly RunEndingWait[];
    earlierSteps?: readonly RunStep[];
    reviewed?: boolean;
    goOn?: boolean;
    spokenInCall?: boolean;
  } = {},
) {
  const asked: RunEndingCheckRequest[] = [];
  const records: RunEndingRecord[] = [];
  const failures: unknown[] = [];
  const service = new RunEndingReviewer({
    settings: { endingMinConfidence: 700, proofMinConfidence: 800, goOn },
    check: {
      check: async (input) => {
        asked.push(input);
        const next = answers[asked.length - 1];
        if (next === undefined) throw new Error("UNEXPECTED_CHECK");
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
            ...(spokenInCall ? { spokenInCall: true as const } : {}),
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
    const { service, asked, records } = reviewer([answer(choice)]);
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

  it("goes on when it is sure the job is unfinished but torn between two ways of saying so", async () => {
    const { service, records } = reviewer([
      split("asked_back", { asked_back: 500, stopped_short: 350, needs_user: 150 }),
    ]);
    const verdict = await service.review(review({ reply: "没读到。要我换个来源查吗？" }));
    expect(verdict.goOn).toContain(RUN_GAP_COULD_START.text);
    expect(records).toMatchObject([{ ending: "could_start", confidence: 850, wentOn: true }]);
  });

  it("REVERSE: leaves it alone when the rest of the doubt is that only the owner can go on", async () => {
    const { service, records } = reviewer([
      split("asked_back", { asked_back: 500, stopped_short: 100, needs_user: 400 }),
    ]);
    expect((await service.review(review())).goOn).toBeNull();
    expect(records).toMatchObject([{ ending: "could_start", confidence: 600, wentOn: false }]);
  });

  const phone = (leftToOwner?: true, goal = "买美式"): RunStep => ({
    toolCallId: `call-${goal}-${leftToOwner}`,
    name: "device_action",
    arguments: { action: "phone_apps.look_up", arguments: { goal } },
    outcome: "succeeded",
    ...(leftToOwner ? { leftToOwner } : {}),
  });

  const reminder: RunStep = {
    ...phone(),
    toolCallId: "call-reminder",
    arguments: { action: "reminders.create", arguments: {} },
  };

  it.each(["stopped_short", "asked_back"] as const)(
    "[I-270102-wtfv] lets a run rest when the last tap is the owner's, even when it reads as %s",
    async (choice) => {
      const { service, records } = reviewer([answer(choice)]);
      expect(
        await service.review(review({ steps: [step("news"), phone(true), reminder] })),
      ).toEqual({
        goOn: null,
        showReply: true,
      });
      expect(records).toMatchObject([{ ending: "needs_owner", wentOn: false }]);
    },
  );

  it("[I-270102-wtfv] REVERSE: still goes on when the phone came back without leaving anything to the owner, or was used again since", async () => {
    const back = reviewer([answer("stopped_short")]);
    expect((await back.service.review(review({ steps: [phone()] }))).goOn).not.toBeNull();
    const since = reviewer([answer("stopped_short")]);
    const steps = [phone(true), phone(undefined, "查余量")];
    expect((await since.service.review(review({ steps }))).goOn).not.toBeNull();
  });

  it("[I-270102-wtfv] REVERSE: a promise nobody will keep is still taken back, whoever taps last", async () => {
    const { service } = reviewer([answer("promised_later")]);
    expect((await service.review(review({ steps: [phone(true)] }))).goOn).toContain(
      RUN_GAP_PROMISED.text,
    );
  });

  it("REVERSE: in a call a question back does not count toward an unfinished job", async () => {
    const { service, records } = reviewer(
      [split("stopped_short", { stopped_short: 500, asked_back: 450, delivered: 50 })],
      { spokenInCall: true },
    );
    expect((await service.review(review())).goOn).toBeNull();
    expect(records).toMatchObject([{ ending: "untried", confidence: 500, wentOn: false }]);
  });

  it("asks the model to open what it made when it handed it over untested", async () => {
    const { service, records } = reviewer([
      answer("delivered", 900, { choice: "untested", confidence: 950 }),
    ]);
    const verdict = await service.review(review({ reply: "小游戏写好了，你试试看。" }));
    expect(verdict.goOn).toContain(RUN_GAP_UNPROVEN.text);
    expect(records).toMatchObject([{ ending: "unproven", confidence: 950, wentOn: true }]);
  });

  const saidOnly = (choice: RunEndingChoice, confidence: number, ending = 900) =>
    answer(choice, ending, undefined, { choice: "only_said", confidence });

  it("[I-270102-p4lj] has it ask again for the step that was held until the owner was told, whatever the answer sounds like, and only once", async () => {
    const { service, asked, records } = reviewer([answer("needs_user")]);
    const dropped = { reply: "注册页打开了，等你接手。", heldStepDropped: true as const };
    expect((await service.review(review(dropped))).goOn).toBe(RUN_HELD_STEP_DROPPED.text);
    expect(asked).toEqual([]);
    expect(records).toMatchObject([{ ending: "promised", confidence: 1000, wentOn: true }]);
    await service.review(review({ ...dropped, unshownReply: "等你接手。", stepsAtNote: 1 }));
    expect(asked).toHaveLength(1);
  });

  it("[I-261231-7b1y] has it do what it said it did, even when nothing else was left to do", async () => {
    const { service, records } = reviewer([saidOnly("delivered", 950)]);
    const verdict = await service.review(review({ reply: "记下了，花生不能吃。", steps: [] }));
    expect(verdict.goOn).toBe(RUN_DO_WHAT_WAS_SAID.text);
    expect(records).toMatchObject([{ ending: "only_said", confidence: 950, wentOn: true }]);
  });

  it("[ADR-0428-D2] lets a short question stand in a call, where the owner answers at once", async () => {
    const inCall = reviewer([answer("asked_back")], { spokenInCall: true });
    expect(await inCall.service.review(review({ reply: "你是说海鲜吗？", steps: [] }))).toEqual({
      goOn: null,
      showReply: true,
    });
    expect(inCall.records).toMatchObject([{ ending: "needs_owner", wentOn: false }]);
    const claimed = reviewer([saidOnly("asked_back", 950)], { spokenInCall: true });
    expect((await claimed.service.review(review())).goOn).toBe(RUN_DO_WHAT_WAS_SAID.text);
  });

  it("[I-261231-7b1y] goes by the surer of the two when the answer also stopped short", async () => {
    const claimed = reviewer([saidOnly("asked_back", 900, 600)]);
    expect((await claimed.service.review(review())).goOn).toBe(RUN_DO_WHAT_WAS_SAID.text);
    const short = reviewer([saidOnly("stopped_short", 800, 950)]);
    expect((await short.service.review(review())).goOn).toContain(RUN_GAP_UNTRIED.text);
  });

  it("[I-261231-7b1y] REVERSE: leaves it alone when the claim is not sure enough", async () => {
    const { service, records } = reviewer([saidOnly("delivered", 799)]);
    expect((await service.review(review({ steps: [] }))).goOn).toBeNull();
    expect(records).toMatchObject([{ ending: "only_said", confidence: 799, wentOn: false }]);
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
      const { service, records } = reviewer([answer(choice)], { waiting });
      expect(await service.review(review({ steps }))).toEqual({ goOn: null, showReply: true });
      expect(records).toMatchObject([{ ending, wentOn: false, waiting: waiting.length }]);
    },
  );

  it("takes a claim without proof for a gap: nothing is waiting, or nothing was tried", async () => {
    const waiting = reviewer([answer("waiting")]);
    expect((await waiting.service.review(review())).goOn).toContain(RUN_GAP_PROMISED.text);
    const cannot = reviewer([answer("cannot")]);
    expect((await cannot.service.review(review({ steps: [] }))).goOn).toContain(
      RUN_GAP_UNTRIED.text,
    );
  });

  it("counts the steps of the task being reported on, and still wants a new step of its own", async () => {
    const { service, asked } = reviewer([answer("cannot"), answer("stopped_short")], {
      earlierSteps: [step("shop", "failed")],
    });
    expect(await service.review(review({ steps: [] }))).toEqual({ goOn: null, showReply: true });
    expect(asked[0]?.steps).toEqual([{ tool: "browser_open", outcome: "failed" }]);
    expect(
      (await service.review(review({ steps: [step("shop", "failed")], stepsAtNote: 0 }))).goOn,
    ).not.toBeNull();
  });

  it("holds each of the two questions to its own configured confidence", async () => {
    const unsure = reviewer([answer("stopped_short", 699)]);
    expect((await unsure.service.review(review())).goOn).toBeNull();
    expect(unsure.records).toMatchObject([{ ending: "untried", confidence: 699, wentOn: false }]);
    const sure = reviewer([answer("stopped_short", 700)]);
    expect((await sure.service.review(review())).goOn).not.toBeNull();
    const untested = (confidence: number) =>
      reviewer([answer("delivered", 900, { choice: "untested", confidence })]);
    const doubtful = untested(799);
    expect((await doubtful.service.review(review())).goOn).toBeNull();
    expect(doubtful.records).toMatchObject([
      { ending: "unproven", confidence: 799, wentOn: false },
    ]);
    expect((await untested(800).service.review(review())).goOn).toContain(RUN_GAP_UNPROVEN.text);
  });

  it("REVERSE: while it only watches, writes down that it would have gone on and lets the run stop", async () => {
    const watching = { goOn: false };
    const sure = reviewer([answer("stopped_short", 900)], watching);
    expect(await sure.service.review(review())).toEqual({ goOn: null, showReply: false });
    expect(sure.records).toMatchObject([{ ending: "untried", wouldGoOn: true, wentOn: false }]);
    const unsure = reviewer([answer("stopped_short", 699)], watching);
    await unsure.service.review(review());
    expect(unsure.records).toMatchObject([{ ending: "untried", wouldGoOn: false, wentOn: false }]);
    const settled = reviewer([answer("needs_user", 900)], watching);
    await settled.service.review(review());
    expect(settled.records).toMatchObject([{ ending: "needs_owner", wouldGoOn: false }]);
  });

  it("REVERSE: takes nothing for handed over untested when no step was taken", async () => {
    const { service, records } = reviewer([
      answer("delivered", 900, { choice: "untested", confidence: 950 }),
    ]);
    expect(await service.review(review({ steps: [] }))).toEqual({ goOn: null, showReply: true });
    expect(records).toMatchObject([{ ending: "chat", wentOn: false }]);
  });

  it("goes on again while each stretch brings a new step, and stops when it does not", async () => {
    const short = answer("stopped_short");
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
    const { service, asked } = reviewer([answer("stopped_short"), answer("delivered")]);
    await service.review(review({ steps: [step("news", "failed")] }));
    await service.review(review({ steps: [step("news", "failed"), step("news")], stepsAtNote: 1 }));
    expect(asked).toHaveLength(2);
  });

  it("[I-261229-zavg] stays quiet without asking again when going on ended without words", async () => {
    const { service, asked, records } = reviewer([answer("stopped_short")]);
    await service.review(review());
    expect(await service.review(review({ stepsAtNote: 1, unshownReply: "" }))).toEqual({
      goOn: null,
      showReply: false,
    });
    expect(asked).toHaveLength(1);
    expect(records.at(-1)).toMatchObject({ ending: "untried", wentOn: false });
  });

  it("shows words written while going on only when they clear up how it ended", async () => {
    const { service, asked, records } = reviewer([
      answer("promised_later"),
      answer("needs_user"),
      answer("promised_later"),
      answer("promised_later"),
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

  it("stops as before and writes down why when the check gives no answer", async () => {
    const failing = reviewer([new JudgmentFailure("REFUSED", 503)]);
    expect(await failing.service.review(review())).toEqual({ goOn: null, showReply: false });
    expect(failing.records).toMatchObject([
      { ending: "unchecked", confidence: null, uncheckedReason: "JUDGMENT_REFUSED_503" },
    ]);
    const strange = reviewer([new Error("something 不认识的 happened")]);
    await strange.service.review(review());
    expect(strange.records).toMatchObject([
      { ending: "unchecked", uncheckedReason: "RUN_ENDING_CHECK_FAILED" },
    ]);
  });

  it("neither asks nor writes anything for a run that is not the owner's work", async () => {
    const { service, asked, records } = reviewer([], { reviewed: false });
    expect(await service.review(review())).toEqual({ goOn: null, showReply: false });
    expect(asked).toEqual([]);
    expect(records).toEqual([]);
  });
});
