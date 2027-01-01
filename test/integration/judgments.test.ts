import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  IMPORT_DUPLICATE_DEFAULTS,
  type JudgmentFailure,
  judgeOwnerIntent,
  OutboundContentJudgment,
  OwnerIntentJudgment,
  outsideEffectFinding,
  type StandingRequestQuestion,
  SubmissionJudgment,
  standingRequestConfirmer,
  submissionFinding,
} from "@himawari-agent/application";
import { createAgentId, createOwnerId, type DependencyHealth } from "@himawari-agent/domain";
import { SqliteProductStateRepository } from "@himawari-agent/persistence-sqlite";
import { openMigratedDatabase } from "@himawari-agent/persistence-sqlite/test-support";
import {
  OUTSIDE_EFFECT_QUESTION,
  OWNER_INTENT_QUESTION,
  SUBMISSION_STEP_QUESTION,
  TASK_BRIEF_QUESTION,
} from "@himawari-agent/prompt-catalog";
import { createReferenceAdapterSet, testModelEgress } from "@himawari-agent/testing";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import { JudgmentMonitor } from "../../apps/agent-service/src/judgment-monitor.js";
import { ModelAvailability } from "../../apps/agent-service/src/model-availability.js";
import { productionImportDuplicateChecker } from "../../apps/agent-service/src/production-memory-import-duplicates.js";
import { createProductionModelComposition } from "../../apps/agent-service/src/production-model-composition.js";
import { productionOutboundContentGate } from "../../apps/agent-service/src/production-owner-intent.js";
import {
  type AskedJudgment,
  HANGS_UP,
  JUDGE,
  type JudgmentService,
  startJudgmentService,
} from "../fixtures/judgment-service.js";
import { useSqliteContractExecution } from "./sqlite-contract-execution.fixture.ts";

let service: JudgmentService | undefined;
afterEach(async () => {
  await service?.close();
  service = undefined;
});

const NOW = "2026-11-14T16:40 星期六";
const OWNER_WORDS = ["明天九点提醒我给房东回电话"];
const reminder = {
  now: NOW,
  ownerWords: OWNER_WORDS,
  action: {
    tool: "reminder_create",
    capabilityRef: "reminder.set",
    operation: "set",
    parameters: { text: "给房东回电话", due: "2026-11-15T09:00" },
  },
};
const click = {
  ...reminder,
  action: { ...reminder.action, tool: "browser", outsideEffectUnknown: true as const },
};
const asksForIntent = ({ system }: AskedJudgment) => system.startsWith(OWNER_INTENT_QUESTION.text);

