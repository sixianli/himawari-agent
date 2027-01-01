import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";
import {
  BUDGETS_FILE,
  checkedTargets,
  collect,
  crowding,
  DEPLOY_JOB,
  dueForEvaluation,
  emptyTargets,
  evaluate,
  INSTALLABLE_JOB,
  iphoneResults,
  loadSlice,
  macWaits,
  packageResults,
  report,
  seriesOf,
  settleDay,
  settleWeek,
  slowestJob,
  slowestPullJob,
  TARGETS_BRANCH,
  trimmed,
  UPLOAD_JOB,
} from "../../scripts/ci/ci-targets.mjs";
import { armRunnerLabel, macRunnerLabel, repositoryRoot } from "../../scripts/ci/contracts.mjs";
import { gitIn } from "../../scripts/ci/main-iphone.mjs";
import { createStateStore } from "../../scripts/ci/main-iphone-state.mjs";
import { DEPLOY_STEP } from "../../scripts/delivery-mode/deploy-brake.mjs";

const { weekly } = JSON.parse(readFileSync(path.join(repositoryRoot, BUDGETS_FILE), "utf8"));
const now = Date.parse("2026-12-29T00:00:00Z");
const ago = (minutes) => new Date(now - minutes * 60_000).toISOString();
const DAY = 24 * 60;
const made = [];
afterEach(() => {
  for (const directory of made.splice(0)) rmSync(directory, { recursive: true, force: true });
});
const scratch = () => {
  const directory = mkdtempSync(path.join(tmpdir(), "ci-targets-test-"));
  made.push(directory);
  return directory;
};

function repository() {
  const directory = scratch();
  const git = (...args) =>
    execFileSync("git", args, {
      cwd: directory,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  git("init", "--quiet", "-b", "main");
  git("config", "user.name", "t");
  git("config", "user.email", "t@example.com");
  const commit = (files) => {
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(directory, file)), { recursive: true });
      writeFileSync(path.join(directory, file), text);
    }
    git("add", "-A");
    git("commit", "--quiet", "-m", "change");
    return git("rev-parse", "HEAD");
  };
  commit({ "clients/apple/App/Page.swift": "1\n", "scripts/a.mjs": "1\n", "docs/a.md": "1\n" });
  const pull = (number, ...steps) => {
    git("checkout", "--quiet", "-b", `pr-${number}`, "main");
    const commits = steps.map(commit);
    git("checkout", "--quiet", "main");
    git("merge", "--quiet", "--no-ff", "-m", `Merge pull request #${number}`, `pr-${number}`);
    return { commits, merge: git("rev-parse", "HEAD") };
  };
  return { directory, git, commit, pull };
}

let nextJob = 1;
const job = (name, conclusion, startedAt, completedAt, more = {}) => ({
  id: nextJob++,
  run_id: 1,
  run_attempt: 1,
  name,
  status: "completed",
  conclusion,
  runner_id: 7,
  started_at: startedAt,
  completed_at: completedAt,
  ...more,
});

function github({ runs, pulls }) {
  const asked = [];
  return {
    asked,
    allRuns: async (from, to) => {
      asked.push(`all ${new Date(from).toISOString()} ${new Date(to).toISOString()}`);
      return Object.values(runs)
        .flat()
        .map((run) => ({ updated_at: ago(0), ...run }));
    },
    runs: async (workflow, query) => {
      asked.push(`${workflow}${query}`);
      return (runs[workflow] ?? []).map((run) => ({ status: "completed", run_attempt: 1, ...run }));
    },
    jobs: async (id) => {
      asked.push(`jobs ${id}`);
      return Object.values(runs)
        .flat()
        .find((run) => run.id === id).jobs;
    },
    mergedSince: async () => pulls,
    timeline: async (number) => pulls.find((pull) => pull.number === number).events,
  };
}

