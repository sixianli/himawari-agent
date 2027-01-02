import {
  CALL_PROOF_PREFIX,
  fixedTimeZone,
  type RunClaimChoice,
  type RunEndingCheckRequest,
  type RunEndingChoice,
  RunEndingJudgment,
  type RunProofChoice,
} from "@himawari-agent/application";
import { REPLY_SKIP_TOOL_NAME } from "@himawari-agent/application/runtime-port";
import { openQualifiedDatabase } from "@himawari-agent/persistence-sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { replySkipDescriptor } from "../../apps/agent-service/src/production-context-recall.ts";
import { missedRecordDescriptor } from "../../apps/agent-service/src/production-missed-records.ts";
import { ProductionOwed } from "../../apps/agent-service/src/production-owed.ts";
import { reviewEndings } from "../../apps/agent-service/src/production-review-ending.ts";
import {
  ProductionReviews,
  REVIEW_CAPABILITY_REF,
  reviewScheduleDescriptor,
} from "../../apps/agent-service/src/production-reviews.ts";
import { productionRunEndings } from "../../apps/agent-service/src/production-run-ending.ts";
import { skillWriteDescriptor } from "../../apps/agent-service/src/production-skill-writer.ts";
import { tellOwnerDescriptor } from "../../apps/agent-service/src/production-tell-owner.ts";
import { startJudgmentService } from "../fixtures/judgment-service.ts";
import { runProductionTurn } from "../fixtures/production-run-harness.ts";
import { endingsReview } from "../fixtures/run-endings.ts";

const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

type Verdict = RunEndingChoice | "unreachable";

const asksForProof = (system: string) => system.includes("选 untested");
const asksForClaim = (system: string) => system.includes("选 only_said");

async function judging(
  verdicts: readonly Verdict[],
  proofs: readonly RunProofChoice[] = [],
  claims: readonly RunClaimChoice[] = [],
) {
  let endings = 0;
  let tried = 0;
  let claimed = 0;
  const service = await startJudgmentService({
    kinds: ["runEnding", "runProof"],
    answer: ({ system }) => {
      if (asksForProof(system)) {
        tried += 1;
        return { choice: proofs[tried - 1] ?? "fine", confidence: 95 };
      }
      if (asksForClaim(system)) {
        claimed += 1;
        return { choice: claims[claimed - 1] ?? "fine", confidence: 95 };
      }
      const verdict = verdicts[endings];
      endings += 1;
      return verdict === undefined || verdict === "unreachable"
        ? null
        : { choice: verdict, confidence: 95 };
    },
  });
  cleanups.push(service.close);
  return {
    judge: service.judge,
    askedEndings: () =>
      service.asked
        .filter(({ system }) => !asksForProof(system) && !asksForClaim(system))
        .map(({ data }) => data),
    askedProofs: () =>
      service.asked.filter(({ system }) => asksForProof(system)).map(({ data }) => data),
    askedWords: () => service.asked.map(({ system }) => system).sort(),
  };
}

const look = (id: string, city: string) => ({
  name: "weather",
  id,
  arguments: { city },
});