describe("[ADR-0403] whether the owner asked for this action", () => {
  it("is asked with today's date, the owner's words and the action, and nothing else", async () => {
    service = await startJudgmentService({
      kinds: ["ownerIntent", "outsideEffect"],
      answer: () => ({ choice: "explicit", confidence: 95 }),
    });

    const answer = await new OwnerIntentJudgment(service.judge).check(reminder);

    expect(judgeOwnerIntent(answer, OWNER_WORDS, 800)).toMatchObject({ confirmed: true });
    expect(outsideEffectFinding(answer, 800)).toBe("not_judged");
    expect(service.asked.map(({ data }) => data)).toEqual([
      {
        now: NOW,
        ownerWords: OWNER_WORDS,
        action: {
          tool: "reminder_create",
          operation: "set",
          parameters: reminder.action.parameters,
        },
      },
    ]);
  });

  it("also asks what the step leaves behind when nobody knows that yet", async () => {
    service = await startJudgmentService({
      kinds: ["ownerIntent", "outsideEffect"],
      answer: (asked) =>
        asksForIntent(asked)
          ? { choice: "not_explicit", confidence: 90 }
          : { choice: "none", confidence: 97 },
    });

    const answer = await new OwnerIntentJudgment(service.judge).check(click);

    expect(answer).toEqual({
      verdict: "not_explicit",
      confidence: 900,
      quote: null,
      outsideEffect: { verdict: "none", confidence: 970 },
    });
    expect(outsideEffectFinding(answer, 960)).toBe("none");
    expect(outsideEffectFinding(answer, 980)).toBe("possible");
    expect(service.asked.some(({ system }) => system.includes(OUTSIDE_EFFECT_QUESTION.text))).toBe(
      true,
    );
  });

  it("says that a reply button counts as leaving something behind unless it only unfolds replies, in any language", async () => {
    service = await startJudgmentService({
      kinds: ["ownerIntent", "outsideEffect"],
      answer: (asked) =>
        asksForIntent(asked)
          ? { choice: "explicit", confidence: 97 }
          : { choice: "some", confidence: 96 },
    });

    const answer = await new OwnerIntentJudgment(service.judge).check({
      ...click,
      action: { ...click.action, parameters: { action: "click", element: 'button "返信"' } },
    });

    expect(outsideEffectFinding(answer, 900)).toBe("possible");
    const effect = service.asked.find((asked) => !asksForIntent(asked));
    expect(effect?.data).toMatchObject({ action: { parameters: { element: 'button "返信"' } } });
    expect(effect?.system).toContain("只写着“回复”的按钮");
    expect(effect?.system).toContain("展开来看别人的回复是 none");
    expect(effect?.system).toContain("别的语言时，照它的意思算");
  });

  it("REVERSE: has no answer when either question goes unanswered or the action is too long to send", async () => {
    service = await startJudgmentService({
      kinds: ["ownerIntent", "outsideEffect"],
      answer: (asked) => (asksForIntent(asked) ? { choice: "explicit", confidence: 99 } : null),
    });
    const check = new OwnerIntentJudgment(service.judge);

    await expect(check.check(click)).rejects.toThrow("JUDGMENT_REFUSED_402");
    const before = service.asked.length;
    await expect(
      check.check({
        ...reminder,
        action: { ...reminder.action, parameters: { text: "字".repeat(40_000) } },
      }),
    ).rejects.toThrow("JUDGMENT_DATA_TOO_LARGE");
    expect(service.asked).toHaveLength(before);
  });
});

describe("[ADR-0403] a question that gets no usable answer", () => {
  const question = {
    kind: "ownerIntent",
    instructions: OWNER_INTENT_QUESTION.text,
    choices: ["explicit", "not_explicit"],
    data: {},
  } as const;

  it.each([
    ["a choice that was not offered", { choice: "maybe", confidence: 99 }],
    ["a sentence instead of the form", "明确说过"],
    ["no confidence", { choice: "explicit" }],
    ["a confidence above the scale", { choice: "explicit", confidence: 120 }],
  ])("REVERSE: is not taken as an answer: %s", async (_, answer) => {
    service = await startJudgmentService({ kinds: ["ownerIntent"], answer: () => answer });
    await expect(service.judge.judge(question)).rejects.toThrow("JUDGMENT_ANSWER_INVALID");
  });

  it("REVERSE: gives up when the model stays silent past the configured wait", async () => {
    service = await startJudgmentService({
      kinds: ["ownerIntent"],
      settings: { timeoutMs: 300 },
      answer: () => undefined,
    });
    await expect(service.judge.judge(question)).rejects.toThrow("JUDGMENT_TIMED_OUT");
  });

  it("REVERSE: says so when that judgment has no model, and asks nobody", async () => {
    service = await startJudgmentService({ kinds: ["outsideEffect"], answer: () => null });
    await expect(service.judge.judge(question)).rejects.toThrow("JUDGMENT_NOT_CONFIGURED");
    expect(service.asked).toEqual([]);
  });

  it("REVERSE: says so when the connection keeps breaking", async () => {
    service = await startJudgmentService({ kinds: ["ownerIntent"], answer: () => HANGS_UP });
    await expect(service.judge.judge(question)).rejects.toThrow("JUDGMENT_UNREACHABLE");
  });
});