describe("每天收数据", () => {
  it("准备合并从第一次标成准备合并算起；上线要等包含它的那次真的上线；iPhone 红按 PR 后来有没有改 App 判断", async () => {
    const { directory, pull } = repository();
    const app = pull(
      1,
      { "clients/apple/App/Page.swift": "2\n" },
      { "scripts/a.mjs": "2\n", "docs/a.md": "2\n" },
      { "clients/apple/App/Page.swift": "3\n" },
    );
    const server = pull(2, { "scripts/a.mjs": "3\n" });
    const deployed = [{ name: DEPLOY_STEP, conclusion: "success" }];
    const braked = [{ name: DEPLOY_STEP, conclusion: "skipped" }];
    const api = github({
      runs: {
        "apple.yml": [
          {
            id: 11,
            head_sha: app.commits[0],
            jobs: [job("apple/iphone", "failure", ago(300), ago(280))],
          },
          {
            id: 12,
            head_sha: app.commits[2],
            jobs: [
              job("apple/iphone", "failure", ago(200), ago(190)),
              job("apple/iphone", "success", ago(180), ago(160), { run_attempt: 2 }),
            ],
          },
          {
            id: 13,
            head_sha: "f".repeat(40),
            jobs: [job("apple/iphone", "failure", ago(9), ago(8))],
          },
          { id: 14, head_sha: app.commits[1], conclusion: "skipped", jobs: [] },
        ],
        "deploy-production.yml": [
          {
            id: 21,
            head_sha: server.merge,
            jobs: [job(DEPLOY_JOB, "success", ago(70), ago(69), { steps: braked })],
          },
          {
            id: 22,
            head_sha: app.merge,
            jobs: [job(DEPLOY_JOB, "success", ago(68), ago(60), { steps: deployed })],
          },
          {
            id: 23,
            head_sha: server.merge,
            jobs: [job(DEPLOY_JOB, "success", ago(58), ago(50), { steps: deployed })],
          },
        ],
      },
      pulls: [
        {
          number: 1,
          created_at: ago(500),
          merged_at: ago(90),
          merge_commit_sha: app.merge,
          head: { sha: app.commits.at(-1) },
          events: [
            { event: "ready_for_review", created_at: ago(210) },
            { event: "convert_to_draft", created_at: ago(200) },
            { event: "ready_for_review", created_at: ago(150) },
          ],
        },
        {
          number: 2,
          created_at: ago(120),
          merged_at: ago(80),
          merge_commit_sha: server.merge,
          head: { sha: server.commits.at(-1) },
          events: [{ event: "labeled", created_at: ago(119), label: { name: "merge-queue" } }],
        },
      ],
    });
    const options = {
      now,
      api,
      git: gitIn(directory),
      isInput: () => true,
      ordinaryJobsAtMost: 15,
      limitMinutes: 12,
    };
    const state = await collect({ state: emptyTargets(now), ...options });
    expect(state.pulls.map(({ number, iphone }) => [number, iphone])).toEqual([
      [
        1,
        [
          { red: true, unrelated: false },
          { red: true, unrelated: true },
          { red: false, unrelated: false },
        ],
      ],
      [2, []],
    ]);
    const series = seriesOf(state);
    const values = (name) => series[name].map((entry) => entry.value);
    expect(values("appMerge")).toEqual([120]);
    expect(values("otherMerge")).toEqual([40]);
    expect(values("otherDeploy")).toEqual([70]);
    expect(values("iphoneUnrelatedRed")).toEqual([0, 1, 0]);
    expect(api.asked[0]).toContain("apple.yml&event=pull_request&created=>=2026-12-27T00:00:00Z");
    const jobLists = api.asked.filter((what) => what.startsWith("jobs"));
    expect(jobLists.sort(), "一个作业都没跑的运行不读，同一个运行也不读两遍").toEqual(
      [11, 12, 13, 21, 22, 23].map((id) => `jobs ${id}`),
    );

    api.asked.length = 0;
    const again = await collect({ state, ...options });
    expect(again.pulls).toEqual(state.pulls);
    expect(again.iphone).toEqual(state.iphone);
    expect(again.load).toEqual(state.load);
    expect(api.asked.filter((what) => /^(?:jobs|all)/u.test(what))).toEqual([]);

    api.asked.length = 0;
    await collect({ state: emptyTargets(now), ...options, rehearsal: true });
    expect(
      api.asked.filter((what) => !what.startsWith("jobs")),
      "分支上试跑用的是全仓库共用的那份次数，只看最近 3 小时，不扫全部运行",
    ).toEqual(
      [
        "apple.yml&event=pull_request",
        "ci.yml&event=workflow_dispatch",
        "ci.yml&event=pull_request",
        "deploy-production.yml",
        "testflight.yml",
      ].map((source) => `${source}&created=>=2026-12-28T21:00:00Z`),
    );
  });

  it("跟着别的 PR 一起进 main 的，按它自己的提交算；检出代码以后才合入的留到下一天", async () => {
    const { directory, git, commit, pull } = repository();
    const before = pull(5, { "scripts/a.mjs": "5\n" });
    git("checkout", "--quiet", "-b", "carried", "main");
    const red = commit({ "clients/apple/App/Page.swift": "4\n" });
    const fixed = commit({ "clients/apple/App/Page.swift": "5\n" });
    git("checkout", "--quiet", "-b", "carrier", "main");
    commit({ "docs/a.md": "6\n" });
    git("merge", "--quiet", "--no-ff", "-m", "Merge carried", "carried");
    const inside = git("rev-parse", "HEAD");
    const last = commit({ "scripts/a.mjs": "6\n" });
    git("checkout", "--quiet", "main");
    git("merge", "--quiet", "--no-ff", "-m", "Merge pull request #7", "carrier");
    const landed = git("rev-parse", "HEAD");
    git("checkout", "--quiet", "-b", "later", "main");
    const later = commit({ "scripts/a.mjs": "7\n" });
    git("checkout", "--quiet", "main");
    const merged = (number, head, merge_commit_sha) => ({
      number,
      created_at: ago(50),
      merged_at: ago(10),
      merge_commit_sha,
      head: { sha: head },
      events: [],
    });
    const check = (id, head_sha, conclusion) => ({
      id,
      head_sha,
      jobs: [job("apple/iphone", conclusion, ago(40), ago(30))],
    });
    const state = await collect({
      state: emptyTargets(now),
      now,
      git: gitIn(directory),
      isInput: () => true,
      ordinaryJobsAtMost: 15,
      api: github({
        runs: {
          "apple.yml": [
            check(31, red, "failure"),
            check(32, fixed, "success"),
            check(33, last, "success"),
          ],
        },
        pulls: [
          merged(5, before.commits.at(-1), before.merge),
          merged(6, fixed, fixed),
          merged(7, last, landed),
          merged(8, fixed, inside),
          merged(9, later, "e".repeat(40)),
          merged(10, "d".repeat(40), "c".repeat(40)),
        ],
      }),
    });
    expect(state.pulls.map(({ number, merge }) => [number, merge])).toEqual([
      [5, before.merge],
      [6, landed],
      [7, landed],
      [8, landed],
    ]);
    expect(state.pulls.map(({ iphone }) => iphone.map(({ red: isRed }) => isRed))).toEqual([
      [],
      [true, false],
      [true, false, false],
      [true, false],
    ]);
  });

  it("等 Mac 从第一次排队算到真的拿到机器，中间没分到又放回去的也算在里面；拿到以后再重跑重新算", () => {
    const mac = (attempt, created, started, more = {}) =>
      job("apple/iphone", "success", started, started, {
        run_attempt: attempt,
        created_at: created,
        ...more,
      });
    const lost = { conclusion: "cancelled", runner_id: 0 };
    const waits = (jobs) => macWaits({}, jobs).map(({ at, minutes }) => [at, minutes]);
    expect(
      waits([
        mac(1, ago(100), ago(80), lost),
        mac(2, ago(79), ago(50), lost),
        mac(3, ago(49), ago(40)),
        mac(4, ago(20), ago(15), { conclusion: "failure" }),
      ]),
    ).toEqual([
      [ago(40), 60],
      [ago(15), 5],
    ]);
    expect(waits([mac(1, ago(100), ago(80), lost)])).toEqual([]);
    expect(waits([mac(1, ago(9), ago(9), { conclusion: "skipped", runner_id: 0 })])).toEqual([]);
  });

  it("[I-261225-ci0o] 每趟合并候选记最慢的那个作业：跑满时限被掐的算，跟着别人的红一起被取消的不算；不是候选的运行不看", () => {
    const candidate = { head_branch: "mq/51621038662-1", conclusion: "failure" };
    const jobs = [
      job("tests / integration-1", "failure", ago(30), ago(16.4)),
      job("tests / integration-2", "success", ago(30), ago(20)),
      job("ci/static", "cancelled", ago(40), ago(5)),
      job("ci/skipped", "skipped", ago(50), ago(1)),
      job("ci/no-machine", "failure", ago(60), ago(1), { runner_id: 0 }),
    ];
    const named = (run) => slowestJob(run, jobs).map(({ name, minutes }) => [name, minutes]);
    expect(named(candidate)).toEqual([["tests / integration-1", expect.closeTo(13.6)]]);
    expect(named({ ...candidate, conclusion: "cancelled" })).toEqual([]);
    expect(named({ ...candidate, head_branch: "claude/try-it" })).toEqual([]);
  });

  it("[I-261225-ci0o] PR 每轮也记最慢的那个作业：到时限被掐的算；新提交顶掉的那一轮没跑完，不算", () => {
    const named = (...jobs) =>
      slowestPullJob(12)({}, jobs).map(({ name, minutes }) => [name, minutes]);
    const fast = job("static", "success", ago(30), ago(22));
    expect(named(fast, job("tooling", "cancelled", ago(30), ago(17.9)))).toEqual([
      ["tooling", expect.closeTo(12.1)],
    ]);
    expect(named(fast, job("tooling", "cancelled", ago(30), ago(19)))).toEqual([]);
    expect(named(fast, job("tooling", "failure", ago(30), ago(19)))).toEqual([["tooling", 11]]);
    expect(named(job("tooling", "skipped", ago(30), ago(30), { runner_id: 0 }))).toEqual([]);
  });

  it("只数有作业在等 Mac 的那些分钟，其中普通作业多过上限的占多少", () => {
    const on = (label, created, started, completed, more = {}) =>
      job("x", "success", started, completed, { created_at: created, labels: [label], ...more });
    const linux = (count, started, completed) =>
      Array.from({ length: count }, (_, index) =>
        on(armRunnerLabel, ago(200), started, completed, { runner_id: 100 + index }),
      );
    const jobs = [
      on(macRunnerLabel, ago(60), ago(30), ago(10)),
      ...linux(2, ago(90), ago(50)),
      ...linux(1, ago(70), ago(40)),
    ];
    const window = [now - 100 * 60_000, now];
    expect(crowding(jobs, ...window, 2)).toEqual({ waiting: 30, crowded: 10 });
    expect(crowding(jobs, ...window, 3)).toEqual({ waiting: 30, crowded: 0 });
    expect(crowding(linux(9, ago(90), ago(5)), ...window, 2)).toEqual({ waiting: 0, crowded: 0 });
    const never = on(macRunnerLabel, ago(60), null, null, { status: "queued", runner_id: 0 });
    expect(crowding([never], ...window, 2)).toEqual({ waiting: 60, crowded: 0 });
  });

  it("普通作业占了多少，每天只看前一天的 4 小时，六天轮完一整天：读全天要三千次接口，会和合并队列抢同一个 App 的额度", async () => {
    const slices = Array.from({ length: 6 }, (_, day) => loadSlice(now + day * DAY * 60_000));
    const hours = slices.map(([from]) => new Date(from).getUTCHours()).sort((a, b) => a - b);
    expect(hours).toEqual([0, 4, 8, 12, 16, 20]);
    for (const [day, [from, to]] of slices.entries()) {
      expect(to - from).toBe(4 * 3_600_000);
      expect(to).toBeLessThanOrEqual(now + day * DAY * 60_000);
    }

    const { directory } = repository();
    const [from, to] = loadSlice(now);
    const at = (minutes) => new Date(from + minutes * 60_000).toISOString();
    const run = (id, updated) => ({
      id,
      updated_at: updated,
      jobs: [
        job("apple/iphone", "success", at(45), at(60), {
          run_id: id,
          created_at: at(15),
          labels: [macRunnerLabel],
        }),
      ],
    });
    const api = github({ runs: { "x.yml": [run(7, at(60)), run(8, at(-1))] }, pulls: [] });
    const next = await collect({
      state: emptyTargets(now),
      now,
      api,
      git: gitIn(directory),
      isInput: () => true,
      ordinaryJobsAtMost: 15,
    });
    expect(next.load).toEqual([{ at: new Date(to).toISOString(), waiting: 30, crowded: 0 }]);
    expect(api.asked).toContain(`all ${at(-24 * 60)} ${new Date(to).toISOString()}`);
    expect(api.asked).toContain("jobs 7");
    expect(api.asked).not.toContain("jobs 8");
  });

  it("没分到 Mac 就被取消的、重跑时照抄过来的结果都不算一次", () => {
    const real = job("apple/iphone", "success", ago(30), ago(10));
    const jobs = [
      job("apple/iphone", "cancelled", ago(90), ago(60), { runner_id: 0 }),
      job("apple/changes", "success", ago(91), ago(90)),
      real,
      { ...real, id: nextJob++, run_attempt: 2 },
    ];
    expect(iphoneResults({ head_sha: "a" }, jobs)).toEqual([
      { job: real.id, sha: "a", at: ago(10), red: false },
    ]);
  });

  it("一次出包从拿到 Mac 算到手机能装；失败的只记失败，后来补跑成功也不改", () => {
    const upload = (conclusion, attempt = 1) =>
      job(UPLOAD_JOB, conclusion, ago(40), ago(31), { run_attempt: attempt });
    const installable = (conclusion, attempt = 1) =>
      job(INSTALLABLE_JOB, conclusion, ago(30), ago(26), { run_attempt: attempt });
    expect(packageResults({}, [upload("success"), installable("success")])).toMatchObject([
      { failed: false, minutes: 14 },
    ]);
    expect(packageResults({}, [upload("success")])).toMatchObject([{ failed: false, minutes: 9 }]);
    expect(
      packageResults({}, [upload("failure"), upload("success", 2), installable("success", 2)]),
    ).toMatchObject([{ failed: true, minutes: null }]);
    expect(packageResults({}, [upload("success"), installable("failure")])).toMatchObject([
      { failed: true, minutes: null },
    ]);
    expect(
      packageResults({}, [job(UPLOAD_JOB, "cancelled", ago(9), ago(9), { runner_id: 0 })]),
    ).toEqual([]);
  });

  it("要等 Andy 过目的 PR 不算进用时", () => {
    const pull = { mergedAt: ago(5), readyAt: ago(9), deployedAt: null, iphone: [] };
    const series = seriesOf({
      ...emptyTargets(now),
      pulls: [
        { ...pull, held: true },
        { ...pull, held: false },
      ],
    });
    expect(series.otherMerge).toEqual([{ at: ago(5), value: 4 }]);
  });
});

