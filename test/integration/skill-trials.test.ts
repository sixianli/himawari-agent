import { rm } from "node:fs/promises";
import { afterEach, describe, expect, it } from "vitest";
import { ProductionSkillControl } from "../../apps/agent-service/src/production-skill-control.ts";
import { skillTrialReport } from "../../apps/agent-service/src/production-skill-trial-reports.ts";
import { SKILL_TRIAL_KIND } from "../../apps/agent-service/src/production-skill-trials.ts";
import {
  ACCEPTANCE_REPORT_CAPABILITY_REF,
  TRIAL_CHECK_KIND,
  TRIAL_WORK_CAPABILITY_REF,
} from "../../apps/agent-service/src/production-trial-checks.ts";
import {
  SKILL_CHOICE_CAPABILITY_REF,
  SKILL_DESCRIPTION_CAPABILITY_REF,
} from "../../apps/agent-service/src/skill-reading-test.ts";
import { carryOut } from "../fixtures/undo-plan.ts";
import {
  DATES,
  PLAN,
  type Play,
  SKILL,
  skillTrialBench,
  TOTAL,
  type Turn,
} from "./skill-trial-bench.fixture.ts";

const directories: string[] = [];
const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});

const text = (turn: Turn) =>
  turn.skill?.map(({ bytes }) => new TextDecoder().decode(bytes)).join("\n") ?? "";
const dated = (turn: Turn) => text(turn).includes("2026/12/22");

async function make(turn: Turn, good: boolean) {
  turn.write("expenses.md", good ? "2026/12/01 10 元\n合计 10 元" : "12 月 1 日 10 元\n合计 10 元");
  return "表在 expenses.md";
}

async function check(turn: Turn, made: string) {
  await turn.use(TRIAL_WORK_CAPABILITY_REF, {});
  await turn.see("read", made);
  const lines = turn.brief.split("\n");
  const numbered = (requirement: string) =>
    Number(lines.find((line) => line.endsWith(requirement))?.split(".")[0]);
  await turn.use(ACCEPTANCE_REPORT_CAPABILITY_REF, {
    requirement: numbered(DATES),
    outcome: made.includes("2026/12/01") ? "met" : "unmet",
    reason: "看了第一行的日期",
    evidence: [made.split("\n")[0]],
  });
  await turn.use(ACCEPTANCE_REPORT_CAPABILITY_REF, {
    requirement: numbered(TOTAL),
    outcome: "met",
    reason: "最后一行有合计",
    evidence: ["合计 10 元"],
  });
  return "验完了";
}

async function choose(turn: Turn, reads: (saying: string) => boolean) {
  const sayings = [...turn.brief.matchAll(/^(\d+)\. (.+)$/gmu)];
  await turn.use(SKILL_CHOICE_CAPABILITY_REF, {
    choices: sayings.map(([, number, saying]) => ({
      number: Number(number),
      skill: reads(saying ?? "") ? SKILL : null,
    })),
  });
  return "选好了";
}

const wanted = (saying: string) => saying === "帮我报销" || saying === "整理这几张发票";

function player(options: {
  readonly good?: (turn: Turn) => boolean;
  readonly reads?: (saying: string, turn: Turn) => boolean;
  readonly seen?: Turn[];
  readonly verify?: boolean;
}): Play {
  return async (turn) => {
    options.seen?.push(turn);
    if (turn.report.kind === SKILL_TRIAL_KIND) return make(turn, (options.good ?? dated)(turn));
    if (turn.report.kind === TRIAL_CHECK_KIND && options.verify === false) return "没条件验";
    if (turn.report.kind === TRIAL_CHECK_KIND) return check(turn, turn.read("expenses.md"));
    if (turn.report.subject.version.startsWith("write:")) {
      await turn.use(SKILL_DESCRIPTION_CAPABILITY_REF, { description: "报销、整理发票时用" });
      return "写好了";
    }
    return choose(turn, (saying) => (options.reads ?? wanted)(saying, turn));
  };
}

const bench = (play: Play, dailyMicros?: number) =>
  skillTrialBench({ play, directories, closers, ...(dailyMicros ? { dailyMicros } : {}) });

