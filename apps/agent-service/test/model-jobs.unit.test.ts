import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ModelJobEvent, ModelJobEventStorePort } from "@himawari-agent/application";
import { afterEach, describe, expect, it } from "vitest";
import {
  type EvalRound,
  parseEvalRound,
  readEvalRounds,
  readModelExams,
} from "../src/developer-screens/eval-rounds.js";
import { ModelJobLog } from "../src/model-job-log.js";
import { examSittings, type ModelJobCatalogEntry, ModelJobs } from "../src/model-jobs.js";

const MAIN = "magpie:account/main";
const SMALL = "magpie:account/small";
const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
});

function round(over: Record<string, unknown> = {}): EvalRound {
  const parsed = parseEvalRound(
    JSON.stringify({
      schema: "himawari-eval-round.v3",
      suite: "background-thread-title",
      commit: "a".repeat(40),
      recordedAt: "2026-12-26T00:00:00.000Z",
      questionsSha256: "now",
      passed: true,
      questions: [
        { id: "q1", ok: true, ms: 200, usd: 0.001 },
        { id: "q2", ok: true, ms: 400, usd: 0.001 },
      ],
      exam: {
        model: "small",
        thinkingLevel: "low",
        questionsInSet: 2,
      },
      ...over,
    }),
  );
  if (!parsed) throw new Error("ROUND_UNREADABLE");
  return parsed;
}

const catalog: readonly ModelJobCatalogEntry[] = [MAIN, SMALL].map((ref) => ({
  ref,
  model: ref.slice("magpie:".length),
  usable: true,
  usesTools: true,
  contextTokens: 100_000,
}));

function setup(
  over: {
    rounds?: readonly EvalRound[];
    catalog?: readonly ModelJobCatalogEntry[];
    stored?: ModelJobEvent[];
  } = {},
) {
  const stored = over.stored ?? [];
  const failures: unknown[] = [];
  let now = "2026-12-27T00:00:00.000Z";
  const events: ModelJobEventStorePort = {
    list: async () => [...stored],
    append: async ({ ownerId: _owner, agentId: _agent, ...event }) => {
      stored.push(event);
      return event;
    },
  };
  const onFailure = (error: unknown) => failures.push(error);
  const jobs = new ModelJobs({
    log: new ModelJobLog({
      scope: { ownerId: "owner", agentId: "agent" },
      events,
      now: () => now,
      onFailure,
    }),
    rounds: async () => over.rounds ?? [round()],
    catalog: () => over.catalog ?? catalog,
    usualLevel: async () => "medium",
    onFailure,
  });
  const asked: [string, boolean][] = [];
  const levels: (string | null)[] = [];
  const title = (check: (answer: string) => void = () => {}) =>
    jobs.run({
      job: "thread-title",
      mainModelRef: MAIN,
      materialTokens: 100,
      ask: async ({ modelRef, thinkingLevel }, again) => {
        asked.push([modelRef, again]);
        levels.push(thinkingLevel);
        return `${modelRef}${again ? " again" : ""}`;
      },
      check,
    });
  const at = (time: string) => {
    now = time;
  };
  return { jobs, stored, failures, asked, levels, title, at };
}

const refuse = () => {
  throw new Error("THREAD_TITLE_RESPONSE_INVALID");
};