const pullTaking = (minutes, daysAgo = 1, iphone = []) => ({
  number: 1,
  readyAt: ago(daysAgo * DAY + minutes),
  mergedAt: ago(daysAgo * DAY),
  deployedAt: null,
  held: false,
  iphone,
});
const stateWith = (pulls) => ({ ...emptyTargets(now - 7 * DAY * 60_000), pulls });
const verdictOf = (state, id) => evaluate(state, now, weekly).find((result) => result.id === id);

describe("每周重算", () => {
  it("要看的就是 ADR 0373 验收表的那几个数", () => {
    const adr = readFileSync(
      path.join(
        repositoryRoot,
        JSON.parse(readFileSync(path.join(repositoryRoot, BUDGETS_FILE), "utf8")).decidedIn,
      ),
      "utf8",
    );
    for (const words of [
      "45 分钟以内，九成在 75 分钟内",
      "35 分钟以内",
      "15 分钟以内，10 次成功 9 次以上",
      "20 次里最多 1 次",
      "中位 10 分钟以内，九成 35 分钟以内",
      "九成在 10 分钟以内",
      `普通作业超过 ${weekly.ordinaryJobsAtMost} 台的时间`,
      "10% 以内",
    ])
      expect(adr).toContain(words);
    expect(weekly.targets.map(({ id, atMost }) => [id, atMost])).toEqual([
      ["app-merge-median", 45],
      ["app-merge-p90", 75],
      ["other-merge-median", 35],
      ["other-deploy-median", 45],
      ["package-median", 15],
      ["package-failed", 0.1],
      ["iphone-unrelated-red", 0.05],
      ["mac-wait-median", 10],
      ["mac-wait-p90", 35],
      ["candidate-slowest-job-p90", 10],
      ["pull-slowest-job-p90", 10],
      ["ordinary-jobs-crowd-macs", 0.1],
    ]);
  });

  it("刚好达到算达到，多一点就超标；样本不够不下结论；一周里不够就往前找最近的", () => {
    const at = (minutes) => stateWith(Array.from({ length: 20 }, () => pullTaking(minutes)));
    expect(verdictOf(at(35), "other-merge-median")).toMatchObject({ value: 35, verdict: "met" });
    expect(verdictOf(at(35.1), "other-merge-median")).toMatchObject({ verdict: "over" });
    expect(verdictOf(stateWith([pullTaking(900)]), "other-merge-median")).toEqual({
      id: "other-merge-median",
      samples: 1,
      value: null,
      verdict: "not-enough",
    });
    const older = [
      ...Array.from({ length: 8 }, () => pullTaking(10)),
      ...Array.from({ length: 12 }, () => pullTaking(90, 9)),
      ...Array.from({ length: 12 }, () => pullTaking(10, 20)),
    ];
    expect(verdictOf(stateWith(older), "other-merge-median")).toMatchObject({
      samples: 20,
      value: 90,
    });
  });

  it("和 PR 无关的红，20 次里 1 次放行，2 次就超标", () => {
    const runs = (unrelated) =>
      Array.from({ length: 20 }, (_, index) => ({ red: true, unrelated: index < unrelated }));
    const verdict = (unrelated) =>
      verdictOf(stateWith([pullTaking(10, 1, runs(unrelated))]), "iphone-unrelated-red").verdict;
    expect([verdict(1), verdict(2)]).toEqual(["met", "over"]);
  });

  it("[I-261225-ci0o] 候选里最慢的作业：十趟里九趟在 10 分钟内算达到；12-24 那样一直 11、12 分钟就超标", () => {
    const candidates = (...minutes) => ({
      ...emptyTargets(now),
      slowestJobs: minutes.map((value, index) => ({ job: index, at: ago(60), minutes: value })),
    });
    const verdict = (...tenths) =>
      verdictOf(candidates(...tenths, ...tenths), "candidate-slowest-job-p90").verdict;
    expect(verdict(8, 8, 8, 9, 9, 9, 9, 9, 10, 13.6)).toBe("met");
    expect(verdict(8.4, 9.4, 10.2, 10.7, 10.9, 11.2, 11.4, 12, 12.3, 13.6)).toBe("over");
  });

  it("普通作业占满的比例按分钟合起来算，不是每天的比例取平均", () => {
    const days = (...pairs) => ({
      ...stateWith([]),
      load: pairs.map(([waiting, crowded], index) => ({ at: ago(index * DAY), waiting, crowded })),
    });
    const id = "ordinary-jobs-crowd-macs";
    expect(verdictOf(days([900, 45], [10, 10], [40, 0], [40, 0], [10, 0]), id)).toMatchObject({
      value: 0.055,
      verdict: "met",
    });
    expect(verdictOf(days([100, 11], [0, 0], [0, 0], [0, 0], [0, 0]), id).verdict).toBe("over");
    expect(verdictOf(days([100, 11]), id).verdict).toBe("not-enough");
    expect(verdictOf(days([0, 0], [0, 0], [0, 0], [0, 0], [0, 0]), id)).toMatchObject({
      value: 0,
      verdict: "met",
    });
  });

  it("超标就登记一个事故，写明哪几项；事故没关之前不重复登记，新超标的那一项另记", async () => {
    const opened = [];
    const closed = new Set();
    const actions = {
      incidentClosed: async ({ id }) => closed.has(id),
      incident: async (incident) => {
        opened.push(incident);
        return { id: `I-${opened.length}`, pull: opened.length };
      },
    };
    const week = (state) => settleWeek({ state, now, weekly, runUrl: "https://x/1", actions });
    const slow = stateWith(Array.from({ length: 20 }, () => pullTaking(60)));
    const first = await week(slow);
    expect(opened).toHaveLength(1);
    expect(opened[0].symptom).toContain(
      "其他改动，从准备合并到合入，中位数 60 分钟（要在 35 分钟以内）",
    );
    expect(first.next.incidents).toMatchObject([{ id: "I-1", targets: ["other-merge-median"] }]);

    const second = await week(first.next);
    expect(opened).toHaveLength(1);

    const withPackages = {
      ...second.next,
      packages: Array.from({ length: 10 }, () => ({ at: ago(9), failed: true, minutes: null })),
    };
    const third = await week(withPackages);
    expect(third.next.incidents.at(-1).targets).toEqual(["package-failed"]);

    closed.add("I-1");
    await week(third.next);
    expect(opened).toHaveLength(3);
    expect(third.next.weeks).toHaveLength(3);
  });

  it("[I-261225-ci0o] PR 上最慢的作业每天都看，只看最近 20 轮：1 月 1 日那样一直 11 分多当天就登记，不等满一周；修好以后旧的慢不再算", async () => {
    const opened = [];
    const actions = {
      incidentClosed: async () => false,
      incident: async (incident) => {
        opened.push(incident);
        return { id: "I-1", pull: 1 };
      },
    };
    const rounds = (...groups) => ({
      ...stateWith(Array.from({ length: 20 }, () => pullTaking(900))),
      slowestPullJobs: groups.flatMap(([count, minutes, age]) =>
        Array.from({ length: count }, () => ({ job: 1, at: ago(age), minutes })),
      ),
    });
    const day = (state) => settleDay({ state, now, weekly, runUrl: "https://x/1", actions });
    const fixed = await day(rounds([30, 11.8, 300], [20, 7, 60]));
    expect(fixed.next.incidents).toEqual([]);
    expect(opened).toEqual([]);
    const slow = await day(rounds([30, 7, 300], [20, 11.8, 60]));
    expect(opened).toHaveLength(1);
    expect(opened[0].symptom).toContain("九成在多久以内 11.8 分钟（要在 10 分钟以内）");
    expect(slow.next.incidents).toMatchObject([{ targets: ["pull-slowest-job-p90"] }]);
    expect(slow.next.evaluatedAt).toBeNull();
    expect(slow.next.weeks).toEqual([]);
    await day(slow.next);
    expect(opened).toHaveLength(1);
  });

  it("全部达到就不登记", async () => {
    const actions = {
      incidentClosed: async () => false,
      incident: async () => {
        throw new Error("不该登记");
      },
    };
    const state = stateWith(Array.from({ length: 20 }, () => pullTaking(20)));
    const { next, results } = await settleWeek({ state, now, weekly, runUrl: "x", actions });
    expect(next.incidents).toEqual([]);
    expect(report(results, weekly)).toContain(
      "| 其他改动，从准备合并到合入，中位数 | 20 分钟 | 35 分钟以内 | 达到 | 20 |",
    );
    expect(report(results, weekly)).toContain("样本不够 10 个，不下结论");
  });

  it("从开始收数据满一周才第一次重算，之后每周一次，定时晚到或早到几小时都不会漏一周", () => {
    const start = emptyTargets(now);
    const hours = (count) => now + count * 3_600_000;
    expect(dueForEvaluation(start, hours(24))).toBe(false);
    expect(dueForEvaluation(start, hours(7 * 24 - 5))).toBe(true);
    expect(
      dueForEvaluation({ ...start, evaluatedAt: new Date(hours(168)).toISOString() }, hours(192)),
    ).toBe(false);
  });
});

