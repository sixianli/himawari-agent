import type { ModelJobEvent, MonthEndSpend } from "@himawari-agent/application";
import { describe, expect, it } from "vitest";
import { type EvalRound, parseEvalRound } from "../src/developer-screens/eval-rounds.js";
import { MAIN_MODEL_SUITE, MainModel } from "../src/main-model.js";
import { ModelJobLog } from "../src/model-job-log.js";
import type { ModelJobCatalogEntry } from "../src/model-jobs.js";

const AUTOMATIC = "magpie:group/main";
const STEADY = "magpie:account/steady";
const CLEVER = "magpie:account/clever";
const FEBRUARY = "2027-02-01T00:00:00.000Z";

function exam(model: string, passed: number, over: Record<string, unknown> = {}): EvalRound {
  const parsed = parseEvalRound(
    JSON.stringify({
      schema: "himawari-eval-round.v3",
      suite: MAIN_MODEL_SUITE,
      commit: "a".repeat(40),
      recordedAt: "2027-01-05T00:00:00.000Z",
      questionsSha256: "now",
      passed: false,
      questions: [0, 1, 2, 3].map((index) => ({
        id: `q${index}`,
        ok: index < passed,
        ms: model === "clever" ? 9_000 : 4_000,
        usd: 0.1,
      })),
      exam: { model, thinkingLevel: "medium", questionsInSet: 4 },
      ...over,
    }),
  );
  if (!parsed) throw new Error("ROUND_UNREADABLE");
  return parsed;
}

function setup() {
  const stored: ModelJobEvent[] = [];
  const failures: unknown[] = [];
  const world = {
    rounds: [] as EvalRound[],
    cached: false,
    unusable: new Set<string>(),
    usdPerDay: { [AUTOMATIC]: 2, [STEADY]: 2, [CLEVER]: 4 } as Record<string, number>,
    spendKnown: true,
  };
  const onFailure = (error: unknown) => failures.push(error);
  const create = () =>
    new MainModel({
      automaticRef: () => AUTOMATIC,
      log: new ModelJobLog({
        scope: { ownerId: "owner", agentId: "agent" },
        events: {
          list: async () => [...stored],
          append: async ({ ownerId: _owner, agentId: _agent, ...event }) => {
            stored.push(event);
            return event;
          },
        },
        now: () => FEBRUARY,
        onFailure,
      }),
      rounds: async () => world.rounds,
      catalog: () =>
        [AUTOMATIC, STEADY, CLEVER].map(
          (ref): ModelJobCatalogEntry => ({
            ref,
            model: ref.slice("magpie:".length),
            usable: !world.unusable.has(ref),
            usesTools: true,
            contextTokens: 1_000_000,
          }),
        ),
      spend: async (): Promise<MonthEndSpend | null> =>
        world.spendKnown
          ? {
              spentUsd: 0,
              capUsd: 100,
              daysLeft: 28,
              otherUsdPerDay: 1,
              mainConversationUsdPerDay: (ref) => world.usdPerDay[ref] ?? null,
            }
          : null,
      historyStillCached: async () => world.cached,
      onFailure,
    });
  return { world, stored, failures, create };
}