describe("独立小活按考试成绩换模型", () => {
  it("考过的用考得好的那个，并记下从哪天起", async () => {
    const { jobs, stored, title } = setup();
    expect(await title()).toBe(SMALL);
    await title();
    expect(stored).toEqual([
      {
        job: "thread-title",
        event: "assigned",
        modelRef: SMALL,
        thinkingLevel: "low",
        occurredAt: "2026-12-27T00:00:00.000Z",
      },
    ]);
    expect((await jobs.overview(MAIN))[0]).toEqual({
      job: "thread-title",
      modelRef: SMALL,
      followsMain: false,
      exam: {
        questions: 2,
        finishedAt: "2026-12-26T00:00:00.000Z",
        reason: "only_one",
        standings: [{ modelRef: SMALL, thinkingLevel: "low", passed: 2, medianMs: 300 }],
      },
      since: "2026-12-27T00:00:00.000Z",
    });
  });

  it("成绩页列出每个考过的模型和选它的理由；现在用不了的不列", async () => {
    const OTHER = "magpie:account/other";
    const three = [
      ...catalog,
      { ...(catalog[1] as ModelJobCatalogEntry), ref: OTHER, model: "account/other" },
    ];
    const sat = (model: string, ok: boolean, usd: number) =>
      round({
        exam: { model, thinkingLevel: null, questionsInSet: 2 },
        questions: ["q1", "q2"].map((id, index) => ({ id, ok: ok || index > 1, ms: 100, usd })),
      });
    const shown = async (rounds: readonly EvalRound[], models = three) =>
      (await setup({ rounds, catalog: models }).jobs.overview(MAIN))[0]?.exam;
    expect(await shown([sat("small", true, 0.2), sat("other", true, 0.1)])).toMatchObject({
      reason: "as_right_and_cheaper",
      standings: [{ modelRef: OTHER }, { modelRef: SMALL }],
    });
    expect(await shown([sat("small", true, 0.2), sat("other", false, 0.1)])).toMatchObject({
      reason: "most_right",
      standings: [
        { modelRef: SMALL, passed: 2 },
        { modelRef: OTHER, passed: 0 },
      ],
    });
    expect(
      await shown(
        [sat("small", true, 0.2), sat("other", true, 0.1)],
        three.map((entry) => (entry.ref === OTHER ? { ...entry, usable: false } : entry)),
      ),
    ).toMatchObject({ reason: "only_one", standings: [{ modelRef: SMALL }] });
  });

  it("没考过的活跟着主对话，不带成绩，也不记换过", async () => {
    const { jobs, stored, asked, title } = setup({ rounds: [] });
    expect(await title(refuse)).toBe(MAIN);
    expect(asked).toEqual([[MAIN, false]]);
    expect(stored).toEqual([]);
    for (const state of await jobs.overview(MAIN))
      expect(state).toMatchObject({ modelRef: MAIN, followsMain: true, exam: null, since: null });
  });

  it("只考了一半、或者题目后来改过，就还算没考过", async () => {
    const half = round({ questions: [{ id: "q1", ok: true, ms: 1, usd: 0 }] });
    const newer = round({
      questionsSha256: "changed",
      recordedAt: "2026-12-26T01:00:00.000Z",
      exam: {
        model: "not-in-the-catalog",
        thinkingLevel: null,
        questionsInSet: 2,
      },
    });
    for (const rounds of [[half], [round(), newer]])
      expect(await setup({ rounds }).title()).toBe(MAIN);
  });

  it("分两次考完也算考完：题合起来，用时取中位数，花费取平均，重考的题以后一次为准", () => {
    const sat = (recordedAt: string, questions: readonly unknown[]) =>
      round({ recordedAt, questions });
    const sittings = examSittings(
      "background-thread-title",
      [
        sat("2026-12-26T02:00:00.000Z", [{ id: "q2", ok: true, ms: 300, usd: 0.003 }]),
        sat("2026-12-26T00:00:00.000Z", [
          { id: "q1", ok: false, ms: 900, usd: 0.009 },
          { id: "q2", ok: false, ms: 900, usd: 0.009 },
        ]),
        sat("2026-12-26T01:00:00.000Z", [{ id: "q1", ok: true, ms: 100, usd: 0.001 }]),
      ],
      catalog,
    );
    expect(sittings?.results).toEqual([
      expect.objectContaining({
        modelRef: SMALL,
        questions: 2,
        passed: 2,
        medianMs: 200,
        usdPerQuestion: 0.002,
        finishedAt: "2026-12-26T01:00:00.000Z",
      }),
    ]);
  });

  it("交回来的不合格，换主对话的模型重做一次；一周两次就退回去，重新考过再换", async () => {
    const rounds = [round()];
    const { jobs, stored, asked, title, at } = setup({ rounds });
    expect(await title(refuse)).toBe(`${MAIN} again`);
    expect(await title()).toBe(SMALL);
    at("2026-12-28T00:00:00.000Z");
    expect(await title(refuse)).toBe(`${MAIN} again`);
    expect(await title()).toBe(MAIN);
    expect((await jobs.overview(MAIN))[0]).toMatchObject({ followsMain: true, exam: null });
    expect(asked.at(-1)).toEqual([MAIN, false]);
    expect(stored.map(({ event, modelRef }) => `${event} ${modelRef}`)).toEqual([
      `assigned ${SMALL}`,
      `rejected ${SMALL}`,
      `rejected ${SMALL}`,
      `assigned ${MAIN}`,
    ]);

    const restarted = setup({ rounds, stored });
    expect(await restarted.title()).toBe(MAIN);
    rounds.push(round({ recordedAt: "2026-12-29T00:00:00.000Z" }));
    restarted.at("2026-12-29T01:00:00.000Z");
    expect(await restarted.title()).toBe(SMALL);
  });

  it("模型商拒绝了它，当场退回主对话的模型", async () => {
    const refused = catalog.map((entry) =>
      entry.ref === SMALL ? { ...entry, usable: false } : entry,
    );
    expect(await setup({ catalog: refused }).title()).toBe(MAIN);
  });

  it("成绩读不出来时照样用主对话的模型把活做完，并报出来", async () => {
    const failures: unknown[] = [];
    const onFailure = (error: unknown) => failures.push(error);
    const jobs = new ModelJobs({
      log: new ModelJobLog({
        scope: { ownerId: "owner", agentId: "agent" },
        events: { list: async () => [], append: async (event) => event },
        now: () => "2026-12-27T00:00:00.000Z",
        onFailure,
      }),
      rounds: () => Promise.reject(new Error("ROUNDS_UNREADABLE")),
      catalog: () => catalog,
      usualLevel: async () => null,
      onFailure,
    });
    const answer = await jobs.run({
      job: "episode-summary",
      mainModelRef: MAIN,
      materialTokens: 1,
      ask: async ({ modelRef }) => modelRef,
      check: () => {},
    });
    expect(answer).toBe(MAIN);
    expect(failures).toEqual([new Error("ROUNDS_UNREADABLE")]);
  });
});