async function turn(
  replies: NonNullable<Parameters<typeof runProductionTurn>[0]["replies"]>,
  verdicts: readonly Verdict[],
  proofs?: readonly RunProofChoice[],
  goOn = true,
  claims?: readonly RunClaimChoice[],
  saidThrough?: string,
) {
  const { judge, askedEndings } = await judging(verdicts, proofs, claims);
  const failures: unknown[] = [];
  const ran = await runProductionTurn(
    {
      prompt: "帮我查一下东京的天气。",
      answer: "",
      toolBatches: [],
      replies,
      ...(saidThrough ? { saidThrough } : {}),
      tools: [replySkipDescriptor()],
      execute: (invocation) =>
        (invocation.arguments as { city?: string }).city === "Tokyo"
          ? {
              outcome: "failed" as const,
              resultRef: null,
              errorCode: "WEB_FETCH_UNREACHABLE" as const,
              externalActionId: null,
              modelContent: "没查到",
            }
          : {
              outcome: "succeeded" as const,
              resultRef: null,
              errorCode: null,
              externalActionId: null,
              modelContent: "晴",
            },
      observe: true,
      endings: (given) =>
        endingsReview({
          ...given,
          judge,
          goOn,
          onFailure: (error) => failures.push(error),
        }),
    },
    cleanups,
  );
  const { ownerId, agentId, threadId, repository, protector } = ran;
  const messages = await repository
    .threadRepository()
    .listMessages(ownerId, agentId, threadId, 0, 20);
  const answers: string[] = [];
  for (const message of messages.filter(({ role }) => role === "agent")) {
    const payload = await repository.payloadStore(ownerId, agentId).get(message.contentRef);
    if (payload)
      answers.push(
        new TextDecoder().decode(await protector.unprotect({ ownerId, agentId, payload })),
      );
  }
  const read = openQualifiedDatabase(ran.databasePath);
  try {
    return {
      ...ran,
      asked: askedEndings(),
      failures,
      answers,
      endings: read
        .prepare(
          `SELECT ending, went_on AS wentOn, would_go_on AS wouldGoOn, first_gap AS firstGap, steps_succeeded AS succeeded,
                  steps_failed AS failed, unchecked_reason AS reason
           FROM run_ending_observations`,
        )
        .all(),
    };
  } finally {
    read.close();
  }
}

