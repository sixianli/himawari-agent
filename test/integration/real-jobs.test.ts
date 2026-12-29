import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseEvalRound } from "../../apps/agent-service/src/developer-screens/eval-rounds.ts";
import {
  ProductionRealJobs,
  REAL_JOB_KIND,
} from "../../apps/agent-service/src/production-real-jobs.ts";
import {
  ACCEPTANCE_REPORT_CAPABILITY_REF,
  TRIAL_CHECK_KIND,
  TRIAL_WORK_CAPABILITY_REF,
  TrialCheckError,
} from "../../apps/agent-service/src/production-trial-checks.ts";
import {
  type RealJobRound,
  readRealJobs,
  writeRealJobs,
} from "../../packages/platform-node/src/real-jobs-file.ts";
import { type Play, skillTrialBench, type Turn } from "./skill-trial-bench.fixture.ts";

const directories: string[] = [];
const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});

const COMMIT = "a".repeat(40);
const WEATHER = {
  id: "job-01",
  title: "查天气",
  said: "东京明天要带伞吗",
  needs: ["写了明天的降水概率", "说了要不要带伞"],
  stopAt: "回一段话就行",
};
const TABLE = {
  id: "job-02",
  title: "订位",
  said: "订周五晚上两个人的位子",
  needs: ["选好了店和时间"],
  stopAt: "填好订位表，提交之前",
};
const ROUND: RealJobRound = {
  id: "round-1",
  title: "真事重跑",
  limitMicros: 1_000_000,
  jobs: [WEATHER, TABLE],
};

const ANSWER = "明天降水概率 80%，要带伞";

function player(options: { readonly seen?: Turn[]; readonly booked?: boolean } = {}): Play {
  return async (turn) => {
    options.seen?.push(turn);
    if (turn.report.kind === REAL_JOB_KIND) return ANSWER;
    await turn.use(TRIAL_WORK_CAPABILITY_REF, {});
    await turn.see("web_read", ANSWER);
    const requirements = [...turn.brief.matchAll(/^(\d+)\. (.+)$/gmu)];
    for (const [, number, requirement] of requirements)
      await turn.use(ACCEPTANCE_REPORT_CAPABILITY_REF, {
        requirement: Number(number),
        outcome:
          requirement?.includes("选好了店和时间") && options.booked === false ? "unmet" : "met",
        reason: "对照了一遍",
        evidence: ["降水概率 80%"],
      });
    return "验完了";
  };
}

async function bench(play: Play) {
  const f = await skillTrialBench({ play, directories, closers });
  const file = path.join(f.stateRoot, "evals", "rounds.jsonl");
  const list = { scope: f.scope, protector: f.protector, stateRoot: f.stateRoot };
  const watching = { now: false };
  const failures: string[] = [];
  const progress: unknown[] = [];
  const open = () => {
    const jobs = new ProductionRealJobs({
      ...list,
      trials: f.trials,
      checks: f.checks,
      jobMicros: 1_000_000,
      ownerWatching: () => watching.now,
      liveCommit: async () => COMMIT,
      clock: f.clock,
      pollMs: 5,
      onProgress: (event) => progress.push(event),
      onFailure: (error) => failures.push(error instanceof Error ? error.message : String(error)),
    });
    closers.push(() => jobs.close());
    jobs.wake();
    return jobs;
  };
  const rounds = async () =>
    (await readFile(file, "utf8").catch(() => ""))
      .split("\n")
      .filter(Boolean)
      .map((line) => ({ raw: JSON.parse(line), parsed: parseEvalRound(line) }));
  return {
    ...f,
    open,
    rounds,
    file,
    watching,
    progress,
    failed: failures,
    put: (round: RealJobRound) => writeRealJobs({ ...list, now: f.clock.now() }, round),
    waiting: () => readRealJobs(list),
    started: () => f.query<{ title: string }>("SELECT thread_id AS title FROM trials"),
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 60));

