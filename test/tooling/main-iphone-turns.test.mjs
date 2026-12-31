import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseDocument } from "yaml";
import { DEMO_SCENES } from "../../scripts/ci/apple-audit-scenes.mjs";
import { SUITE_WORKFLOW } from "../../scripts/ci/capacity-retry.mjs";
import {
  hostedRunnerLabels,
  isMacRunner,
  macRunnerLabel,
  pictureWordsRunnerLabel,
  repositoryRoot,
} from "../../scripts/ci/contracts.mjs";
import { macQueue } from "../../scripts/ci/mac-queue.mjs";
import { concludeRound, gitIn } from "../../scripts/ci/main-iphone.mjs";
import { planAudit } from "../../scripts/ci/main-iphone-audit.mjs";
import { rememberedProbe, searchOnward } from "../../scripts/ci/main-iphone-locate.mjs";
import {
  auditOutcome,
  resultsOf,
  running,
  startable,
  takeTask,
} from "../../scripts/ci/main-iphone-round.mjs";
import { settledOnTop } from "../../scripts/ci/main-iphone-settle.mjs";
import { emptyState } from "../../scripts/ci/main-iphone-state.mjs";
import {
  goOn,
  nextRunRequest,
  onlyPackagesGoFirst,
  pick,
  picked,
  record,
  taskResults,
} from "../../scripts/ci/main-iphone-turns.mjs";

const made = [];
afterEach(() => {
  for (const directory of made.splice(0)) rmSync(directory, { recursive: true, force: true });
});
const scratch = () => {
  const directory = mkdtempSync(path.join(tmpdir(), "main-iphone-turns-"));
  made.push(directory);
  return directory;
};

const NOW = Date.parse("2026-12-23T03:00:00Z");
const NOT_ACQUIRED =
  "The job was not acquired by Runner of type hosted even after multiple attempts";
const [a, b, c, d] = ["A", "B", "C", "D"].map((name) => `ui:HimawariUITests/PageTests/test${name}`);
const e = "e2e:HimawariUITests/EndToEndTests/testE";
const passed = (units) => units.map((unit) => ({ unit, state: "passed", seconds: 30 }));
const failed = (units) => units.map((unit) => ({ unit, state: "failed", seconds: 30 }));
const left = (units) => units.map((unit) => ({ unit, state: "left" }));