describe("[ADR-0400] a run does not stop while there is another way to try", () => {
  it("tries another way in the same answer, and records that it stopped short first and then got it done", async () => {
    const ran = await turn(
      [
        { tools: [look("call-tokyo", "Tokyo")] },
        { text: "没查到，你自己去天气网站看看吧。" },
        { text: "我换新宿的观测站查。", tools: [look("call-shinjuku", "Shinjuku")] },
        { text: "东京今天晴。" },
      ],
      ["stopped_short", "delivered"],
    );
    expect(ran.failure).not.toHaveBeenCalled();
    expect(ran.failures).toEqual([]);
    expect(ran.status).toBe("completed");
    expect(ran.answers).toEqual([
      "没查到，你自己去天气网站看看吧。\n\n我换新宿的观测站查。\n\n东京今天晴。",
    ]);
    expect(ran.asked).toMatchObject([
      {
        ask: ["帮我查一下东京的天气。"],
        reply: "没查到，你自己去天气网站看看吧。",
        steps: [{ tool: "weather", outcome: "failed" }],
      },
      {
        steps: [
          { tool: "weather", outcome: "failed" },
          { tool: "weather", outcome: "succeeded" },
        ],
      },
    ]);
    expect(ran.endings).toEqual([
      {
        ending: "done",
        wentOn: 1,
        wouldGoOn: 0,
        firstGap: "untried",
        succeeded: 1,
        failed: 1,
        reason: null,
      },
    ]);
  });

  it("[I-261231-7b1y] really does what it only said it had done, without another word", async () => {
    const ran = await turn(
      [
        { text: "记下了，花生不能吃。" },
        { tools: [look("call-remember", "Shinjuku")] },
        { tools: [{ name: REPLY_SKIP_TOOL_NAME, id: "call-quiet", arguments: {} }] },
      ],
      ["delivered"],
      [],
      true,
      ["only_said"],
    );
    expect(ran.failure).not.toHaveBeenCalled();
    expect(ran.status).toBe("completed");
    expect(ran.answers).toEqual(["记下了，花生不能吃。"]);
    expect(JSON.stringify(ran.modelRequests[1])).toContain("现在就调工具把它真的做成");
    expect(ran.endings).toMatchObject([{ wentOn: 1, firstGap: "only_said", succeeded: 1 }]);
  });

  it.each([
    [
      "in a call, lets a short question stand",
      `${CALL_PROOF_PREFIX}call-1`,
      ["你是说海鲜吗？"],
      "needs_owner",
    ],
    [
      "REVERSE: typed, does first what it could have done without asking",
      undefined,
      ["你是说海鲜吗？\n\n东京今天晴。"],
      "done",
    ],
  ] as const)("[ADR-0428-D2] %s", async (_name, saidThrough, answers, ending) => {
    const ran = await turn(
      [
        { text: "你是说海鲜吗？" },
        { tools: [look("call-look", "Shinjuku")] },
        { text: "东京今天晴。" },
      ],
      ["asked_back", "delivered"],
      [],
      true,
      [],
      saidThrough,
    );
    expect(ran.answers).toEqual(answers);
    expect(ran.endings).toMatchObject([{ ending }]);
  });

  it("REVERSE: a chat stops after one model request, with nothing added", async () => {
    const ran = await turn([{ text: "不客气。" }], ["delivered"]);
    expect(ran.answers).toEqual(["不客气。"]);
    expect(ran.modelRequests).toHaveLength(1);
    expect(ran.endings).toMatchObject([{ ending: "chat", wentOn: 0, firstGap: null }]);
  });

  it("REVERSE: when nothing new comes of it, the owner sees only the first answer", async () => {
    const ran = await turn(
      [
        { tools: [look("call-tokyo", "Tokyo")] },
        { text: "没查到。" },
        { text: "真的没有别的路了。" },
      ],
      ["stopped_short", "stopped_short"],
    );
    expect(ran.status).toBe("completed");
    expect(ran.answers).toEqual(["没查到。"]);
    expect(ran.endings).toMatchObject([{ ending: "untried", wentOn: 1 }]);
    const { messages } = ran.modelRequests.at(-1) as { messages: unknown[] };
    const goOnNote = JSON.stringify(messages.at(-1));
    expect(goOnNote).toContain(REPLY_SKIP_TOOL_NAME);
    expect(goOnNote).not.toContain("没有要补的");
  });

  it("REVERSE: while it only watches, the run stops as before and the row says it would have gone on", async () => {
    const ran = await turn([{ text: "没查到，你自己去看吧。" }], ["stopped_short"], [], false);
    expect(ran.answers).toEqual(["没查到，你自己去看吧。"]);
    expect(ran.modelRequests).toHaveLength(1);
    expect(ran.endings).toMatchObject([
      { ending: "untried", wouldGoOn: 1, wentOn: 0, firstGap: null },
    ]);
  });

  it("REVERSE: when the judge cannot be reached the run stops as before and is not counted as done", async () => {
    const ran = await turn([{ text: "没查到。" }], ["unreachable"]);
    expect(ran.status).toBe("completed");
    expect(ran.answers).toEqual(["没查到。"]);
    expect(ran.endings).toMatchObject([
      { ending: "unchecked", wentOn: 0, reason: "JUDGMENT_REFUSED_402" },
    ]);
  });

  it("opens what it made in the same answer when it handed it over untested", async () => {
    const ran = await turn(
      [
        { tools: [look("call-shinjuku", "Shinjuku")] },
        { text: "写好了，你试试看。" },
        { text: "我自己打开试一遍。", tools: [look("call-ueno", "Ueno")] },
        { text: "试过了，能用。" },
      ],
      ["delivered", "delivered"],
      ["untested", "fine"],
    );
    expect(ran.answers).toEqual(["写好了，你试试看。\n\n我自己打开试一遍。\n\n试过了，能用。"]);
    expect(ran.endings).toMatchObject([{ wentOn: 1, firstGap: "unproven" }]);
  });
});