describe("“自动”按考试成绩和额度选聊天用的模型", () => {
  it("没考过就一直用原来的，也不记换过", async () => {
    const { create, stored } = setup();
    const model = create();
    await model.consider();
    expect(await model.forRun()).toEqual({ modelRef: AUTOMATIC });
    expect(await model.state()).toEqual({ modelRef: AUTOMATIC, since: null, exam: null });
    expect(stored).toEqual([]);
  });

  it("考得最好、月底算下来不超上限的，连同考试时的思考深度一起换上，重启以后还在", async () => {
    const { world, create, stored } = setup();
    world.rounds = [exam("steady", 1), exam("clever", 4)];
    world.usdPerDay[CLEVER] = 2.5;
    const model = create();
    await model.consider();
    expect(await model.forRun()).toEqual({ modelRef: CLEVER, thinkingLevel: "medium" });
    expect(stored).toEqual([
      {
        job: "main-conversation",
        event: "assigned",
        modelRef: CLEVER,
        thinkingLevel: "medium",
        occurredAt: FEBRUARY,
      },
    ]);
    const restarted = create();
    expect(await restarted.current()).toEqual({ modelRef: CLEVER, thinkingLevel: "medium" });
    expect(await restarted.state()).toEqual({
      modelRef: CLEVER,
      thinkingLevel: "medium",
      since: FEBRUARY,
      exam: {
        questions: 4,
        finishedAt: "2027-01-05T00:00:00.000Z",
        standings: [
          { modelRef: CLEVER, thinkingLevel: "medium", passed: 4, medianMs: 9_000 },
          { modelRef: STEADY, thinkingLevel: "medium", passed: 1, medianMs: 4_000 },
        ],
      },
    });
  });

  it("反向：更聪明的那个月底会超上限，就不选它", async () => {
    const { world, create } = setup();
    world.rounds = [exam("steady", 1), exam("clever", 4)];
    const model = create();
    await model.consider();
    expect((await model.forRun()).modelRef).toBe(STEADY);
  });

  it("反向：聊到一半、旧对话还在缓存里时不换，缓存过期后的下一句才换", async () => {
    const { world, create } = setup();
    const model = create();
    world.rounds = [exam("steady", 4)];
    world.cached = true;
    await model.consider();
    expect(await model.forRun()).toEqual({ modelRef: AUTOMATIC });
    world.cached = false;
    expect((await model.forRun()).modelRef).toBe(STEADY);
  });

  it("歇下来整理完就换；整理的是你自己选的模型那段对话时不动", async () => {
    const { world, create, stored } = setup();
    const model = create();
    world.rounds = [exam("steady", 4)];
    world.cached = true;
    await model.consider();
    expect(await model.afterCompaction(CLEVER)).toBe(false);
    expect(stored).toEqual([]);
    expect(await model.afterCompaction(AUTOMATIC)).toBe(true);
    expect((await model.current()).modelRef).toBe(STEADY);
    expect(await model.afterCompaction(STEADY)).toBe(false);
  });

  it("花费还算不出来、或新题只考了一半时，维持现在这个", async () => {
    const { world, create } = setup();
    world.rounds = [exam("steady", 4)];
    const model = create();
    await model.consider();
    await model.forRun();
    world.spendKnown = false;
    world.rounds = [exam("clever", 4)];
    await model.consider();
    expect((await model.forRun()).modelRef).toBe(STEADY);
    world.spendKnown = true;
    world.usdPerDay[CLEVER] = 1;
    world.rounds.push(
      exam("clever", 4, {
        questionsSha256: "changed",
        recordedAt: "2027-01-20T00:00:00.000Z",
        questions: [{ id: "q0", ok: true, ms: 1, usd: 0 }],
      }),
    );
    await model.consider();
    expect((await model.forRun()).modelRef).toBe(STEADY);
  });

  it("换上的模型被模型商拒绝时，当场退回原来的", async () => {
    const { world, create } = setup();
    world.rounds = [exam("steady", 4)];
    const model = create();
    await model.consider();
    await model.forRun();
    world.unusable.add(STEADY);
    world.cached = true;
    expect(await model.forRun()).toEqual({ modelRef: AUTOMATIC });
  });

  it("成绩读不出来时照样能聊，并报出来", async () => {
    const { world, create, failures } = setup();
    world.rounds = [exam("steady", 4)];
    const model = create();
    Object.defineProperty(world, "rounds", {
      get: () => {
        throw new Error("ROUNDS_UNREADABLE");
      },
    });
    await model.consider();
    expect(await model.forRun()).toEqual({ modelRef: AUTOMATIC });
    expect(failures).toEqual([new Error("ROUNDS_UNREADABLE")]);
  });
});