it("数据存在单独的分支上，旧的按天数清掉，坏的不当真", () => {
  const { directory, git } = repository();
  const remote = scratch();
  execFileSync("git", ["init", "--quiet", "--bare", remote]);
  git("remote", "add", "origin", remote);
  const store = createStateStore({
    cwd: directory,
    branch: TARGETS_BRANCH,
    empty: () => emptyTargets(now),
    check: checkedTargets,
  });
  const { state, parent } = store.load();
  expect(state).toEqual(emptyTargets(now));
  const kept = trimmed({ ...state, pulls: [pullTaking(5), pullTaking(5, 29)] }, now, weekly);
  expect(kept.pulls).toHaveLength(1);
  store.save(kept, parent);
  expect(store.load().state).toEqual(kept);
  expect(git("ls-remote", "origin", `refs/heads/${TARGETS_BRANCH}`)).not.toBe("");
  expect(() => checkedTargets({ version: 1, pulls: {} })).toThrow("CI_TARGETS_STATE_INVALID");
  const { slowestJobs: _slowestJobs, ...savedBeforeTheListExisted } = kept;
  expect(checkedTargets(savedBeforeTheListExisted)).toEqual(kept);
});

it("读的作业名和步骤名就是工作流里写的那几个", () => {
  const jobsOf = (file) =>
    Object.values(
      parse(readFileSync(path.join(repositoryRoot, ".github/workflows", file), "utf8")).jobs,
    );
  const deploy = jobsOf("deploy-production.yml").find((entry) => entry.name === DEPLOY_JOB);
  expect(deploy.steps.map((step) => step.name)).toContain(DEPLOY_STEP);
  expect(jobsOf("testflight.yml").map((entry) => entry.name)).toEqual(
    expect.arrayContaining([UPLOAD_JOB, INSTALLABLE_JOB]),
  );
  expect(jobsOf("apple.yml").map((entry) => entry.name)).toContain("apple/iphone");
});