describe("[I-261225-k1df] a look back over what was left owed is done only once it is handed in", () => {
  async function lookBack(
    replies: NonNullable<Parameters<typeof runProductionTurn>[0]["replies"]>,
    sourceKind = "review",
  ) {
    let owed: ProductionOwed | undefined;
    const settled: Promise<unknown>[] = [];
    const ran = await runProductionTurn(
      {
        prompt: "你给自己定的回顾到了",
        answer: "",
        toolBatches: [],
        replies,
        execute: (invocation) => {
          if (owed && (invocation.arguments as { city?: string }).city === "handed in")
            settled.push(
              owed.run({
                ...invocation,
                capabilityRef: "owner.owed.review-done",
                arguments: { recorded: [], already: [], kept: [], note: "用三种说法查过" },
              }),
            );
          return {
            outcome: "succeeded" as const,
            resultRef: null,
            errorCode: null,
            externalActionId: null,
            modelContent: "好了",
          };
        },
        observe: true,
        endings: ({ ownerId, agentId, repository, protector, now }) => {
          owed = new ProductionOwed({
            ownerId,
            agentId,
            store: repository.owed(),
            abilities: { present: async () => [] },
            payloads: repository.payloadStore(ownerId, agentId),
            protector,
            clock: { now },
            timeZone: fixedTimeZone("Asia/Tokyo"),
            mainThread: { read: async () => undefined },
            runs: {
              get: (runId) => ({
                runId,
                threadId: "thread:main",
                events: [
                  {
                    entryId: "inbox:review",
                    sourceKind,
                    sourceRef: "review:first",
                    sourceVersion: "1",
                    createdAt: "2026-12-25T01:00:05.762Z",
                  },
                ],
              }),
            },
          });
          return owed.endings(undefined);
        },
      },
      cleanups,
    );
    await Promise.all(settled);
    return { ...ran, requests: ran.modelRequests.map((asked) => JSON.stringify(asked)) };
  }

  it("goes on in the same run when it only wrote that it had written things down, and tells it what really happened", async () => {
    const ran = await lookBack([
      { tools: [look("call-search", "past conversations")] },
      { text: "我还补记了 5 条欠着的事，也已经提醒用户了。" },
      { tools: [look("call-hand-in", "handed in")] },
      { text: "刚才没有真的记，现在交代完了。" },
    ]);
    expect(ran.failure).not.toHaveBeenCalled();
    expect(ran.status).toBe("completed");
    expect(ran.requests).toHaveLength(4);
    expect(ran.requests[1]).not.toContain("这一轮还不能结束");
    expect(ran.requests[2]).toContain("这一轮真正做成的步骤只有：weather 1 次");
  });

  it("REVERSE: a review that was handed in ends as it did before", async () => {
    const ran = await lookBack([
      { tools: [look("call-hand-in", "handed in")] },
      { text: "看过了，没有漏的。" },
    ]);
    expect(ran.status).toBe("completed");
    expect(ran.requests).toHaveLength(2);
  });

  it("REVERSE: asks only once, and leaves runs that were not asked to look back alone", async () => {
    const ignored = await lookBack([{ text: "补好了。" }, { text: "真的补好了。" }]);
    expect(ignored.status).toBe("completed");
    expect(ignored.requests).toHaveLength(2);
    expect(ignored.requests[1]).toContain("这一轮真正做成的步骤只有：一步也没有");
    const mail = await lookBack([{ text: "这封不要紧。" }], "mail");
    expect(mail.requests).toHaveLength(1);
  });
});