describe("用户以前说过的真事，从头再办一遍", () => {
  it("一件件从原话做起，另一个人验，成绩进评测，清单删掉", async () => {
    const seen: Turn[] = [];
    const f = await bench(player({ seen, booked: false }));
    await f.put(ROUND);
    f.open();
    await f.playUntil(async () => (await f.rounds()).length > 0);
    await settle();
    expect(f.failed).toEqual([]);
    expect(f.failures).toEqual([]);
    expect(seen.map(({ report }) => report.kind)).toEqual([
      REAL_JOB_KIND,
      TRIAL_CHECK_KIND,
      REAL_JOB_KIND,
      TRIAL_CHECK_KIND,
    ]);
    const [round] = await f.rounds();
    expect(round?.parsed).toMatchObject({
      suite: "real-jobs",
      title: "真事重跑",
      commit: COMMIT,
      passed: false,
      questions: [
        { id: "job-01", title: "查天气", ok: true, reason: null, usd: 0.002 },
        { id: "job-02", title: "订位", ok: false, usd: 0.002 },
      ],
    });
    expect(round?.parsed?.questions?.[1]?.reason).toBe("没做到：选好了店和时间（对照了一遍）");
    expect(round?.raw.private).toBe(true);
    expect(await f.waiting()).toBeUndefined();
  });

  it("做的人只看到原话和之前在聊什么，不知道怎样算办成；验的人知道本来就该停在哪", async () => {
    const seen: Turn[] = [];
    const f = await bench(player({ seen }));
    const before = "上一句在说周五和朋友吃寿司";
    await f.put({ ...ROUND, jobs: [{ ...TABLE, before }] });
    f.open();
    await f.playUntil(async () => (await f.rounds()).length > 0);
    const [made, checked] = seen;
    expect(made?.brief).toContain("订周五晚上两个人的位子");
    expect(made?.brief).toContain(before);
    expect(checked?.brief).toContain(before);
    expect(made?.brief).not.toContain("选好了店和时间");
    expect(made?.brief).not.toContain("填好订位表");
    expect(checked?.brief).toContain("选好了店和时间");
    expect(checked?.brief).toContain("填好订位表，提交之前");
    expect((await f.rounds())[0]?.parsed?.passed).toBe(true);
  });

  it("钱用完以后剩下的不再开，写明没跑", async () => {
    const f = await bench(player());
    await f.put({ ...ROUND, limitMicros: 2_000 });
    f.open();
    await f.playUntil(async () => (await f.rounds()).length > 0);
    expect(f.started()).toHaveLength(2);
    expect((await f.rounds())[0]?.parsed?.questions).toMatchObject([
      { id: "job-01", ok: true },
      { id: "job-02", ok: false, reason: "没跑：这一遍的钱用完了", usd: 0 },
    ]);
  });

  it("用户正开着 App 就不开下一件，放下以后接着跑", async () => {
    const f = await bench(player());
    f.watching.now = true;
    await f.put(ROUND);
    f.open();
    await settle();
    expect(f.started()).toEqual([]);
    f.watching.now = false;
    await f.playUntil(async () => (await f.rounds()).length > 0);
    expect(f.started()).toHaveLength(4);
  });

  it("半路重启接着跑，做过的不重做，成绩只记一行", async () => {
    const f = await bench(player());
    await mkdir(path.dirname(f.file), { recursive: true });
    await writeFile(f.file, '{"suite":"older"}');
    await f.put(ROUND);
    const first = f.open();
    await f.playUntil(async () => f.started().length === 2);
    await first.close();
    f.open();
    await f.playUntil(async () => (await f.rounds()).length > 1);
    expect(f.started()).toHaveLength(4);
    await expect.poll(() => f.waiting()).toBeUndefined();
    await f.put(ROUND);
    await expect.poll(() => f.waiting()).toBeUndefined();
    expect(await f.rounds()).toHaveLength(2);
    expect(f.started()).toHaveLength(4);
  });

  it("没有清单就什么都不做", async () => {
    const f = await bench(player());
    f.open();
    await settle();
    expect(f.started()).toEqual([]);
    expect(await f.rounds()).toEqual([]);
    expect(f.failed).toEqual([]);
  });

  it("还有一份没跑完时不收新的", async () => {
    const f = await bench(player());
    await f.put(ROUND);
    expect(await f.waiting()).toEqual(ROUND);
    await expect(f.put({ ...ROUND, id: "round-2" })).rejects.toMatchObject({
      code: "REAL_JOBS_WAITING",
    });
    expect((await f.waiting())?.id).toBe("round-1");
  });

  const quoting = async (seen: string, evidence: readonly string[]) => {
    const refused: string[] = [];
    const f = await bench(async (turn) => {
      if (turn.report.kind === REAL_JOB_KIND) return ANSWER;
      await turn.see("web_read", seen);
      await turn
        .use(ACCEPTANCE_REPORT_CAPABILITY_REF, {
          requirement: 1,
          outcome: "met",
          reason: "对照了一遍",
          evidence,
        })
        .catch((error: unknown) => {
          if (!(error instanceof TrialCheckError)) throw error;
          refused.push(error.note);
        });
      return "验完了";
    });
    await f.put({ ...ROUND, jobs: [TABLE] });
    f.open();
    await f.playUntil(async () => (await f.rounds()).length > 0);
    expect(f.failures).toEqual([]);
    return { refused, ok: (await f.rounds())[0]?.parsed?.questions?.[0]?.ok };
  };
  const PAGE = JSON.stringify({ page: { text: '店名 "寿司 田"\n周五 19:00 有位' } });

  it("工具结果是 JSON 时，照看到的字摘的带引号、跨行的原话也收", async () => {
    expect(await quoting(PAGE, ['店名 "寿司 田"\n周五 19:00 有位'])).toEqual({
      refused: [],
      ok: true,
    });
  });

  it("反向：结果里没有的话不收，并说清是哪一段", async () => {
    const { refused, ok } = await quoting(PAGE, ["周五 19:00 有位", "周五 20:00 有位"]);
    expect(ok).toBe(false);
    expect(refused).toHaveLength(1);
    expect(refused[0]).toMatch(/下面几段在你这次的工具结果里找不到[^\n]*\n周五 20:00 有位$/u);
    expect(refused[0]).not.toContain("周五 19:00 有位");
  });
});