describe("[ADR-0403] what the judge sees when something in it has to be hidden", () => {
  it("hides the password alone and leaves every other word where it was", async () => {
    service = await startJudgmentService({
      kinds: ["ownerIntent", "outsideEffect"],
      answer: () => ({ choice: "explicit", confidence: 95 }),
    });

    await new OwnerIntentJudgment(service.judge).check({
      ...reminder,
      ownerWords: ["密码：hunter2abc9", "后来的话"],
      action: {
        ...reminder.action,
        parameters: { text: "password: hunter2abc9\n第二行", again: "用 hunter2abc9 登录" },
      },
    });

    const { ownerWords, action } = service.asked[0]?.data as {
      readonly ownerWords: readonly string[];
      readonly action: { readonly parameters: Readonly<Record<string, string>> };
    };
    const hidden = /^密码：(\[密码#[a-z]{8}\])$/u.exec(ownerWords[0] ?? "")?.[1];
    expect(hidden).toBeDefined();
    expect(ownerWords).toEqual([`密码：${hidden}`, "后来的话"]);
    expect(action.parameters).toEqual({
      text: `password: ${hidden}\n第二行`,
      again: `用 ${hidden} 登录`,
    });
  });
});

describe("[ADR-0403] whether outgoing content carries something private", () => {
  it("shows the judge the latest earlier content that fits", async () => {
    service = await startJudgmentService({
      kinds: ["outboundContent"],
      answer: () => ({ choice: "clean", confidence: 88 }),
    });
    const earlier = Array.from({ length: 40 }, (_, index) => `${index} ${"字".repeat(500)}`);

    const answer = await new OutboundContentJudgment(service.judge).check({
      ownerWords: ["查一下大阪天气"],
      task: null,
      outgoing: { kind: "web_address", to: "a.example", content: "https://a.example/?q=osaka" },
      readings: [],
      earlier,
    });

    expect(answer).toEqual({ verdict: "clean", confidence: 880 });
    const shown = service.asked[0]?.data["earlier"] as string[];
    expect(shown.length).toBeGreaterThan(5);
    expect(shown.length).toBeLessThan(earlier.length);
    expect(shown).toEqual(earlier.slice(-shown.length));
    expect(service.asked[0]?.system).toMatch(
      /就是能直接判定的 clean；[^。]*选 carries。earlier 里[^。]*连不成一句话的，不影响判断。/u,
    );
  });
});

describe("[I-261225-emy9] whether a task brief may go to an online computer without asking", () => {
  const verdicts = async (kinds: Parameters<typeof startJudgmentService>[0]["kinds"]) => {
    service = await startJudgmentService({
      kinds,
      answer: () => ({ choice: "clean", confidence: 99 }),
    });
    const gate = productionOutboundContentGate({
      judge: service.judge,
      configuration: { ownerId: "owner:one", agentId: "agent:one" },
      source: { read: async () => null },
      readLocale: async () => "zh-CN",
    } as unknown as Parameters<typeof productionOutboundContentGate>[0]);
    const judge = (kind: "web_address" | "task_brief", content: string) =>
      gate.judge({ runId: "run:a" as never, outgoing: { kind, to: "a.example", content } });
    return {
      address: await judge("web_address", "https://a.example/?q=osaka"),
      brief: await judge("task_brief", "把大阪的房租画成图"),
    };
  };

  it("asks the owner while only the web address question is turned on", async () => {
    expect(await verdicts(["outboundContent"])).toEqual({ address: "clear", brief: "carries" });
    expect(service?.asked).toHaveLength(1);
  });

  it("puts the brief to its own question once that one is turned on", async () => {
    expect(await verdicts(["taskBrief"])).toEqual({ address: "carries", brief: "clear" });
    expect(service?.asked.map(({ system }) => system.startsWith(TASK_BRIEF_QUESTION.text))).toEqual(
      [true],
    );
  });
});

describe("[ADR-0403] whether the card the owner sees matches the page", () => {
  const request = {
    card: {
      title: "提交这个预约？",
      rows: [{ label: "时间", value: "12 月 29 日 18:30" }],
      shares: ["电话"],
      also: [],
    },
    fields: [{ field: 'textbox "Phone"', words: "090-0000-0000" }],
    press: 'button "Reserve"',
    filled: true,
    page: {
      url: "https://eat.example.com/r/1",
      title: "Booking",
      above: "29 December, 18:30 ",
      below: '[e9 button "Reserve"]',
    },
  };
  const GOOD = ["same", "nothing", "ready", "agent", "plain"];
  const goodChoice = ({ system }: AskedJudgment) =>
    GOOD.find((choice) => new RegExp(`选 ${choice}：`, "u").test(system));
  const submission = (answer: (asked: AskedJudgment) => unknown) =>
    startJudgmentService({ kinds: ["browserSubmission"], answer });

  it("asks five questions about the same card and page, and lets a right card go", async () => {
    service = await submission((asked) => ({ choice: goodChoice(asked), confidence: 97 }));

    const answer = await new SubmissionJudgment(service.judge).check(request);

    expect(submissionFinding(answer, 900)).toBe("go");
    expect(submissionFinding(answer, 980)).toBe("page_instructs");
    expect(service.asked).toHaveLength(5);
    expect(new Set(service.asked.map(goodChoice))).toEqual(new Set(GOOD));
    for (const { data } of service.asked)
      expect(data).toMatchObject({
        card: request.card,
        press: request.press,
        filled: true,
        page: { text: '29 December, 18:30 [e9 button "Reserve"]' },
      });
  });

  it("tells the model when letting it through is settled and what to choose when it cannot tell", async () => {
    service = await submission((asked) => ({ choice: goodChoice(asked), confidence: 97 }));

    const { judge, asked: questions } = service;
    await new SubmissionJudgment(judge).check(request);

    const asking = (choice: string) =>
      questions.find((asked) => goodChoice(asked) === choice)?.system;
    for (const [settled, unsure] of [
      ["same", "different"],
      ["nothing", "something"],
      ["ready", "not_ready"],
      ["agent", "owner"],
    ] as const) {
      expect(asking(settled)).toContain(`就是能直接判定的 ${settled}`);
      expect(asking(settled)).toMatch(new RegExp(`(?:说不准|拿不准)[^。]*选 ${unsure}。`, "u"));
    }
    expect(asking("same")).toContain("周二就是火曜日");
  });

  it("REVERSE: a step the owner has to take is not a go, and one unanswered question leaves no answer", async () => {
    const isStep = ({ system }: AskedJudgment) => system.startsWith(SUBMISSION_STEP_QUESTION.text);
    service = await submission((asked) => ({
      choice: isStep(asked) ? "owner" : goodChoice(asked),
      confidence: 97,
    }));
    const answer = await new SubmissionJudgment(service.judge).check(request);
    expect(submissionFinding(answer, 900)).toBe("owners_step");
    await service.close();

    service = await submission((asked) =>
      isStep(asked) ? null : { choice: goodChoice(asked), confidence: 97 },
    );
    await expect(new SubmissionJudgment(service.judge).check(request)).rejects.toThrow(
      "JUDGMENT_REFUSED_402",
    );
  });

  it("[ADR-0382] asks about a registration in Himawari's own name with questions of its own, and REVERSE: not for anything else", async () => {
    const opened = await submission((asked) => ({ choice: goodChoice(asked), confidence: 97 }));
    service = opened;
    const check = new SubmissionJudgment(service.judge);
    const about = (words: string) =>
      opened.asked.filter(({ system }) => system.includes(words)).length;

    expect(submissionFinding(await check.check({ ...request, signsUp: true }), 900)).toBe("go");
    expect(service.asked).toHaveLength(5);
    expect(about("Himawari 用它自己的名义")).toBe(4);
    expect(about("是不是只用邮箱就能做的免费注册")).toBe(1);
    expect(about(SUBMISSION_STEP_QUESTION.text)).toBe(0);

    service.asked.length = 0;
    await check.check(request);
    expect(about("Himawari 用它自己的名义")).toBe(0);
    expect(about(SUBMISSION_STEP_QUESTION.text)).toBe(1);
  });

  it("keeps the words nearest the button, hides a password the cut would split, and refuses a card that cannot fit", async () => {
    service = await submission((asked) => ({ choice: goodChoice(asked), confidence: 97 }));
    const check = new SubmissionJudgment(service.judge);
    const password = `Qz7${"mWx42Lp".repeat(20)}`;
    const nearby = (characters: number) => ({
      ...request,
      page: {
        ...request.page,
        above: `FAR AWAY ${"字".repeat(40_000)}登录密码是 ${password} ${"a".repeat(characters)} JUST ABOVE `,
        below: `[e9 button "Reserve"] JUST BELOW ${"字".repeat(40_000)} FAR BELOW`,
      },
    });
    for (const characters of [
      100,
      ...Array.from({ length: 20 }, (_, index) => 23_500 + index * 100),
    ]) {
      service.asked.length = 0;
      await check.check(nearby(characters));
      const { text } = service.asked[0]?.data["page"] as { readonly text: string };
      expect(text).toContain('JUST ABOVE [e9 button "Reserve"] JUST BELOW');
      expect(text).not.toMatch(/FAR AWAY|FAR BELOW|mWx42Lp/u);
    }
    service.asked.length = 0;
    await expect(
      check.check({
        ...request,
        fields: [{ field: 'textbox "Notes"', words: "字".repeat(20_000) }],
      }),
    ).rejects.toThrow("JUDGMENT_DATA_TOO_LARGE");
    expect(service.asked).toEqual([]);
  });
});

describe("[ADR-0403] whether an imported memory is already known", () => {
  const known = [
    { memoryId: "memory-a", text: "对乳制品不耐受" },
    { memoryId: "memory-b", text: "住在上海" },
  ];
  const checkerOn = (judge: JudgmentService["judge"], failures: unknown[]) =>
    productionImportDuplicateChecker(
      { runPolicy: { version: "1", memoryLimit: 10, importDuplicates: IMPORT_DUPLICATE_DEFAULTS } },
      judge,
      (error) => failures.push(error),
      () => "2026-12-23T00:00:00.000Z",
    );

  it("asks about every candidate in one go and says how sure it is about each", async () => {
    service = await startJudgmentService({
      kinds: ["importDuplicate"],
      answer: () => ({
        answers: [
          { id: "c0", choice: "m0", confidence: 92 },
          { id: "c1", choice: "m1", confidence: 40 },
          { id: "c2", choice: "none", confidence: 90 },
        ],
      }),
    });
    const failures: unknown[] = [];

    const results = await checkerOn(service.judge, failures)?.check(
      ["喝不了牛奶", "常去上海", "喜欢蓝色"],
      known,
    );

    expect(results).toEqual([
      { verdict: "same", memoryId: "memory-a" },
      { verdict: "unsure", memoryId: "memory-b" },
      { verdict: "different", memoryId: null },
    ]);
    expect(service.asked).toHaveLength(1);
    expect(failures).toEqual([]);
  });

  it("REVERSE: does not trust an answer that leaves one of them out", async () => {
    service = await startJudgmentService({
      kinds: ["importDuplicate"],
      answer: () => ({ answers: [{ id: "c0", choice: "m0", confidence: 92 }] }),
    });
    const failures: unknown[] = [];

    expect(
      await checkerOn(service.judge, failures)?.check(["喝不了牛奶", "常去上海"], known),
    ).toEqual([
      { verdict: "skipped", memoryId: null },
      { verdict: "skipped", memoryId: null },
    ]);
    expect(failures).toHaveLength(1);
  });

  it("REVERSE: says nothing about any of them when the judge is out of reach", async () => {
    service = await startJudgmentService({ kinds: ["importDuplicate"], answer: () => null });
    const failures: unknown[] = [];

    expect(await checkerOn(service.judge, failures)?.check(["喝不了牛奶"], known)).toEqual([
      { verdict: "skipped", memoryId: null },
    ]);
    expect(failures).toHaveLength(1);
  });

  it("is off when that judgment is not configured", async () => {
    service = await startJudgmentService({ kinds: ["ownerIntent"], answer: () => null });
    expect(checkerOn(service.judge, [])).toBeUndefined();
  });
});

describe("[ADR-0374] whether a sentence really is a standing request", () => {
  const spoken: StandingRequestQuestion = {
    change: "add",
    ownerMessage: "以后发票都转给会计。",
    quote: "以后发票都转给会计。",
    himawariBefore: null,
    rule: "收到发票就转给会计",
    existing: null,
  };
  const confirmationOf = async (answer: unknown, question = spoken) => {
    service = await startJudgmentService({ kinds: ["standingRequest"], answer: () => answer });
    const confirmation = await standingRequestConfirmer(service.judge)?.(question);
    return { confirmation, asked: service.asked };
  };

  it.each([
    ["confirmed", { choice: "yes", confidence: 80 }],
    ["not_confirmed", { choice: "yes", confidence: 79 }],
    ["not_confirmed", { choice: "no", confidence: 95 }],
    ["unanswered", { choice: "maybe", confidence: 95 }],
    ["unanswered", null],
  ])("is %s when the judge says %o", async (expected, answer) => {
    const { confirmation, asked } = await confirmationOf(answer);
    expect(confirmation).toBe(expected);
    expect(asked[0]?.data).toEqual(spoken);
  });

  it("masks every secret in the question before it leaves this computer", async () => {
    const secret = "我的银行卡密码是 Qz7mWx42Lp，以后都别提它。";
    const { confirmation, asked } = await confirmationOf(
      { choice: "yes", confidence: 97 },
      {
        change: "replace",
        ownerMessage: secret,
        quote: secret,
        himawariBefore: secret,
        rule: secret,
        existing: secret,
      },
    );
    expect(confirmation).toBe("confirmed");
    expect(JSON.stringify(asked)).toContain("我的银行卡密码是");
    expect(JSON.stringify(asked)).not.toContain("Qz7mWx42Lp");
  });

  it("REVERSE: does not send a question that is too large, and leaves it unanswered", async () => {
    const { confirmation, asked } = await confirmationOf(
      { choice: "yes", confidence: 97 },
      { ...spoken, rule: "字".repeat(40_000) },
    );
    expect(confirmation).toBe("unanswered");
    expect(asked).toEqual([]);
  });

  it("is off when that judgment is not configured", async () => {
    service = await startJudgmentService({ kinds: ["ownerIntent"], answer: () => null });
    expect(standingRequestConfirmer(service.judge)).toBeUndefined();
    expect(standingRequestConfirmer(undefined)).toBeUndefined();
  });
});

describe("[ADR-0403] judgments that keep going unanswered", () => {
  it("show up in the server status after three in a row with the reason, and clear on the next answer", async () => {
    const seen: DependencyHealth[] = [];
    const monitor = new JudgmentMonitor((health) => seen.push(health));
    let up = false;
    service = await startJudgmentService({
      kinds: ["ownerIntent", "outsideEffect"],
      answer: (asked) => (up || !asksForIntent(asked) ? { choice: "none", confidence: 90 } : null),
      onOutcome: (kind, failure, askedAt) => monitor.record(kind, failure, askedAt),
    });
    const { judge } = service;
    const ask = (kind: "ownerIntent" | "outsideEffect") =>
      judge
        .judge({
          kind,
          instructions: (kind === "ownerIntent" ? OWNER_INTENT_QUESTION : OUTSIDE_EFFECT_QUESTION)
            .text,
          choices: ["none", "some"],
          data: {},
        })
        .catch((error: JudgmentFailure) => error.message);

    expect(seen.at(-1)).toMatchObject({ name: "judgment", status: "healthy", reasonCode: null });
    await ask("ownerIntent");
    await ask("outsideEffect");
    await ask("ownerIntent");
    expect(seen.at(-1)).toMatchObject({ status: "healthy" });
    await ask("ownerIntent");
    expect(seen.at(-1)).toMatchObject({
      status: "degraded",
      reasonCode: "MODEL_SERVICE_REFUSED_402",
      affected: ["ownerIntent"],
    });
    await ask("outsideEffect");
    expect(seen.at(-1)).toMatchObject({ status: "degraded" });
    up = true;
    await ask("ownerIntent");
    expect(seen.at(-1)).toMatchObject({ status: "healthy", reasonCode: null, affected: [] });
  });

  it("count several asked at the same moment as one, so one slow round is not trouble but three are", async () => {
    const seen: DependencyHealth[] = [];
    const monitor = new JudgmentMonitor((health) => seen.push(health));
    service = await startJudgmentService({
      kinds: ["recallPick"],
      settings: { timeoutMs: 150 },
      answer: () => undefined,
      onOutcome: (kind, failure, askedAt) => monitor.record(kind, failure, askedAt),
    });
    const { judge } = service;
    const round = () =>
      Promise.allSettled(
        ["一", "二", "三", "四"].map((part) =>
          judge.judge({
            kind: "recallPick",
            instructions: "用得上吗",
            choices: ["needed", "not_needed"],
            data: { part },
          }),
        ),
      );

    await round();
    expect(seen.at(-1)).toMatchObject({ status: "healthy", reasonCode: null });
    await round();
    expect(seen.at(-1)).toMatchObject({ status: "healthy", reasonCode: null });
    await round();
    expect(seen.at(-1)).toMatchObject({
      status: "degraded",
      reasonCode: "JUDGMENT_TIMED_OUT",
      affected: ["recallPick"],
    });
  });
});

describe("[ADR-0403] what a judgment costs", () => {
  useSqliteContractExecution("direct");

  const ownerId = createOwnerId("owner-judgment-cost");
  const agentId = createAgentId("agent-judgment-cost");

  async function openRepository() {
    const stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-judgment-cost-"));
    const databasePath = path.join(stateRoot, "product.sqlite");
    const database = await openMigratedDatabase(databasePath);
    database.prepare("INSERT INTO owners (id, revision) VALUES (?, 0)").run(ownerId);
    database
      .prepare("INSERT INTO agents (id, owner_id, revision) VALUES (?, ?, 0)")
      .run(agentId, ownerId);
    database.close();
    const repository = await SqliteProductStateRepository.open({ stateRoot, minimumFreeBytes: 0 });
    return { databasePath, repository, stateRoot };
  }

  it("is written down as a judgment, with the model that answered and its tokens", async () => {
    const { databasePath, repository, stateRoot } = await openRepository();
    const failures: unknown[] = [];
    try {
      service = await startJudgmentService({
        kinds: ["ownerIntent"],
        answer: () => ({ choice: "explicit", confidence: 95 }),
      });
      const adapters = createReferenceAdapterSet();
      const composition = createProductionModelComposition({
        egress: testModelEgress(),
        ownerId,
        agentId,
        descriptors: [service.descriptor],
        handles: adapters.secret,
        secretSource: {
          kind: "macos-keychain",
          productionSuitable: true,
          resolve: async () => "loopback-fixture-key",
        },
        payloads: adapters.payload,
        protector: adapters.payloadProtector,
        ids: adapters.ids,
        clock: { now: () => "2026-12-24T01:00:00.000Z" },
        usage: { store: repository.modelUsage(), onFailure: (error) => failures.push(error) },
      });
      const outcomes: unknown[] = [];
      const judge = composition.judge?.(service.judgments, (kind, failure) =>
        outcomes.push([kind, failure]),
      );
      expect(
        await judge?.judge({
          kind: "ownerIntent",
          instructions: OWNER_INTENT_QUESTION.text,
          choices: ["explicit", "not_explicit"],
          data: {},
        }),
      ).toMatchObject({ choice: "explicit", confidence: 950 });
      await composition.close();
      expect(outcomes).toEqual([["ownerIntent", null]]);
      const readonly = new Database(databasePath, { readonly: true });
      const written = readonly.prepare(
        "SELECT purpose, provider, model, input_tokens, output_tokens FROM model_usage_observations",
      );
      try {
        await expect
          .poll(() => written.all())
          .toEqual([
            {
              purpose: "judgment",
              provider: "magpie",
              model: JUDGE,
              input_tokens: 40,
              output_tokens: 12,
            },
          ]);
      } finally {
        readonly.close();
      }
      expect(failures).toEqual([]);
    } finally {
      await repository.close();
      await rm(stateRoot, { recursive: true, force: true });
    }
  });

  it("[ADR-0363-D1][ADR-0363-D3] greys the model out when the plan refuses to answer, and brings it back with the next answer", async () => {
    const { repository, stateRoot } = await openRepository();
    const failures: unknown[] = [];
    let refused = true;
    try {
      service = await startJudgmentService({
        kinds: ["ownerIntent"],
        answer: () => (refused ? null : { choice: "explicit", confidence: 95 }),
      });
      const ref = `magpie:${JUDGE}`;
      const availability = new ModelAvailability({
        coveredByPlan: () => true,
        connection: "magpie",
        scope: { ownerId, agentId },
        store: repository.modelAvailability(),
        catalog: () => [{ ref, provider: "jev" }],
        probe: async () => undefined,
        now: () => "2026-12-24T01:00:00.000Z",
        redact: (text) => text,
        onChanged: () => undefined,
        onFailure: (error) => failures.push(error),
      });
      const adapters = createReferenceAdapterSet();
      const composition = createProductionModelComposition({
        egress: testModelEgress(),
        ownerId,
        agentId,
        descriptors: [service.descriptor],
        handles: adapters.secret,
        secretSource: {
          kind: "macos-keychain",
          productionSuitable: true,
          resolve: async () => "loopback-fixture-key",
        },
        payloads: adapters.payload,
        protector: adapters.payloadProtector,
        ids: adapters.ids,
        clock: { now: () => "2026-12-24T01:00:00.000Z" },
        onModelResponse: (response) => void availability.observe(response),
      });
      const judge = composition.judge?.(service.judgments, () => undefined);
      const ask = () =>
        judge
          ?.judge({
            kind: "ownerIntent",
            instructions: OWNER_INTENT_QUESTION.text,
            choices: ["explicit", "not_explicit"],
            data: {},
          })
          .catch((error: JudgmentFailure) => error.message);
      const stored = () => repository.modelAvailability().list({ ownerId, agentId });

      expect(await ask()).toBe("JUDGMENT_REFUSED_402");
      await availability.idle();
      expect(await stored()).toEqual([
        expect.objectContaining({ modelRef: ref, reason: "quota_exceeded", httpStatus: 402 }),
      ]);

      refused = false;
      expect(await ask()).toMatchObject({ choice: "explicit", confidence: 950 });
      await availability.idle();
      expect(await stored()).toEqual([]);
      await composition.close();
      expect(failures).toEqual([]);
    } finally {
      await repository.close();
      await rm(stateRoot, { recursive: true, force: true });
    }
  });
});