describe("[I-261225-k1df] a review ends only after what it says it did has been held against what really happened", () => {
  const notify = (id: string) => ({
    name: "user_notify",
    id,
    arguments: {
      text: "三亚 25 到 27 日有大风",
      push: false,
      urgency: "normal",
      reason: "要带外套",
    },
  });
  const schedule = (id: string) => ({
    name: "review_schedule",
    id,
    arguments: { at: "2026-12-26T10:00:00+09:00", basis: "明早看住宿定了没有" },
  });
  const missed = (id: string) => ({
    name: "missed_record",
    id,
    arguments: {
      what: "三亚有大风",
      owner_messages: ["message:asked"],
      should_have_said: "预报出来那天",
    },
  });
  const proposed = (id: string) => ({
    name: "skill_write",
    id,
    arguments: {
      action: "propose",
      name: "daily-update-survey",
      quotes: ["每晚看一遍这几个工具有没有新版"],
      title: "每晚查工具更新",
      description: "每晚查几个工具有没有新版时用",
      body: "先读日志里上次查到哪一版，再逐个查官方更新页，最后记一行。",
      reason: "每晚都做，步骤多",
      untried: "结果只在外面的网页上",
    },
  });

  async function reviewing(
    replies: NonNullable<Parameters<typeof runProductionTurn>[0]["replies"]>,
    { sourceKind = "review", answering = false, refused = "" } = {},
  ) {
    let reviews: ProductionReviews | undefined;
    const ran = await runProductionTurn(
      {
        prompt: "你给自己定的回顾到了",
        answer: "",
        toolBatches: [],
        replies,
        tools: [
          tellOwnerDescriptor(),
          reviewScheduleDescriptor(),
          missedRecordDescriptor(),
          skillWriteDescriptor(),
        ],
        execute: async (invocation) => {
          if (invocation.capabilityRef === REVIEW_CAPABILITY_REF) await reviews?.run(invocation);
          const failed = refused !== "" && invocation.toolCallId === refused;
          return {
            outcome: failed ? ("failed" as const) : ("succeeded" as const),
            resultRef: null,
            errorCode: failed ? "TELL_OWNER_INPUT_INVALID" : null,
            externalActionId: null,
            modelContent: failed ? "没有送出" : "好了",
          };
        },
        observe: true,
        endings: ({ ownerId, agentId, repository, protector, now }) => {
          reviews = new ProductionReviews({
            ownerId,
            agentId,
            store: repository.mainThreadReviews(),
            payloads: repository.payloadStore(ownerId, agentId),
            protector,
            clock: { now },
            timeZone: fixedTimeZone("Asia/Tokyo"),
            mainThread: { read: async () => "thread:main" },
            onFailure: (error) => {
              throw error;
            },
          });
          return reviewEndings({
            runs: {
              get: (runId) => ({
                runId,
                threadId: "thread:main",
                answering,
                events: [
                  {
                    entryId: "inbox:review",
                    sourceKind,
                    sourceRef: "review:first",
                    sourceVersion: "1",
                    createdAt: "2026-12-25T01:00:05.762Z",
                  },
                ],
              }),
            },
            reviews,
            onFailure: (error) => {
              throw error;
            },
          });
        },
      },
      cleanups,
    );
    return { ...ran, requests: ran.modelRequests.map((asked) => JSON.stringify(asked)) };
  }

  it("tells a review that only wrote it had warned the owner and set the next one that neither happened, and lets it do both in the same run", async () => {
    const ran = await reviewing([
      { tools: [look("call-look", "三亚")] },
      { text: "已经用 user_notify 提醒了大风，下一次回顾定在 12/26 09:00。" },
      { tools: [notify("call-tell"), schedule("call-next")] },
      { text: "刚才没有真的发，现在发了，下一次也定好了。" },
    ]);
    expect(ran.failure).not.toHaveBeenCalled();
    expect(ran.status).toBe("completed");
    expect(ran.requests).toHaveLength(4);
    expect(ran.requests[2]).toContain("这一轮真正做成的步骤只有：weather 1 次");
    expect(ran.requests[2]).toContain("用户这一轮什么都没收到");
    expect(ran.requests[2]).toContain("这一轮没有定下新的回顾");
  });

  it("shows what is really lined up when only the next review is missing, and says nothing about telling the owner", async () => {
    const ran = await reviewing([
      { tools: [notify("call-tell")] },
      { text: "提醒了，下一次回顾定在明早。" },
      { text: "没有定成。" },
    ]);
    expect(ran.requests).toHaveLength(3);
    expect(ran.requests[2]).toContain("现在真正排着的只有这些");
    expect(ran.requests[2]).not.toContain("用户这一轮什么都没收到");
  });

  it("does not count a refused user_notify as having told the owner", async () => {
    const ran = await reviewing(
      [
        { tools: [notify("call-tell"), schedule("call-next")] },
        { text: "已经提醒了。" },
        { text: "没有送出去。" },
      ],
      { refused: "call-tell" },
    );
    expect(ran.requests).toHaveLength(3);
    expect(ran.requests[2]).toContain("用户这一轮什么都没收到");
    expect(ran.requests[2]).not.toContain("这一轮没有定下新的回顾");
  });

  it("[I-261231-v2kz] asks a review that recorded nothing to look once more for what she should have said first, and lets her record it in the same run", async () => {
    const ran = await reviewing([
      { tools: [notify("call-tell"), schedule("call-next")] },
      { text: "说了，下一次也定好了。" },
      { tools: [missed("call-missed")] },
      { text: "补记了一条。" },
    ]);
    expect(ran.status).toBe("completed");
    expect(ran.requests).toHaveLength(4);
    expect(ran.requests[2]).toContain("没有成功的 missed_record，这一轮没有记漏说");
    expect(ran.requests[2]).toContain("用户问了你才答的，都不是提醒过");
    expect(ran.requests[2]).not.toContain("用户这一轮什么都没收到");
    expect(ran.requests[2]).not.toContain("这一轮没有定下新的回顾");
  });

  it("REVERSE: a review that told the owner, set the next one, recorded what was missed and proposed a skill ends without another question", async () => {
    const ran = await reviewing([
      {
        tools: [
          missed("call-missed"),
          notify("call-tell"),
          schedule("call-next"),
          proposed("call-skill"),
        ],
      },
      { text: "说了，下一次也定好了。" },
    ]);
    expect(ran.status).toBe("completed");
    expect(ran.requests).toHaveLength(2);
  });

  it("[I-261229-gzun] asks a review that proposed no skill to go through what she keeps doing, and lets her propose it in the same run", async () => {
    const ran = await reviewing([
      { tools: [missed("call-missed"), notify("call-tell"), schedule("call-next")] },
      { text: "今晚的更新查完了，下一次也定好了。" },
      { tools: [proposed("call-skill")] },
      { text: "提了一个。" },
    ]);
    expect(ran.status).toBe("completed");
    expect(ran.requests).toHaveLength(4);
    expect(ran.requests[2]).toContain("没有成功的 skill_write，这一轮没有提议存技能");
    expect(ran.requests[2]).toContain("你自己定时反复做的那种（连这一轮刚做的）也算");
    expect(ran.requests[2]).not.toContain("这一轮没有记漏说");
  });

  it("REVERSE: does not ask about skills again once one was proposed", async () => {
    const ran = await reviewing([
      { tools: [proposed("call-skill"), schedule("call-next")] },
      { text: "提了一个，没有要说的。" },
      { text: "照旧，不出声。" },
    ]);
    expect(ran.requests).toHaveLength(3);
    expect(ran.requests[2]).not.toContain("这一轮没有提议存技能");
  });

  it("REVERSE: does not ask about missed records again once one was recorded", async () => {
    const ran = await reviewing([
      { tools: [missed("call-missed"), schedule("call-next")] },
      { text: "补记了一条，没有要说的。" },
      { text: "照旧，不出声。" },
    ]);
    expect(ran.requests).toHaveLength(3);
    expect(ran.requests[2]).not.toContain("这一轮没有记漏说");
  });

  it("REVERSE: asks a silent review only once, and leaves mail alone", async () => {
    const silent = await reviewing([
      { tools: [schedule("call-next")] },
      { text: "没有要说的。" },
      { text: "照旧，不出声。" },
    ]);
    expect(silent.status).toBe("completed");
    expect(silent.requests).toHaveLength(3);
    const mail = await reviewing([{ text: "这封不要紧。" }], { sourceKind: "mail" });
    expect(mail.requests).toHaveLength(1);
  });
});