describe("[ADR-0440] 想多深跟着考试走，会改记忆的活过线才动手", () => {
  const cascadeRound = (right: number, thinkingLevel: string, usd = 0.001) =>
    round({
      suite: "memory-cascade",
      questions: Array.from({ length: 13 }, (_, index) => ({
        id: `q${index}`,
        ok: index < right,
        ms: 100,
        usd,
      })),
      exam: { model: "small", thinkingLevel, questionsInSet: 13 },
    });
  const follow = (world: ReturnType<typeof setup>, check: (answer: string) => void = () => {}) =>
    world.jobs.run({
      job: "memory-cascade",
      mainModelRef: MAIN,
      materialTokens: 100,
      ask: async ({ modelRef, thinkingLevel }, again) =>
        `${modelRef} ${thinkingLevel}${again ? " again" : ""}`,
      check,
    });

  it("考过的用考得最好的那一档；没考过的、交回来不合格的，用主对话的模型和它平常的档位", async () => {
    const examined = setup();
    await examined.title(refuse);
    expect(examined.levels).toEqual(["low", "medium"]);
    expect(examined.stored.map(({ event, thinkingLevel }) => [event, thinkingLevel])).toEqual([
      ["assigned", "low"],
      ["rejected", "low"],
    ]);
    const unexamined = setup({ rounds: [] });
    await unexamined.title();
    expect(unexamined.levels).toEqual(["medium"]);
  });

  it("[I-261231-cak1] 同一个型号关着思考 3/13、低档 12/13，就用低档", async () => {
    const world = setup({ rounds: [cascadeRound(3, "off", 0.0001), cascadeRound(12, "low")] });
    expect(await follow(world)).toBe(`${SMALL} low`);
    expect(await world.jobs.held("memory-cascade")).toBe(false);
  });

  it("REVERSE [I-261231-cak1] 一种过线的都没有，就不问模型，也不拿主对话的模型顶上", async () => {
    for (const rounds of [[], [cascadeRound(3, "off"), cascadeRound(11, "low")]]) {
      const world = setup({ rounds });
      expect(await world.jobs.held("memory-cascade")).toBe(true);
      await expect(follow(world)).rejects.toThrow("MODEL_JOB_NOT_PASSED");
      expect(await world.jobs.held("thread-title")).toBe(false);
    }
  });

  it("交回来不合格的，过线的那一对再做一次，几次都不换成没过线的", async () => {
    const world = setup({ rounds: [cascadeRound(12, "low")] });
    for (let time = 0; time < 3; time += 1)
      expect(await follow(world, refuse)).toBe(`${SMALL} low again`);
    expect(await world.jobs.held("memory-cascade")).toBe(false);
  });
});

describe("生产机上的成绩文件", () => {
  it("同一个提交上几个模型的考试都读得到，平时每轮成绩里不混进考试", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "himawari-model-exams-"));
    directories.push(directory);
    const file = path.join(directory, "rounds.jsonl");
    const line = (over: Record<string, unknown>) =>
      JSON.stringify({
        schema: "himawari-eval-round.v3",
        suite: "background-thread-title",
        commit: "a".repeat(40),
        recordedAt: "2026-12-26T00:00:00.000Z",
        questionsSha256: "now",
        passed: true,
        questions: [{ id: "q1", ok: true, ms: 1, usd: 0 }],
        ...over,
      });
    const exam = (model: string) => ({
      exam: { model, thinkingLevel: null, questionsInSet: 1 },
    });
    await writeFile(
      file,
      [
        line({}),
        line(exam("one")),
        line(exam("two")),
        line({ exam: { model: "broken" } }),
        line({ ...exam("unmeasured"), questions: [{ id: "q1", ok: true }] }),
      ].join("\n"),
    );
    expect((await readModelExams(file)).map((entry) => entry.exam?.model)).toEqual(["one", "two"]);
    expect((await readEvalRounds(file)).map((entry) => entry.exam)).toEqual([null]);
    expect(await readModelExams(path.join(directory, "missing.jsonl"))).toEqual([]);
  });
});