describe("技能试跑：做、验、比、会不会被读到、存下", () => {
  it("自己写的技能：带着它比不带好、该读时读得到，就存下来并记进做过的事；做的人看不到检查项", async () => {
    const seen: Turn[] = [];
    const f = await bench(player({ seen }));
    const trial = await f.propose();
    await f.playUntil(async () => (await f.stateOf(trial.id)) !== "running");
    expect(f.failures).toEqual([]);
    expect(await f.stateOf(trial.id)).toBe("better");
    const listing = await f.book.find(SKILL);
    expect(listing).toMatchObject({ version: 1, enabled: true, origin: "owner" });
    expect(
      f.query("SELECT tool, state, undo FROM action_ledger WHERE tool = 'skill_write'"),
    ).toEqual([{ tool: "skill_write", state: "done", undo: "program" }]);
    expect([f.reports, f.asked]).toEqual([[], []]);
    expect(f.noticed).toHaveLength(1);
    expect(await f.resultOf(trial.id)).toMatchObject({
      verdict: "better",
      reading: { passes: true, rewritten: 0 },
    });
    const [saved] = await f.book.versions(listing?.skill?.id ?? "");
    if (!saved) throw new Error("not saved");
    const version = { ...saved, name: SKILL };
    expect(await f.skillTrials.shown(version)).toEqual({
      state: "better",
      checks: [
        { text: DATES, candidate: 2, baseline: 0, tasks: 2 },
        { text: TOTAL, candidate: 2, baseline: 2, tasks: 2 },
      ],
    });
    const [task] = await f.skillTrials.made(version);
    expect(task).toMatchObject({
      objective: PLAN.tasks[0]?.objective,
      candidate: {
        conclusion: "表在 expenses.md",
        files: [{ path: "expenses.md", text: "2026/12/01 10 元\n合计 10 元" }],
        checks: [{ text: DATES, outcome: "passed", reason: "看了第一行的日期" }, { text: TOTAL }],
      },
      baseline: { checks: [{ text: DATES, outcome: "failed" }, { text: TOTAL }] },
    });
    expect(await f.skillTrials.shown({ ...version, toolCallId: "other" })).toBeNull();
    const makers = seen.filter(({ report }) => report.kind === SKILL_TRIAL_KIND);
    expect(makers.length).toBeGreaterThanOrEqual(4);
    for (const { brief } of makers) {
      expect(brief).not.toContain(DATES);
      expect(brief).not.toContain("日期要写成");
    }
    for (const turn of seen.filter(({ report }) => report.kind === TRIAL_CHECK_KIND)) {
      expect(turn.brief).toContain(DATES);
      expect(turn.skill).toBeNull();
    }
  });

  it("反向：带不带都做对，技能多余，不存", async () => {
    const f = await bench(player({ good: () => true }));
    const trial = await f.propose();
    await f.playUntil(async () => (await f.stateOf(trial.id)) !== "running");
    expect(await f.stateOf(trial.id)).toBe("not_needed");
    expect(f.noticed).toEqual([]);
    expect(await f.book.find(SKILL)).toBeUndefined();
    expect(f.query("SELECT tool FROM action_ledger WHERE tool = 'skill_write'")).toEqual([]);
  });

  it("反向：带着它也没做对，不存", async () => {
    const f = await bench(player({ good: () => false }));
    const trial = await f.propose();
    await f.playUntil(async () => (await f.stateOf(trial.id)) !== "running");
    expect(await f.stateOf(trial.id)).toBe("not_better");
    expect(await f.book.find(SKILL)).toBeUndefined();
  });

  it("该读时没读到：重写简介后读得到，存的是新简介", async () => {
    const f = await bench(
      player({
        reads: (saying, turn) => wanted(saying) && text(turn).includes("报销、整理发票时用"),
      }),
    );
    const trial = await f.propose({ description: "处理材料" });
    await f.playUntil(async () => (await f.stateOf(trial.id)) !== "running");
    expect(f.failures).toEqual([]);
    expect(await f.stateOf(trial.id)).toBe("better");
    expect((await f.book.find(SKILL))?.description).toBe("报销、整理发票时用");
    expect((await f.resultOf(trial.id))?.reading).toMatchObject({ passes: true, rewritten: 1 });
  });

  it("反向：重写两次还是读不到，不存，写明是读不到", async () => {
    const f = await bench(player({ reads: () => false }));
    const trial = await f.propose();
    await f.playUntil(async () => (await f.stateOf(trial.id)) !== "running");
    expect(await f.stateOf(trial.id)).toBe("not_read");
    expect(await f.book.find(SKILL)).toBeUndefined();
    expect((await f.resultOf(trial.id))?.reading).toMatchObject({ passes: false, rewritten: 2 });
  });

  it("用户让存的已经存下：试完只报结果，不再存一版，也不改简介", async () => {
    const f = await bench(player({ good: () => false }));
    const trial = await f.propose({ source: "owner_asked" });
    await f.playUntil(async () => (await f.stateOf(trial.id)) !== "running");
    expect(await f.stateOf(trial.id)).toBe("not_better");
    expect(await f.book.find(SKILL)).toMatchObject({ version: 1, enabled: true });
    expect(f.reports).toHaveLength(1);
  });

  it("试的时候用户自己改了这个技能：不拿旧稿盖掉", async () => {
    const f = await bench(player({}));
    const trial = await f.propose();
    await f.step();
    await f.propose({ key: "mine", source: "owner_asked", body: "用户自己写的" });
    await f.playUntil(async () => (await f.stateOf(trial.id)) !== "running");
    expect(await f.stateOf(trial.id)).toBe("stopped");
    const listing = await f.book.find(SKILL);
    expect(listing?.version).toBe(1);
  });

  it("自己写的没能验成：不存，发卡片给用户看全文；同意了才存，再点一次不会存两版", async () => {
    const f = await bench(player({ verify: false }));
    const trial = await f.propose();
    await f.playUntil(async () => (await f.stateOf(trial.id)) !== "running");
    expect(await f.stateOf(trial.id)).toBe("undecided");
    expect(await f.book.find(SKILL)).toBeUndefined();
    expect(f.asked.map(({ title, files }) => [title, files.length])).toEqual([["做报销表", 1]]);
    expect(await f.skillTrials.approved(trial.id)).toBe(true);
    expect(await f.skillTrials.approved(trial.id)).toBe(true);
    expect(await f.book.find(SKILL)).toMatchObject({ version: 1, enabled: true });
    expect(await f.skillTrials.kept(trial.id)).toMatchObject({
      skill: SKILL,
      before: null,
      after: { version: 1, enabled: true },
    });
  });

  it("反向：试过没有更好的，点同意也存不进来", async () => {
    const f = await bench(player({ good: () => false }));
    const trial = await f.propose();
    await f.playUntil(async () => (await f.stateOf(trial.id)) !== "running");
    expect(f.asked).toEqual([]);
    expect(await f.skillTrials.approved(trial.id)).toBe(false);
    expect(await f.book.find(SKILL)).toBeUndefined();
  });

  it("改已有的技能：拿旧版当对照，以前攒下的题一起重做；改坏一条就不换", async () => {
    const seen: Turn[] = [];
    const f = await bench(player({ seen }));
    const first = await f.propose();
    await f.playUntil(async () => (await f.stateOf(first.id)) !== "running");
    expect(await f.stateOf(first.id)).toBe("better");
    seen.length = 0;
    const second = await f.propose({ key: "second", body: "日期怎么写都行。" });
    await f.playUntil(async () => (await f.stateOf(second.id)) !== "running");
    expect(["not_better", "not_needed"]).toContain(await f.stateOf(second.id));
    expect((await f.book.find(SKILL))?.version).toBe(1);
    const old = seen.find(({ report }) => report.subject.version.startsWith("baseline:"));
    expect(old && dated(old)).toBe(true);
  });

  it("用户让存的，试到一半用户停用了：不再试，也不来报结果", async () => {
    const f = await bench(player({}));
    const trial = await f.propose({ source: "owner_asked" });
    await f.step();
    const listing = await f.book.find(SKILL);
    if (!listing) throw new Error("not saved");
    await f.book.set({ listing, currentVersion: 1, enabled: false, now: f.clock.now() });
    await f.playUntil(async () => (await f.stateOf(trial.id)) !== "running");
    expect(await f.stateOf(trial.id)).toBe("stopped");
    expect(f.reports).toEqual([]);
  });

  it("用户删了那几轮、试跑整条跟着删掉：正在试的不再存也不报错，试完的只是看不到试跑", async () => {
    const f = await bench(player({}));
    const kept = await f.propose();
    await f.playUntil(async () => (await f.stateOf(kept.id)) !== "running");
    const [version] = await f.book.savedInRuns([kept.runId]);
    if (!version) throw new Error("not saved");
    const saved = { name: SKILL, runId: version.runId, toolCallId: version.toolCallId };
    expect(await f.skillTrials.shown(saved)).toMatchObject({ state: "better" });
    const running = await f.propose({ key: "second", body: "日期写成 2026/12/22，再加合计。" });
    await f.playUntil(async () => {
      const [made] = await f.trials.listBySubject(SKILL_TRIAL_KIND, running.id);
      if (made) f.change("DELETE FROM skill_trials");
      return made !== undefined;
    });
    for (let round = 0; round < 6; round += 1) await f.step();
    expect(f.failures).toEqual([]);
    expect(await f.book.find(SKILL)).toMatchObject({ version: 1, enabled: true });
    expect(await f.skillTrials.shown(saved)).toBeNull();
    expect(await f.skillTrials.made(saved)).toEqual([]);
    expect(await f.skillTrials.approved(running.id)).toBe(false);
  });

  it("技能页点开试跑：两份做出来的东西和各自的检查都在；没有试跑记录的是空的，没有的技能读不到", async () => {
    const f = await bench(player({}));
    const trial = await f.propose();
    await f.playUntil(async () => (await f.stateOf(trial.id)) !== "running");
    const control = new ProductionSkillControl({
      book: f.book,
      clock: f.clock,
      trials: f.skillTrials,
      fileDiff: { maximumBytes: 65_536, timeoutMilliseconds: 1000 },
      imports: f.imports,
    });
    const read = (name: string) =>
      control.query({ type: "skills.trial.read", payload: { name } } as never);
    expect(await read(SKILL)).toMatchObject({
      kind: "snapshot",
      type: "skills.trial.snapshot",
      payload: {
        name: SKILL,
        tasks: PLAN.tasks.map(({ objective }) => ({
          objective,
          candidate: {
            files: [{ path: "expenses.md", text: "2026/12/01 10 元\n合计 10 元" }],
            checks: [{ text: DATES, outcome: "passed" }, { text: TOTAL }],
          },
          baseline: { checks: [{ text: DATES, outcome: "failed" }, { text: TOTAL }] },
        })),
      },
    });
    f.change("DELETE FROM skill_trials");
    expect((await read(SKILL)).payload).toMatchObject({ name: SKILL, tasks: [] });
    await expect(read("no-such-skill")).rejects.toThrow("SKILL_NOT_FOUND");
  });

  it("当天试跑的钱用完：今天不再开新的，第二天接着试完", async () => {
    const f = await bench(player({ good: () => true }), 1_000_500);
    const trial = await f.propose();
    await f.playUntil(async () => {
      const [made] = await f.trials.listBySubject(SKILL_TRIAL_KIND, trial.id);
      return made?.settledAt !== null && made !== undefined;
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    const [made] = await f.trials.listBySubject(SKILL_TRIAL_KIND, trial.id);
    expect(await f.checks.of(made?.trial ?? "")).toBeUndefined();
    f.setNow("2026-12-22T16:00:00.000Z");
    f.skillTrials.wake();
    await f.playUntil(async () => (await f.checks.of(made?.trial ?? ""))?.settledAt !== undefined);
    f.setNow("2026-12-23T16:00:00.000Z");
    f.skillTrials.wake();
    await f.playUntil(async () => (await f.stateOf(trial.id)) !== "running");
    expect(await f.stateOf(trial.id)).toBe("not_needed");
    expect(f.failures).toEqual([]);
  });
});

describe("写技能的工具：自己总结的先试再存", () => {
  const ASKED = "把三张发票整理成报销表，日期要写成 2026/12/22，最后要有合计。";
  const proposal = {
    action: "propose",
    name: SKILL,
    title: "做报销表",
    description: "把发票整理成报销表时用",
    body: "日期写成 2026/12/22。",
    quotes: [ASKED],
    reason: "纠正过日期",
    trial: PLAN,
  };

  it("没读过外来内容：不发卡片、当场不存，试过更好才存；撤回以后不再读到", async () => {
    const f = await bench(player({}));
    const runId = await f.ownerRun(ASKED);
    const output = await f.skillWrite(runId, "call:propose", proposal);
    expect(output).toMatchObject({ skill: SKILL, trial: expect.any(String) });
    expect(output).not.toHaveProperty("after");
    expect(f.cards).toMatchObject([{ askFor: null, saves: false }]);
    expect(await f.book.find(SKILL)).toBeUndefined();
    expect(await carryOut(f.writer.planUndo(output))).toBe("gone");
    expect(await f.skillWrite(runId, "call:propose", proposal)).toEqual(output);
    const trial = String(output["trial"]);
    await f.playUntil(async () => (await f.stateOf(trial)) !== "running");
    expect(f.failures).toEqual([]);
    const listing = await f.book.find(SKILL);
    expect(listing).toMatchObject({ version: 1, enabled: true });
    const [version] = await f.book.versions(listing?.skill?.id ?? "");
    expect(version).toMatchObject({ source: "self_proposed", runId, toolCallId: "call:propose" });
    expect(await carryOut(f.writer.planUndo(output))).toBe("undone");
    expect(await f.book.find(SKILL)).toMatchObject({ enabled: false });
    expect(await carryOut(f.writer.planUndo(output))).toBe("changed");
  });

  it("读过外来内容：试之前就要先问，问的是全文", async () => {
    const f = await bench(player({}));
    const runId = await f.ownerRun(ASKED);
    await f.externalContent.mark(runId as never, "web_fetch");
    await f.skillWrite(runId, "call:outside", proposal);
    expect(f.cards[0]?.askFor).toEqual(expect.any(String));
    expect(f.cards[0]?.body).toContain("不是你让它存的");
    expect(f.cards[0]?.body).toContain("日期写成 2026/12/22。");
  });

  it("用户开口要的：当场存好能用，同时排进去试，试完来报一次结果", async () => {
    const f = await bench(player({}));
    const runId = await f.ownerRun(ASKED);
    const output = await f.skillWrite(runId, "call:create", { ...proposal, action: "create" });
    expect(output).toMatchObject({
      before: null,
      after: { version: 1, enabled: true },
      trial: expect.any(String),
    });
    expect(await f.book.find(SKILL)).toMatchObject({ version: 1, enabled: true });
    const trial = String(output["trial"]);
    await f.playUntil(async () => (await f.stateOf(trial)) !== "running");
    expect(f.reports.map((outcomes) => skillTrialReport(outcomes))).toEqual([
      expect.stringContaining(`- ${DATES}：带着它 2/2，不带它 0/2`),
    ]);
  });

  it("反向：检查项引的不是用户说过的话、trial 和 untried 都没写或都写了，一律不收", async () => {
    const f = await bench(player({}));
    const runId = await f.ownerRun(ASKED);
    const invented = {
      ...PLAN,
      checks: [{ text: "写得好看", quote: "一定要写得好看" }],
    };
    await expect(
      f.skillWrite(runId, "call:1", { ...proposal, trial: invented }),
    ).rejects.toMatchObject({ code: "SKILL_QUOTE_NOT_FOUND" });
    const bare = Object.fromEntries(Object.entries(proposal).filter(([name]) => name !== "trial"));
    await expect(f.skillWrite(runId, "call:2", bare)).rejects.toMatchObject({
      code: "SKILL_WRITE_INVALID",
    });
    await expect(
      f.skillWrite(runId, "call:3", { ...proposal, untried: "没法试" }),
    ).rejects.toMatchObject({ code: "SKILL_WRITE_INVALID" });
    expect(f.cards).toEqual([]);
  });

  it("反向：带的脚本语法就不对，退回去改，不试也不存；改对了照常去试", async () => {
    const f = await bench(player({}));
    const runId = await f.ownerRun(ASKED);
    const withScript = (content: string) => ({
      ...proposal,
      files: [{ path: "scripts/total.py", content }],
    });
    await expect(f.skillWrite(runId, "call:1", withScript("print(sum("))).rejects.toMatchObject({
      code: "SKILL_WRITE_INVALID",
      note: expect.stringContaining("scripts/total.py 1:"),
    });
    expect(f.query("SELECT id FROM skill_trials")).toEqual([]);
    expect(f.cards).toEqual([]);
    expect(await f.skillWrite(runId, "call:2", withScript("print(sum([1]))"))).toMatchObject({
      trial: expect.any(String),
    });
  });
});