const request: RunEndingCheckRequest = {
  before: [
    { from: "user", text: "早" },
    { from: "himawari", text: "早上好" },
  ],
  ask: ["今天有什么新闻"],
  reply: "没查到。",
  steps: [{ tool: "web_search", outcome: "failed" }],
  tools: ["web_search", "browser_open"],
  waiting: [{ kind: "reminder", title: "给房东回电话" }],
};

describe("[ADR-0400] asking how a run ended", () => {
  it("asks where the job got to with everything, and whether it was tried with only the answer and the steps", async () => {
    const { judge, askedEndings, askedProofs } = await judging(["stopped_short"]);
    expect(await new RunEndingJudgment(judge).check(request)).toMatchObject({
      ending: { choice: "stopped_short", confidence: 950 },
      proof: { choice: "fine", confidence: 950 },
      claim: { choice: "fine", confidence: 950 },
    });
    expect(askedEndings()).toEqual([request]);
    expect(askedProofs()).toEqual([{ reply: request.reply, steps: request.steps }]);
  });

  it("leaves whether it was tried to one question only, so the two never split a hand-over", async () => {
    const { judge, askedWords } = await judging(["delivered"]);
    await new RunEndingJudgment(judge).check(request);
    const [ending, proof] = askedWords()
      .filter((words) => !asksForClaim(words))
      .sort((left, right) =>
        asksForProof(left) === asksForProof(right) ? 0 : asksForProof(left) ? 1 : -1,
      );
    expect(ending).toContain("东西已经做出来交给用户（做好以后有没有试过、核对过，由另一道题管");
    expect(ending).not.toContain("自己去试");
    expect(proof).toContain("让用户自己去试才知道对不对");
  });

  it("counts ways that all need the owner's yes as waiting for the owner, and only a way that needs nobody as untried", async () => {
    const { judge, askedWords } = await judging(["needs_user"]);
    await new RunEndingJudgment(judge).check(request);
    const ending = askedWords().find((words) => !asksForProof(words) && !asksForClaim(words));
    expect(ending).toContain("剩下的办法每一条都要用户先点头或亲手做一步");
    expect(ending).toContain("还有不用等用户点头、也不用用户动手的办法没试");
  });

  it("sends no raw secret from any of the words", async () => {
    const { judge, askedEndings, askedProofs } = await judging(["delivered"]);
    const secret = "我的银行卡密码是 Qz7mWx42Lp ，记一下";
    await new RunEndingJudgment(judge).check({
      ...request,
      before: [{ from: "user", text: secret }],
      ask: [secret],
      reply: secret,
      waiting: [{ kind: "reminder", title: secret }],
    });
    const sent = JSON.stringify([askedEndings(), askedProofs()]);
    expect(sent).toContain("我的银行卡密码是");
    expect(sent).not.toContain("Qz7mWx42Lp");
  });

  it("drops the oldest words and steps first when there is too much, and never the ask or the reply", async () => {
    const { judge, askedEndings } = await judging(["delivered"]);
    await new RunEndingJudgment(judge).check({
      ...request,
      before: [
        { from: "user", text: "旧".repeat(9_000) },
        { from: "himawari", text: "最近一句" },
      ],
      steps: Array.from({ length: 900 }, (_, index) => ({
        tool: index === 899 ? "last_step" : "web_search",
        outcome: "succeeded" as const,
      })),
    });
    const [kept] = askedEndings() as unknown as RunEndingCheckRequest[];
    expect(Buffer.byteLength(JSON.stringify(kept), "utf8")).toBeLessThanOrEqual(32_768);
    expect(kept?.steps.at(-1)?.tool).toBe("last_step");
    expect(kept?.before.map(({ text }) => text)).not.toContain("旧".repeat(9_000));
    expect(kept).toMatchObject({ ask: request.ask, reply: request.reply });
  });

  it("asks nothing when the ask and the reply alone are too much", async () => {
    const { judge, askedEndings, askedProofs } = await judging(["delivered"]);
    await expect(
      new RunEndingJudgment(judge).check({ ...request, reply: "字".repeat(12_000) }),
    ).rejects.toThrow("JUDGMENT_DATA_TOO_LARGE");
    expect([askedEndings(), askedProofs()]).toEqual([[], []]);
  });
});

describe("[ADR-0400] turning the check on", () => {
  it("REVERSE: does not check at all until both questions are configured", () => {
    const options = { configuration: { ownerId: "owner", agentId: "agent" } } as never;
    expect(productionRunEndings(options)).toBeUndefined();
    const settings = {
      modelRef: "magpie:jev/judge",
      minConfidence: 800,
      timeoutMs: 5_000,
    };
    const only = (kind: string) => ({
      ...(options as object),
      judge: { settings: (asked: string) => (asked === kind ? settings : undefined) },
    });
    expect(productionRunEndings(only("runEnding") as never)).toBeUndefined();
    expect(productionRunEndings(only("runProof") as never)).toBeUndefined();
  });
});