function mainBranch() {
  const directory = scratch();
  const run = (...args) =>
    execFileSync("git", args, {
      cwd: directory,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  run("init", "--quiet", "-b", "main");
  run("config", "user.name", "t");
  run("config", "user.email", "t@example.com");
  const commit = (file, text) => {
    mkdirSync(path.dirname(path.join(directory, file)), { recursive: true });
    writeFileSync(path.join(directory, file), text);
    run("add", "-A");
    run("commit", "--quiet", "-m", text);
    return run("rev-parse", "HEAD");
  };
  return { commit, directory, git: gitIn(directory) };
}

function github() {
  const runs = new Map();
  const dispatched = [];
  const suite = { state: "active" };
  const api = async (_method, endpoint) => {
    if (endpoint.endsWith(`/actions/workflows/${SUITE_WORKFLOW}`)) return suite;
    const listed = /\/actions\/runs\?status=(\w+)&per_page=100&page=(\d+)/u.exec(endpoint);
    if (listed)
      return {
        workflow_runs:
          listed[2] === "1" ? [...runs.values()].filter(({ status }) => status === listed[1]) : [],
      };
    if (endpoint.includes("/annotations")) return [{ message: NOT_ACQUIRED }];
    if (endpoint.includes("/commits/")) return { sha: dispatched.head };
    const id = Number(/\/runs\/(\d+)/u.exec(endpoint)[1]);
    return endpoint.includes("/jobs?") ? { jobs: runs.get(id)?.jobs ?? [] } : runs.get(id);
  };
  const mac = (name, status, conclusion = null) => ({
    id: 1,
    name,
    labels: ["xcode-27"],
    status,
    conclusion,
  });
  const add = (id, workflow, jobs, extra = {}) =>
    runs.set(id, {
      id,
      path: `.github/workflows/${workflow}`,
      event: "pull_request",
      status: "in_progress",
      jobs,
      ...extra,
    });
  return { api, runs, add, mac, dispatched, suite };
}

const plannedAudit = (audit, state) => (typeof audit === "function" ? audit(state) : audit);

function world({ parts = [[a, b], [c, d], [e]], known = [] } = {}) {
  const { commit, directory, git } = mainBranch();
  const base = commit("clients/apple/App/Page.swift", "0");
  const head = commit("clients/apple/App/Page.swift", "1");
  let state = { ...emptyState(), rounds: [{ sha: base, state: "green", red: [] }] };
  const store = {
    load: () => ({ state: structuredClone(state) }),
    change(edit) {
      state = edit(structuredClone(state));
      return state;
    },
  };
  const hub = github();
  let last = 100;
  const plans = [];
  const plan = async (seen) => {
    plans.push(seen);
    return { base, head, units: parts.flat(), parts, known };
  };
  const take = async (options = {}) => {
    last += 1;
    const run = String(last);
    const taken = await pick({
      store,
      repo: "o/r",
      run,
      head: options.head ?? head,
      git,
      plan: options.plan ?? plan,
      nightly: options.nightly ?? false,
      auditFor: options.audit ? async (state) => plannedAudit(options.audit, state) : null,
      macs: options.macs,
      api: hub.api,
      now: options.now ?? NOW,
    });
    const waiting = taken.task && taken.task.kind !== "conclude";
    hub.add(last, SUITE_WORKFLOW, waiting ? [hub.mac("suite", "queued")] : [], { event: "push" });
    return { run, id: taken.task?.id ?? null, units: taken.task?.units, ...taken };
  };
  const finish = (taken, results, { claim = "" } = {}) =>
    record({
      store,
      repo: "o/r",
      run: taken.run,
      id: taken.id,
      results,
      claimOf: async () => claim,
      api: hub.api,
    });
  const dispatch = async () => {
    hub.dispatched.push(SUITE_WORKFLOW);
  };
  const next = (options = {}) =>
    goOn({
      store,
      repo: "o/r",
      ref: "main",
      afterRound: true,
      dispatch,
      now: NOW,
      api: hub.api,
      ...options,
    });
  const lose = (taken, { conclusion = "cancelled" } = {}) =>
    hub.add(
      Number(taken.run),
      SUITE_WORKFLOW,
      [hub.mac("main-iphone/tests", "completed", conclusion)],
      {
        status: "completed",
        event: "push",
      },
    );
  return {
    ...hub,
    base,
    head,
    commit,
    directory,
    git,
    plans,
    take,
    finish,
    next,
    lose,
    round: () => state.current,
    audit: () => state.audit,
    state: () => state,
    edit: (change) => {
      state = change(state);
    },
  };
}
const built = async (at) => {
  const build = await at.take();
  await at.finish(build, passed(["build"]));
  return build;
};
const verdict = (round) => concludeRound(resultsOf(round));

describe("一轮整套 iPhone 测试：一次运行只领一小份", () => {
  it("先编译一次，再一份一份领，最多同时两台 Mac；全过就下结论", async () => {
    const at = world();
    const build = await at.take();
    expect(build).toMatchObject({ id: "build-1", units: ["build"] });
    expect(await at.take()).toMatchObject({ id: null, why: "nothing-to-start-now" });
    await at.finish(build, passed(["build"]));

    const first = await at.take();
    const second = await at.take();
    expect([first.id, second.id]).toEqual(["part-1", "part-2"]);
    expect(picked(first, NOW)).toMatchObject({
      build_run: build.run,
      head: at.head,
      units: [a, b],
    });
    expect(await at.take()).toMatchObject({ id: null, why: "enough-macs-in-use" });

    expect(await at.finish(first, passed([a, b]))).toMatchObject({ concluding: "" });
    const third = await at.take();
    expect(third.id).toBe("part-3");
    expect(await at.finish(third, passed([e]))).toMatchObject({ concluding: "" });
    expect(await at.finish(second, passed([c, d]))).toMatchObject({ concluding: "suite" });
    expect(verdict(at.round())).toMatchObject({ state: "green", flaky: [], unrun: [] });
    expect(at.plans).toHaveLength(1);
    expect(at.state().settledRuns).toEqual([build.run, first.run, third.run, second.run]);
  });

  it("在别的分支上演练只占一台 Mac：同一分支新的一次会取消旧的，两台一起跑会互相取消", async () => {
    const at = world({ parts: [[a], [b]] });
    await at.finish(await at.take({ macs: 1 }), passed(["build"]));
    expect(await at.next()).toBe("started 1, already on their way 0");
    expect((await at.take()).id).toBe("part-1");
    expect(await at.take()).toMatchObject({ id: null, why: "enough-macs-in-use" });
  });

  it("[I-261226-mgtg] 工作流被停用、把 Mac 让出去时，不去触发它，也不报错；恢复以后接着派", async () => {
    const at = world();
    at.lose(await at.take());
    at.suite.state = "disabled_manually";
    expect(await at.next()).toBe("not-started the workflow is disabled_manually");
    expect(at.dispatched).toEqual([]);
    at.suite.state = "active";
    expect(await at.next()).toBe("started 1, already on their way 0");
  });

  it("红的换机器再跑，最多两次：第一次过了算时好时坏；两次都红才去找是哪次合并", async () => {
    const at = world({ parts: [[a, b], [c]] });
    await built(at);
    const [one, two] = [await at.take(), await at.take()];
    await at.finish(one, [...failed([a]), ...failed([b])]);
    expect(await at.take()).toMatchObject({ id: null });
    await at.finish(two, passed([c]));
    const again = await at.take();
    expect(again).toMatchObject({ id: "rerun-1", units: [a, b] });
    await at.finish(again, [...passed([a]), ...failed([b])]);
    const last = await at.take();
    expect(last).toMatchObject({ id: "rerun-2", units: [b] });
    await at.finish(last, failed([b]));
    const search = await at.take();
    expect(search).toMatchObject({ id: "locate-1", units: [b] });
    const culprit = { sha: "f".repeat(40), pull: 7, files: [] };
    await at.finish(search, { answers: {}, found: [], finished: false, spentMinutes: 50 });
    const onward = await at.take();
    expect(onward.id).toBe("locate-2");
    expect(picked(onward, NOW).search).toMatchObject({
      base: at.base,
      head: at.head,
      before: { spentMinutes: 50 },
    });
    const found = [{ unit: b, culprit, why: "located" }];
    expect(
      await at.finish(onward, { answers: {}, found, finished: true, spentMinutes: 90 }),
    ).toMatchObject({ concluding: "suite" });
    expect(verdict(at.round())).toMatchObject({
      state: "red",
      flaky: [a],
      red: [b],
      broken: found,
    });
  });

  it("时间用完没跑到的下一台接着跑，不算红；已经知道在修的那条不重跑", async () => {
    const at = world({ parts: [[a, b, c]], known: [c] });
    await built(at);
    await at.finish(await at.take(), [...passed([a]), ...left([b]), ...failed([c])]);
    const again = await at.take();
    expect(again).toMatchObject({ id: "rerun-1", units: [b] });
    expect(await at.finish(again, passed([b]))).toMatchObject({ concluding: "suite" });
    expect(verdict(at.round())).toMatchObject({ state: "red", red: [c], broken: [], unrun: [] });
  });

  it("编译红了先换一台机器再编；一直编不过才去找，测试那几份不去领", async () => {
    const at = world();
    await at.finish(await at.take(), failed(["build"]));
    const second = await at.take();
    expect(second.id).toBe("build-2");
    await at.finish(second, failed(["build"]));
    await at.finish(await at.take(), failed(["build"]));
    expect(await at.take()).toMatchObject({ id: "locate-1", units: ["build"] });

    const lucky = world();
    await lucky.finish(await lucky.take(), failed(["build"]));
    const again = await lucky.take();
    await lucky.finish(again, passed(["build"]));
    const part = await lucky.take();
    expect(part.id).toBe("part-1");
    expect(picked(part, NOW).build_run).toBe(again.run);
  });

  it("红的已经有人认领，就不再占 Mac 重跑和定位", async () => {
    const at = world({ parts: [[a]] });
    await built(at);
    const part = await at.take();
    expect(await at.finish(part, failed([a]), { claim: "#9（I-1）" })).toMatchObject({
      concluding: "suite",
    });
    expect(verdict(at.round())).toMatchObject({ state: "red", claim: "#9（I-1）" });
  });

  it("没分到 Mac 放回去，多少次都行；机器坏了两次就不再试，这一轮没有结论", async () => {
    const at = world({ parts: [[a], [b]] });
    await built(at);
    for (let times = 0; times < 5; times += 1) {
      const lost = await at.take();
      expect(lost.id).toBe("part-1");
      at.lose(lost);
      expect(await at.finish(lost, null)).toMatchObject({ noMachine: ["main-iphone/tests"] });
    }
    for (let times = 0; times < 2; times += 1) {
      const broken = await at.take();
      expect(broken.id).toBe("part-1");
      at.lose(broken, { conclusion: "failure" });
      await at.finish(broken, null);
    }
    const other = await at.take();
    expect(other.id).toBe("part-2");
    expect(await at.finish(other, passed([b]))).toMatchObject({ concluding: "suite" });
    expect(verdict(at.round())).toMatchObject({ state: "undecided", unrun: [a], red: [] });
  });

  it("领了却没交结果就结束的运行，下一次先把它那份收回来", async () => {
    const at = world({ parts: [[a], [b]] });
    await built(at);
    const lost = await at.take();
    at.lose(lost);
    expect(await at.next()).toBe("started 2, already on their way 0");
    const again = await at.take();
    expect(again.id).toBe("part-1");
    expect(running(at.round()).map(({ run }) => run)).toEqual([again.run]);
    await at.finish(lost, passed([a]));
    expect(running(at.round()).map(({ id }) => id)).toEqual(["part-1"]);
  });

  it("收尾那一步中途断了，下一次领到的就是收尾", async () => {
    const at = world({ parts: [[a]] });
    await built(at);
    const part = await at.take();
    await at.finish(part, passed([a]));
    at.lose(part, { conclusion: "failure" });
    expect(await at.next()).toBe("started the conclusion");
    expect(await at.take()).toMatchObject({ id: "conclude" });
  });
});

describe("有人在等 Mac 就让（ADR 0373 决定 2）", () => {
  const waitingCheck = (at, id = 7) =>
    at.add(id, "apple.yml", [
      { id: 2, name: "apple/changes", labels: ["ubuntu-24.04-arm"], status: "completed" },
      at.mac("apple/iphone", "queued"),
    ]);

  it("白天：PR 检查在等，下一份不开跑；它拿到以后接着跑剩下的，不从头来", async () => {
    const at = world({ parts: [[a], [b], [c]] });
    await built(at);
    await at.finish(await at.take(), passed([a]));
    waitingCheck(at);
    expect(await at.take()).toMatchObject({ id: null, why: "others-wait-for-a-mac runs=7" });
    expect(await at.next()).toBe("others-wait-for-a-mac runs=7");
    expect(at.dispatched).toEqual([]);

    at.add(7, "apple.yml", [at.mac("apple/iphone", "in_progress")]);
    expect(await at.next()).toBe("started 2, already on their way 0");
    expect(at.dispatched).toHaveLength(2);
    expect((await at.take()).id).toBe("part-2");
  });

  it("PR 检查还在判断要不要 Mac 时也先让：12-24 02:50 只差半分钟，编译先拿走了 Mac，滑块修复（运行 51398855328）还在排队", async () => {
    const scope = (status) => ({
      id: 158812586645,
      name: "apple/changes",
      labels: ["ubuntu-24.04-arm"],
      status,
      conclusion: status === "completed" ? "success" : null,
    });
    const waitingFor = async (...jobs) => {
      const hub = github();
      hub.add(51398855328, "apple.yml", jobs);
      return (await macQueue({ repo: "o/r", onlyPackages: false, api: hub.api })).waiting;
    };
    const { mac } = github();
    expect(await waitingFor(scope("queued"))).toEqual([51398855328]);
    expect(await waitingFor(scope("in_progress"))).toEqual([51398855328]);
    expect(await waitingFor(scope("completed"), mac("apple/iphone", "queued"))).toEqual([
      51398855328,
    ]);
    expect(await waitingFor(scope("completed"), mac("apple/iphone", "in_progress"))).toEqual([]);
    expect(
      await waitingFor(scope("completed"), mac("apple/iphone", "completed", "skipped")),
    ).toEqual([]);
  });

  it("[I-261231-4jtw] 用 Xcode 27 的机器也是 Mac：12-31 10:21 Send bench（运行 52874328423）已经在它的 Mac 上跑，别人还一直等它", async () => {
    const waitingFor = async (status) => {
      const hub = github();
      const bench = { ...hub.mac("apple/send-bench", status), labels: ["xcode-27"] };
      hub.add(52874328423, "send-bench.yml", [bench]);
      return (await macQueue({ repo: "o/r", onlyPackages: false, api: hub.api })).waiting;
    };
    expect(await waitingFor("in_progress")).toEqual([]);
    expect(await waitingFor("queued")).toEqual([52874328423]);
  });

  it("仓库里准用的每种机器都分得清是 Mac 还是 Linux", () => {
    expect([...hostedRunnerLabels, pictureWordsRunnerLabel].filter(isMacRunner)).toEqual([
      macRunnerLabel,
      pictureWordsRunnerLabel,
    ]);
  });

  it("已经派出去、还没开始领的运行算在内，不重复派", async () => {
    const at = world({ parts: [[a], [b], [c]] });
    await built(at);
    at.add(50, SUITE_WORKFLOW, [], { status: "queued", event: "workflow_dispatch" });
    expect(await at.next()).toBe("started 1, already on their way 1");
  });

  it("[I-261225-53to] 已经领了一份、还在排队等 Mac 的运行只算一次，第二台 Mac 照样派：12-25 01:52 两份前后脚跑完，只接着开了一份", async () => {
    const at = world({ parts: [[a], [b], [c], [d]] });
    await built(at);
    const [one, two] = [await at.take(), await at.take()];
    await at.finish(two, passed([b]));
    at.lose(two, { conclusion: "success" });
    expect(await at.next()).toBe("started 1, already on their way 0");
    const three = await at.take();
    expect(three.id).toBe("part-3");
    at.add(Number(three.run), SUITE_WORKFLOW, [at.mac("main-iphone/tests", "queued")], {
      status: "queued",
      event: "workflow_dispatch",
    });
    await at.finish(one, passed([a]));
    at.lose(one, { conclusion: "success" });
    expect(await at.next()).toBe("started 1, already on their way 0");
    expect((await at.take()).id).toBe("part-4");
  });

  it("夜里那轮不让 PR 检查，只让出包；过了出包的点就和白天一样", async () => {
    const at = world({ parts: [[a], [b], [c]] });
    const build = await at.take({ nightly: true });
    await at.finish(build, passed(["build"]));
    waitingCheck(at);
    const first = await at.take();
    expect(first.id).toBe("part-1");
    at.add(8, "testflight.yml", [], { event: "workflow_dispatch" });
    expect(await at.take()).toMatchObject({ id: null, why: "others-wait-for-a-mac runs=8" });
    at.runs.delete(8);
    const late = NOW + 5 * 3600 * 1000;
    expect(await at.take({ now: late })).toMatchObject({ id: null });
    expect(onlyPackagesGoFirst(at.round(), late - 1)).toBe(true);
    expect(onlyPackagesGoFirst(at.round(), late)).toBe(false);
    expect((await at.take()).id).toBe("part-2");
  });

  it.each([
    ["出包刚触发，还在选哪个提交", "testflight.yml", [], "workflow_dispatch", true],
    ["出包已经拿到 Mac", "testflight.yml", ["in_progress"], "workflow_dispatch", false],
    ["出包的 Mac 已经还了", "testflight.yml", ["completed"], "workflow_dispatch", false],
    ["PR 检查在排队", "apple.yml", ["queued"], "pull_request", true],
    ["PR 检查在跑", "apple.yml", ["in_progress"], "pull_request", false],
    ["没碰 App 的 PR 没有 Mac 作业", "apple.yml", [], "pull_request", false],
    ["截图在排队", "apple-screens.yml", ["queued"], "workflow_dispatch", true],
    [
      "每晚的 Mac 安装包在排队，它排在整套测试后面",
      "mac-release.yml",
      ["queued"],
      "schedule",
      false,
    ],
    ["整套测试自己的下一份", SUITE_WORKFLOW, ["queued"], "push", false],
  ])("%s", async (_name, workflow, statuses, event, expected) => {
    const hub = github();
    hub.add(
      7,
      workflow,
      statuses.map((status) => hub.mac("job", status)),
      { event },
    );
    const { waiting } = await macQueue({ repo: "o/r", onlyPackages: false, api: hub.api });
    expect(waiting).toEqual(expected ? [7] : []);
  });
});

describe("什么时候开新的一轮", () => {
  it("正在测的这轮没完就接着测它，不换成新的 main；改了测试程序自己才换", async () => {
    const at = world({ parts: [[a], [b]] });
    await built(at);
    const newer = at.commit("clients/apple/App/Page.swift", "2");
    expect(await at.take({ head: newer })).toMatchObject({ id: "part-1" });
    expect(at.round().head).toBe(at.head);
    const suite = at.commit("scripts/ci/iphone-suite.mjs", "2");
    expect(await at.take({ head: suite })).toMatchObject({ id: "build-1" });
    expect(at.plans).toHaveLength(2);
    expect(at.state().rounds.at(-1)).toMatchObject({ sha: at.head, state: "undecided" });
  });

  it.each([
    "main-iphone-turns.mjs",
    "main-iphone-claim.mjs",
    "main-iphone-locate.mjs",
    "main-iphone-settle.mjs",
    "main-iphone-state.mjs",
    "mac-queue.mjs",
  ])("只改了派机器、认领、定位或登记的 %s，测到一半的这轮接着测，测完的份不作废", async (file) => {
    const at = world({ parts: [[a], [b]] });
    await built(at);
    await at.finish(await at.take(), passed([a]));
    const newer = at.commit(`scripts/ci/${file}`, "2");
    expect(await at.take({ head: newer })).toMatchObject({ id: "part-2" });
    expect(at.round().head).toBe(at.head);
    expect(at.plans).toHaveLength(1);
  });

  it("每晚那次总是从头开一轮，旧的那轮还在跑的份交回来也不算进新的一轮", async () => {
    const at = world({ parts: [[a], [b]] });
    await built(at);
    const old = await at.take();
    const fresh = await at.take({ nightly: true });
    expect(fresh.id).toBe("build-1");
    expect(at.round().replacedRuns).toEqual([old.run]);
    expect(at.round()).toMatchObject({ nightly: true });
    await at.finish(old, failed([a]));
    expect(startable(at.round())).toEqual([]);
    expect(at.state().settledRuns).toContain(old.run);
    expect(resultsOf(at.round()).parts.get("part-1")).toBe(null);
  });

  it("上次有结论以来只改了文档，就不开；没有要跑的测试时直接记全绿，不占 Mac", async () => {
    const at = world();
    at.edit((state) => ({ ...state, rounds: [{ sha: at.head, state: "green", red: [] }] }));
    const docs = at.commit("docs/a.md", "1");
    expect(await at.take({ head: docs })).toMatchObject({ id: null, why: "nothing-new-to-test" });
    const server = at.commit("packages/a.ts", "1");
    const nothing = async () => ({ base: at.head, head: server, units: [], parts: [], known: [] });
    expect(await at.take({ head: server, plan: nothing })).toMatchObject({ id: "conclude" });
    expect(verdict(at.round())).toMatchObject({ state: "green" });
  });

  it("上一轮红的都已经知道是谁弄坏的、之后又没有相关改动，就不再跑同样的一轮", async () => {
    const at = world();
    at.edit((state) => ({
      ...state,
      rounds: [...state.rounds, { sha: at.head, state: "red", red: [{ unit: a }] }],
      broken: [{ unit: a, pull: 7 }],
    }));
    const server = at.commit("packages/a.ts", "1");
    expect(await at.take({ head: server, plan: async () => null })).toMatchObject({
      id: null,
      why: "same-as-the-last-red-round",
    });
    expect(await at.take({ head: at.head })).toMatchObject({ why: "nothing-new-to-test" });
  });

  it("一轮收尾后，期间又有合并就接着测最新的，没有就停；别的 Mac 作业跑完时不替它开", async () => {
    const at = world({ parts: [[a]] });
    at.edit((state) => ({ ...state, rounds: [{ sha: at.head, state: "green", red: [] }] }));
    at.dispatched.head = at.head;
    expect(await at.next()).toContain("is still");
    at.dispatched.head = "f".repeat(40);
    expect(await at.next({ afterRound: false })).toBe("no-round-is-open");
    expect(at.dispatched).toHaveLength(0);
    expect(await at.next()).toContain("started for fffffffff");
    expect(at.dispatched).toHaveLength(1);
  });

  it("换了新的一轮，旧的那份还占着 Mac 时也算在两台里", async () => {
    const at = world({ parts: [[a], [b]] });
    await built(at);
    const old = [await at.take(), await at.take()];
    const fresh = await at.take({ nightly: true });
    expect(fresh).toMatchObject({ id: null, why: "enough-macs-in-use" });
    at.lose(old[0]);
    expect((await at.take()).id).toBe("build-1");
  });

  it("收尾期间每晚那轮已经开了，收尾不会把新的一轮抹掉", () => {
    const settled = { ...emptyState(), current: { id: "1" } };
    const latest = { ...emptyState(), current: { id: "2" } };
    expect(settledOnTop(settled)(latest).current).toEqual({ id: "2" });
  });

  it("收尾时把这一轮拿掉，期间别的运行记下的编号留着", () => {
    const settled = { ...emptyState(), settledRuns: ["1", "3"], current: { id: "1" } };
    const latest = { ...emptyState(), settledRuns: ["1", "2"], current: { id: "1" } };
    expect(settledOnTop(settled)(latest)).toMatchObject({
      settledRuns: ["1", "2", "3"],
      current: null,
    });
  });

  it("两次运行同时领，只有一次领到同一份", () => {
    const at = { id: "1", known: [], claim: "", runs: [], tasks: [] };
    const task = { id: "conclude", kind: "conclude", units: [], state: "waiting", failures: 0 };
    const taken = takeTask({ ...at, tasks: [task] }, "5");
    expect(taken.task.run).toBe("5");
    expect(takeTask(taken.round, "6")).toBe(null);
  });
});

const scenesSource = (names) =>
  `enum DemoScene: String {\n${names.map((name) => `  case scene = "${name}"\n`).join("")}}\n`;
const auditDone = (unit, scenes = []) => [
  { unit, state: scenes.length > 0 ? "failed" : "passed", scenes, unfinished: [], left: [] },
];

describe("[I-261209-l9v2] 每晚的审计和测速：没分到 Mac 的份放回去接着领，和整套测试合用两台 Mac", () => {
  const audit = [...Array.from({ length: 7 }, (_, index) => [`page-${index}`]), "scroll"];
  const HOUR = 3600 * 1000;
  const quiet = (options) => {
    const at = world(options);
    at.edit((state) => ({ ...state, rounds: [{ sha: at.head, state: "green", red: [] }] }));
    at.dispatched.head = at.head;
    return at;
  };
  const untilOver = async (at, { gives, now = NOW }) => {
    const asked = [];
    for (let turn = 0; turn < 60 && at.audit(); turn += 1) {
      const taken = await at.take({ now: now + turn * 60_000 });
      if (!taken.id) return { asked, stuck: taken.why };
      asked.push(taken.id);
      const results = gives(taken, asked);
      if (results) {
        const { concluding } = await at.finish(taken, results);
        at.lose(taken, { conclusion: "success" });
        if (concluding) return { asked, concluding };
      } else {
        at.lose(taken);
        await at.finish(taken, null);
      }
    }
    return { asked };
  };

  it("照 12-25 那晚重放：4/7 真红、别的 6 份和测速头几次都没给到 Mac，最后每一份都有结果，红的只报那一份", async () => {
    const at = quiet();
    const first = await at.take({ audit });
    expect(first).toMatchObject({ id: "audit-build", units: ["build"] });
    await at.finish(first, passed(["build"]));
    at.lose(first, { conclusion: "success" });
    const scenes = ["next-14-her-developer", "next-21-browser-slider"];
    const { asked, concluding } = await untilOver(at, {
      gives: ({ id, units }, tried) => {
        if (id === "audit-5") return auditDone("audit:4/7", scenes);
        if (tried.filter((each) => each === id).length < 3) return null;
        return id === "scroll" ? passed(["scroll"]) : auditDone(units[0]);
      },
    });
    expect(concluding).toBe("audit");
    expect(asked.filter((id) => id === "audit-1")).toHaveLength(3);
    expect(asked.filter((id) => id === "audit-5")).toHaveLength(1);
    expect(auditOutcome(at.audit())).toMatchObject({
      sha: at.head,
      red: ["audit:4/7"],
      unrun: [],
      scenes,
    });
    expect(at.round()).toBe(null);
  });

  it("审计红了只报告：不重跑、不去找是哪次合并；编译没过就直接收尾，几份审计记成没测", async () => {
    const at = quiet();
    const build = await at.take({ audit: [["one"], "scroll"] });
    const scroll = await at.take();
    expect(scroll.id).toBe("scroll");
    expect(await at.finish(build, failed(["build"]))).toMatchObject({ concluding: "" });
    expect(await at.finish(scroll, failed(["scroll"]))).toMatchObject({ concluding: "audit" });
    expect(auditOutcome(at.audit())).toMatchObject({
      red: ["build", "scroll"],
      unrun: ["audit:0/1"],
    });
  });

  it("夜里整套测试没领完，审计一份都不领；整套只剩在跑的，审计用空出来的那台", async () => {
    const at = world({ parts: [[a], [b]] });
    const build = await at.take({ nightly: true });
    await at.finish(build, passed(["build"]));
    const [one, two] = [await at.take({ audit }), await at.take()];
    expect([one.id, two.id]).toEqual(["part-1", "part-2"]);
    expect(await at.take()).toMatchObject({ id: null, why: "enough-macs-in-use" });
    await at.finish(one, passed([a]));
    at.lose(one, { conclusion: "success" });
    expect((await at.take()).id).toBe("audit-build");
    expect(await at.take()).toMatchObject({ id: null, why: "enough-macs-in-use" });
  });

  it("白天各用一台：审计没跑完的份不会把整套测试挤住，整套测试也不会让审计一直等", async () => {
    const at = world({ parts: [[a], [b], [c]] });
    await built(at);
    const suite = await at.take({ audit });
    expect(suite.id).toBe("part-1");
    const second = await at.take();
    expect(second.id).toBe("audit-build");
    await at.finish(second, passed(["build"]));
    at.lose(second, { conclusion: "success" });
    expect((await at.take()).id).toBe("audit-1");
  });

  it("半夜只让出包；到了白天，PR 检查在等就先让，等它拿到再接着领，已经测完的份不重测", async () => {
    const at = quiet();
    const build = await at.take({ audit });
    await at.finish(build, passed(["build"]));
    at.lose(build, { conclusion: "success" });
    at.add(7, "apple.yml", [at.mac("apple/iphone", "queued")]);
    const first = await at.take();
    expect(first.id).toBe("audit-1");
    await at.finish(first, auditDone("audit:0/7"));
    at.lose(first, { conclusion: "success" });
    const morning = NOW + 3 * HOUR;
    expect(await at.take({ now: morning })).toMatchObject({
      id: null,
      why: "others-wait-for-a-mac runs=7",
    });
    expect(await at.next({ now: morning })).toBe("others-wait-for-a-mac runs=7");
    at.add(7, "apple.yml", [at.mac("apple/iphone", "in_progress")]);
    expect(await at.next({ now: morning })).toBe("started 2, already on their way 0");
    expect((await at.take({ now: morning })).id).toBe("audit-2");
  });

  it("GitHub 自己的定时晚几小时又来一次，不重开；昨晚没测完的，今晚换成最新的 main，并记下哪几份没测", async () => {
    const at = quiet();
    const build = await at.take({ audit });
    await at.finish(build, passed(["build"]));
    at.lose(build, { conclusion: "success" });
    await at.take({ audit: [["one"], "scroll"], now: NOW + 4 * HOUR });
    expect(at.audit().id).toBe(build.run);
    const tonight = await at.take({ audit: [["one"], "scroll"], now: NOW + 24 * HOUR });
    expect(at.audit().id).toBe(tonight.run);
    expect(at.state().audits).toHaveLength(1);
    expect(at.state().audits[0].unrun).toEqual([
      ...Array.from({ length: 7 }, (_, index) => `audit:${index}/7`),
      "scroll",
    ]);
  });

  it("照 12-30 到 12-31 重放：每晚只拿到 3 台 Mac，每一页和滚动测速都轮得到，没审过的先审；换轮时昨晚审出的新问题不丢", async () => {
    const names = Array.from({ length: 351 }, (_, index) => `page-${index}`);
    const at = quiet();
    at.commit(DEMO_SCENES, scenesSource(names));
    const night = async (index, macs) => {
      const page = `night-${index}`;
      names.push(page);
      const head = at.commit(DEMO_SCENES, scenesSource(names));
      at.edit((state) => ({ ...state, rounds: [{ sha: head, state: "green", red: [] }] }));
      const now = NOW + index * 24 * HOUR;
      const planned = (state) =>
        planAudit({ state, head, git: at.git, root: at.directory, isInput: () => true });
      const audited = [];
      let taken = await at.take({ audit: planned, head, now });
      for (let mac = 0; mac <= macs && taken.id; mac += 1) {
        const { id, scenes } = taken.task;
        audited.push(...(scenes ?? [id]));
        const over = (scenes ?? []).filter((scene) => scene === "night-1");
        const measured = Object.fromEntries((scenes ?? []).map((scene) => [scene, 45]));
        await at.finish(
          taken,
          scenes
            ? [{ ...auditDone(taken.units[0], over)[0], seconds: measured }]
            : passed(taken.units),
        );
        at.lose(taken, { conclusion: "success" });
        if (mac < macs) taken = await at.take({ head, now: now + mac * 60_000 });
      }
      return audited;
    };
    const first = await night(0, 3);
    const second = await night(1, 3);
    expect(first).toHaveLength(1 + 3 * 30);
    expect(second.filter((scene) => scene !== "audit-build" && first.includes(scene))).toEqual([]);
    const done = new Set([...first, ...second]);
    let nights = 2;
    while (nights < 8 && ![...names, "scroll"].every((name) => done.has(name))) {
      for (const each of await night(nights, 3)) done.add(each);
      nights += 1;
    }
    expect([...names.slice(0, 351), "scroll"].filter((name) => !done.has(name))).toEqual([]);
    expect(nights).toBeLessThanOrEqual(6);
    const news = at
      .state()
      .audits.flatMap(({ fresh, told }) => fresh.scenes.map(({ scene }) => ({ scene, told })));
    expect(news).toEqual([{ scene: "night-1", told: false }]);
  });

  it("上次测全以来没改 App 就不开；审计还没跑完时有新合并，整套测试照样开新的一轮", async () => {
    const at = quiet();
    expect(await at.take({ audit: [] })).toMatchObject({ id: null, why: "nothing-new-to-test" });
    expect(at.audit()).toBe(null);
    await at.take({ audit });
    at.dispatched.head = at.commit("clients/apple/App/Page.swift", "2");
    expect(await at.next()).toContain("started for");
  });

  it("整套测试收尾时，审计那边期间记下的进度原样留着", () => {
    const settled = { ...emptyState(), current: { id: "1" }, audit: { id: "8" }, audits: [] };
    const latest = {
      ...emptyState(),
      current: { id: "1" },
      audit: { id: "9" },
      audits: [{ sha: "a" }],
      audited: { "04-chat": { sha: "a", at: "2026-12-30T17:45:00Z", over: false } },
    };
    expect(settledOnTop(settled)(latest)).toMatchObject({
      current: null,
      audited: latest.audited,
      audit: { id: "9" },
      audits: [{ sha: "a" }],
    });
  });
});

describe("找是哪次合并弄坏的，可以停下换一台机器接着找", () => {
  const merges = Array.from({ length: 6 }, (_, index) => ({
    sha: `m${index}`,
    pull: 100 + index,
    files: [],
  }));
  const brokenAt = 3;
  const machine = () => {
    const asked = [];
    return {
      asked,
      probe: async (commit, units) => {
        asked.push(commit);
        const back = commit.endsWith("~1") ? 1 : 0;
        const index = commit === "base" ? -1 : Number(commit.slice(1).replace("~1", "")) - back;
        return Object.fromEntries(units.map((unit) => [unit, index >= brokenAt ? "red" : "fine"]));
      },
    };
  };

  it("每台机器只测一个提交就让，接力几台后找对，测过的不重测", async () => {
    let before = null;
    let found = null;
    const commits = [];
    for (let machines = 0; machines < 10 && found === null; machines += 1) {
      const { asked, probe } = machine();
      let used = 0;
      found = await searchOnward({
        units: [a],
        base: "base",
        merges,
        before,
        probe,
        mayGoOn: async () => {
          used += 1;
          return used === 1;
        },
        write: (progress) => {
          before = structuredClone(progress);
        },
      });
      commits.push(...asked);
    }
    expect(found).toMatchObject([{ unit: a, culprit: { pull: 103 }, why: "located" }]);
    expect(before.finished).toBe(true);
    expect(new Set(commits).size).toBe(commits.length);
  });

  it("一个提交上时间不够只答了一部分，下次只问没答的；一条都答不出就如实写没测出来", async () => {
    const answers = {};
    const asked = [];
    const probe = rememberedProbe({
      answers,
      save: () => {},
      mayGoOn: async () => true,
      probe: async (_commit, units) => {
        asked.push(units);
        return { [units[0]]: units[0] === b ? "red" : "fine" };
      },
    });
    expect(await probe("base", [a, b])).toEqual(new Set([b]));
    expect(asked).toEqual([[a, b], [b]]);
    const found = await searchOnward({
      units: [a],
      base: "base",
      merges,
      before: null,
      probe: async () => ({}),
      mayGoOn: async () => true,
      write: () => {},
    });
    expect(found[0]).toMatchObject({ culprit: null, why: expect.stringContaining("NO_ANSWER") });
  });
});

describe("main-iphone.yml 照这个办法接起来", () => {
  const read = (name) =>
    parseDocument(readFileSync(path.join(repositoryRoot, ".github/workflows", name), "utf8"), {
      uniqueKeys: true,
    }).toJS();
  const { jobs, concurrency, env, on } = read(SUITE_WORKFLOW);

  it("一次运行最多占一台 Mac：编译、测试、定位、审计、测速选一个", () => {
    const macs = Object.entries(jobs).filter(([, job]) => job["runs-on"] === "xcode-27");
    expect(macs.map(([id, job]) => [id, job.if, job.needs])).toEqual(
      ["build", "tests", "locate", "audit", "scroll"].map((id) => [
        id,
        `\${{ needs.pick.outputs.kind == '${id}' }}`,
        "pick",
      ]),
    );
    for (const [, job] of macs) {
      expect(job.strategy).toBeUndefined();
      expect(job.steps[0].with.ref).toBe(`\${{ needs.pick.outputs.head }}`);
    }
    expect(concurrency.group).toContain("github.run_id");
    expect(on.push.branches).toEqual(["main"]);
    expect(on.workflow_dispatch.inputs.nightly.type).toBe("boolean");
  });

  it("不管那台 Mac 怎么样，结果都有人记、下一份都有人接；占 Mac 的别的工作跑完也会来接一次", () => {
    expect(jobs.record.if).toContain("always()");
    expect(jobs.record.needs).toEqual(["pick", "build", "tests", "locate", "audit", "scroll"]);
    expect(jobs.record.permissions).toMatchObject({ actions: "write", "pull-requests": "read" });
    const steps = jobs.record.steps.filter((step) => step.run);
    expect(steps.map((step) => step.run)).toEqual([
      'node scripts/ci/main-iphone-turns.mjs record "$RUNNER_TEMP/results"',
      "node scripts/ci/main-iphone-settle.mjs",
      "node scripts/ci/main-iphone-audit.mjs",
      "node scripts/ci/main-iphone-turns.mjs continue after-round",
    ]);
    expect(steps.at(-1).if).toContain("!cancelled()");
    const retry = read("capacity-retry.yml");
    const last = retry.jobs["capacity-retry"].steps.at(-1);
    expect(last.run).toBe("node scripts/ci/main-iphone-turns.mjs continue");
    expect(last.if).toContain("!cancelled()");
    expect(retry.permissions.actions).toBe("write");
  });

  it("演练只跑名字里带某个词的，接着开的运行也带上这个词；main 上从来不带", () => {
    const request = (only) => nextRunRequest({ repo: "o/r", ref: "claude/try", only });
    expect(request("next-9-timer").slice(-4)).toEqual([
      "-f",
      "ref=claude/try",
      "-f",
      "inputs[only]=next-9-timer",
    ]);
    expect(request("").slice(-2)).toEqual(["-f", "ref=claude/try"]);
    expect(Object.keys(on.workflow_dispatch.inputs)).toContain("only");
    expect(env.ONLY).toContain("github.ref != 'refs/heads/main' && inputs.only");
    for (const job of Object.values(jobs)) expect(job.env ?? {}).not.toHaveProperty("ONLY");
  });

  it("每份开跑前的那次查看不会一直占着普通机器等", () => {
    expect(jobs.pick["runs-on"]).toBe("ubuntu-24.04-arm");
    expect(jobs.pick["timeout-minutes"]).toBeLessThanOrEqual(20);
    const source = readFileSync(path.join(repositoryRoot, "scripts/ci/mac-queue.mjs"), "utf8");
    expect(source).not.toMatch(/setTimeout|sleep|pause/u);
  });

  it("各种结果都认得：编译和测速看作业结果，测试、定位和审计看结果文件，没有文件就是没跑成", () => {
    const directory = scratch();
    expect(taskResults({ kind: "build", job: "success" })).toEqual([
      { unit: "build", state: "passed" },
    ]);
    expect(taskResults({ kind: "build", job: "cancelled" })).toBe(null);
    expect(taskResults({ kind: "scroll", job: "failure" })).toEqual([
      { unit: "scroll", state: "failed" },
    ]);
    expect(taskResults({ kind: "tests", directory })).toBe(null);
    expect(taskResults({ kind: "audit", directory })).toBe(null);
    writeFileSync(path.join(directory, "results.json"), JSON.stringify(passed([a])));
    expect(taskResults({ kind: "tests", directory })).toEqual(passed([a]));
  });
});
