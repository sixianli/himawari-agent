import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseDocument } from "yaml";
import { checkCommitMessage, checkIncidentGates } from "../../scripts/check-incident-gates.mjs";
import {
  concludeRound,
  gitIn,
  lastGreen,
  locateUnits,
  mergesBetween,
  planRound,
  revertsByProgram,
  suspectsFor,
} from "../../scripts/ci/main-iphone.mjs";
import { roundClaim } from "../../scripts/ci/main-iphone-claim.mjs";
import { createProbe } from "../../scripts/ci/main-iphone-locate.mjs";
import {
  commitIn,
  liveActions,
  prepareIncident,
  prepareRevert,
  roundSummary,
  settleRound,
  whyNotReverted,
} from "../../scripts/ci/main-iphone-settle.mjs";
import {
  createStateStore,
  emptyState,
  recentFlaky,
  STATE_BRANCH,
  stateFile,
} from "../../scripts/ci/main-iphone-state.mjs";

const root = path.resolve(import.meta.dirname, "../..");
const made = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const directory of made.splice(0)) rmSync(directory, { recursive: true, force: true });
});
const scratch = () => {
  const directory = mkdtempSync(path.join(tmpdir(), "main-iphone-test-"));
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
  const write = (file, text) => {
    if (text === null) return rmSync(path.join(directory, file));
    mkdirSync(path.dirname(path.join(directory, file)), { recursive: true });
    writeFileSync(path.join(directory, file), text);
  };
  write("clients/apple/Sources/HimawariManage/Changes/.gitkeep", "");
  write("clients/apple/App/Page.swift", "let title = 1\n");
  write("package.json", "{}\n");
  write(
    "docs/incidents-and-gates.md",
    "| 编号 | 日期 | 现象 | 根因 | 次数 | 门槛（文件或命令） | 状态 |\n| --- | --- | --- | --- | --- | --- | --- |\n| I-01 | 2026-01-01 | 旧 | 旧 | 1 | 待定 | 缺门槛 |\n",
  );
  write("scripts/ci/iphone-suite.mjs", "\n");
  mkdirSync(path.join(directory, ".github/workflows"), { recursive: true });
  cpSync(
    path.join(root, ".github/workflows/main-iphone.yml"),
    path.join(directory, ".github/workflows/main-iphone.yml"),
  );
  git("add", "-A");
  git("commit", "--quiet", "-m", "start");
  const start = git("rev-parse", "HEAD");
  const merge = (number, files) => {
    git("checkout", "--quiet", "-b", `pr-${number}`);
    for (const [file, text] of Object.entries(files)) write(file, text);
    git("add", "-A");
    git("commit", "--quiet", "-m", `change ${number}`);
    git("checkout", "--quiet", "main");
    git(
      "merge",
      "--quiet",
      "--no-ff",
      "-m",
      `Merge pull request #${number} from o/pr-${number}`,
      `pr-${number}`,
    );
    return git("rev-parse", "HEAD");
  };
  return { directory, git, merge, start };
}

const unitA = "ui:HimawariUITests/ApprovalsTests/testA";
const unitB = "e2e:HimawariUITests/EndToEndTests/testB";
const run = {
  id: "1",
  url: "https://github.com/o/r/actions/runs/1",
  startedAt: "2026-12-22T00:00:00Z",
};
const now = Date.parse("2026-12-22T01:00:00Z");

describe("这一轮测什么", () => {
  it("从上次全绿的提交算起；没有全绿过就全跑；没碰到就一条不跑", async () => {
    const { directory, git, merge, start } = repository();
    const seen = [];
    const scope = async (files) => {
      seen.push(files);
      return { client: files === null, e2e: files === null };
    };
    const state = emptyState();
    const head = merge(7, { "docs/a.md": "x\n" });
    const first = await planRound({ state, head, git: gitIn(directory), root, scope });
    expect(first.base).toBe(null);
    expect(first.units.length).toBeGreaterThan(100);
    expect(first.parts.flat().sort()).toEqual([...first.units].sort());

    state.rounds.push({ sha: "f".repeat(40), state: "green" }, { sha: start, state: "green" });
    state.rounds.push({ sha: head, state: "red", red: [{ unit: unitA }] });
    const later = merge(8, { "docs/b.md": "x\n" });
    expect(lastGreen(state, later, gitIn(directory))).toBe(start);
    const second = await planRound({ state, head: later, git: gitIn(directory), root, scope });
    expect(second.units).toEqual([]);
    expect(second.parts).toEqual([]);
    expect(seen).toEqual([null, ["docs/a.md", "docs/b.md"]]);
    expect(git("rev-parse", "HEAD")).toBe(later);
  });

  it("改了这套测试自己的程序，就整套再跑一遍", async () => {
    const { directory, merge, start } = repository();
    const head = merge(9, { "scripts/ci/main-iphone-locate.mjs": "1\n" });
    const state = { ...emptyState(), rounds: [{ sha: start, state: "green" }] };
    const plan = await planRound({
      state,
      head,
      git: gitIn(directory),
      root,
      scope: async () => ({ client: false, e2e: false }),
    });
    expect(plan.units.length).toBeGreaterThan(100);
  });

  it("上一轮红的都知道是谁弄坏的、之后又没碰 App，就不重跑同样的一轮；每晚那次照样从头测", async () => {
    const { directory, merge, start } = repository();
    const red = merge(10, { "clients/apple/App/Page.swift": "let title = 2\n" });
    const head = merge(11, { "packages/a.ts": "1\n" });
    const state = {
      ...emptyState(),
      rounds: [
        { sha: start, state: "green" },
        { sha: red, state: "red", red: [{ unit: unitA }] },
      ],
      broken: [{ unit: unitA, pull: 10 }],
    };
    const scope = async (files) => {
      const client = files?.some((file) => file.startsWith("clients/")) ?? true;
      return { client, e2e: false };
    };
    const asked = { state, head, git: gitIn(directory), root, scope };
    expect(await planRound(asked)).toBe(null);
    expect((await planRound({ ...asked, nightly: true })).base).toBe(start);
    expect((await planRound({ ...asked, state: { ...state, broken: [] } })).base).toBe(start);
    const fixed = merge(12, { "clients/apple/App/Page.swift": "let title = 3\n" });
    expect((await planRound({ ...asked, head: fixed })).units.length).toBeGreaterThan(50);
  });
});

describe("找出是哪次合并弄坏的", () => {
  const merges = Array.from({ length: 9 }, (_, index) => ({
    sha: `m${index}`,
    pull: 100 + index,
    files: [],
  }));
  const world = (brokenAt) => {
    const asked = [];
    return {
      asked,
      probe: async (commit, units) => {
        asked.push(commit);
        const parent = commit.endsWith("~1");
        const index =
          commit === "base" ? -1 : Number(commit.replace("~1", "").slice(1)) - (parent ? 1 : 0);
        return new Set(units.filter((unit) => index >= brokenAt[unit]));
      },
    };
  };

  it("两条测试被两次不同的合并弄坏，各找各的", async () => {
    const { probe, asked } = world({ [unitA]: 3, [unitB]: 7 });
    const found = await locateUnits({ units: [unitA, unitB], base: "base", merges, probe });
    expect(Object.fromEntries(found.map((entry) => [entry.unit, entry.culprit?.pull]))).toEqual({
      [unitA]: 103,
      [unitB]: 107,
    });
    expect(asked.length).toBeLessThan(10);
  });

  it("上次全绿的提交现在也红，就不怪任何一次合并", async () => {
    const { probe } = world({ [unitA]: -1 });
    const [entry] = await locateUnits({ units: [unitA], base: "base", merges, probe });
    expect(entry).toMatchObject({ culprit: null, why: "red-on-the-last-green-too" });
  });

  it("回头再测一次它的前一个合并也红，说明时好时坏，不怪它", async () => {
    let calls = 0;
    const probe = async (_commit, units) => {
      calls += 1;
      return new Set(calls === 1 ? [] : units);
    };
    const [entry] = await locateUnits({
      units: [unitA],
      base: "base",
      merges: merges.slice(0, 1),
      probe,
    });
    expect(entry).toMatchObject({ culprit: null, why: "comes-and-goes" });
  });

  it("时间不够、编不过、没有嫌疑时都不乱指", async () => {
    const { probe } = world({ [unitA]: 3 });
    const base = { units: [unitA], base: "base", merges, probe };
    let left = 1;
    expect((await locateUnits({ ...base, timeLeft: () => left-- > 0 }))[0]).toMatchObject({
      culprit: null,
      why: "out-of-time",
    });
    const broken = async () => {
      throw new Error("no build");
    };
    expect((await locateUnits({ ...base, probe: broken }))[0]).toMatchObject({ culprit: null });
    expect((await locateUnits({ ...base, merges: [] }))[0].why).toBe("no-suspect");
    expect((await locateUnits({ ...base, base: null }))[0].why).toBe("no-green-base");
  });

  it("界面测试只怀疑碰了 App 的合并，端到端也怀疑服务器的", () => {
    const { directory, merge, start } = repository();
    merge(1, { "clients/apple/App/Page.swift": "let title = 2\n" });
    merge(2, { "apps/agent-service/src/a.ts": "1\n" });
    const head = merge(3, { "docs/a.md": "1\n" });
    const between = mergesBetween(start, head, gitIn(directory));
    expect(between.map((each) => each.pull)).toEqual([1, 2, 3]);
    expect(suspectsFor([unitA], between).map((each) => each.pull)).toEqual([1]);
    expect(suspectsFor([unitB], between).map((each) => each.pull)).toEqual([1, 2]);
  });
});

describe("一轮的结论", () => {
  const plan = {
    base: "base",
    head: "h".repeat(40),
    known: [],
    units: [unitA, unitB],
    parts: [
      { name: "1", units: [unitA] },
      { name: "2", units: [unitB] },
    ],
  };
  const passed = (unit) => ({ unit, state: "passed", seconds: 5 });
  const failed = (unit) => ({ unit, state: "failed" });

  it("全过是全绿，用时记下来给下一轮分份用", () => {
    const result = concludeRound({
      plan,
      parts: new Map([
        ["1", [passed(unitA)]],
        ["2", [passed(unitB)]],
      ]),
      located: null,
    });
    expect(result).toMatchObject({ state: "green", red: [], flaky: [], seconds: { [unitA]: 5 } });
  });

  it("重跑就过的算时好时坏，整轮仍算绿", () => {
    const result = concludeRound({
      plan,
      parts: new Map([
        ["1", [failed(unitA)]],
        ["2", [passed(unitB)]],
      ]),
      rerun: [passed(unitA)],
      located: null,
    });
    expect(result).toMatchObject({ state: "green", flaky: [unitA] });
  });

  it("一份没有结果时不能算绿", () => {
    const parts = new Map([
      ["1", [passed(unitA)]],
      ["2", null],
    ]);
    expect(concludeRound({ plan, parts, located: null })).toMatchObject({
      state: "undecided",
      unrun: [unitB],
    });
  });

  it("时间用完没跑到的不算红、不去找是哪次合并，也不能算绿", () => {
    const left = (unit) => ({ unit, state: "left" });
    const parts = new Map([
      ["1", [failed(unitA)]],
      ["2", [left(unitB)]],
    ]);
    expect(
      concludeRound({ plan, parts, rerun: [passed(unitA), left(unitB)], located: null }),
    ).toMatchObject({ state: "undecided", red: [], broken: [], unrun: [unitB], flaky: [unitA] });
    expect(
      concludeRound({ plan, parts, rerun: [passed(unitA), passed(unitB)], located: null }),
    ).toMatchObject({ state: "green", flaky: [unitA], unrun: [] });
  });

  it("已知在修的那条不再去找是谁弄坏的，但整轮仍算红；修好了就划掉", () => {
    const known = { ...plan, known: [unitA] };
    const red = new Map([
      ["1", [failed(unitA)]],
      ["2", [passed(unitB)]],
    ]);
    expect(concludeRound({ plan: known, parts: red })).toMatchObject({ state: "red", broken: [] });
    const green = new Map([
      ["1", [passed(unitA)]],
      ["2", [passed(unitB)]],
    ]);
    expect(concludeRound({ plan: known, parts: green })).toMatchObject({ fixed: [unitA] });
  });
});

describe("红的原因已经有人查清时", () => {
  const plan = {
    base: "base",
    head: "h".repeat(40),
    known: [],
    units: [unitA, unitB],
    parts: [{ name: "1", units: [unitA, unitB] }],
  };
  const parts = new Map([
    [
      "1",
      [
        { unit: unitA, state: "failed" },
        { unit: unitB, state: "passed", seconds: 5 },
      ],
    ],
  ]);
  const since = "2026-12-23T00:00:00Z";
  const round = {
    runs: ["51162977000", "51162977607"],
    since,
    token: "",
    repository: "o/r",
    log: () => {},
  };
  const github = ({ main = [], pulls = [] }) => {
    const asked = [];
    const server = createServer((request, response) => {
      asked.push(request.url);
      const url = new URL(request.url, "http://x");
      const commits = (messages) =>
        messages.map((message) => ({ sha: "c".repeat(40), commit: { message } }));
      const pull = /\/pulls\/(\d+)\/commits$/u.exec(url.pathname)?.[1];
      const body = pull
        ? commits(pulls.find((each) => String(each.number) === pull).commits)
        : url.pathname.endsWith("/pulls")
          ? pulls.map(({ number }) => ({ number }))
          : url.pathname === "/repos/o/r/commits" && url.searchParams.get("since") === since
            ? commits(main)
            : null;
      response.statusCode = body ? 200 : 404;
      response.end(JSON.stringify(body));
    });
    return new Promise((ready) =>
      server.listen(0, "127.0.0.1", () => {
        open.push(server);
        ready({ api: `http://127.0.0.1:${server.address().port}`, asked });
      }),
    );
  };
  const open = [];
  afterEach(() => {
    for (const server of open.splice(0)) server.close();
  });

  it("开着的 PR 或合进 main 的提交认领了这次运行，就说得出是谁认领的、哪条事故", async () => {
    const line = "fix: x\n\nIncident-run: 51162977607 I-261223-abcd\n";
    const { api } = await github({
      pulls: [
        { number: 7, commits: ["x"] },
        { number: 1506, commits: ["y", line] },
      ],
    });
    expect(await roundClaim({ ...round, api })).toBe("#1506（I-261223-abcd）");
    const merged = await github({ main: ["x", line], pulls: [{ number: 7, commits: ["x"] }] });
    expect(await roundClaim({ ...round, api: merged.api })).toBe("ccccccccc（I-261223-abcd）");
  });

  it("没人认领、认领的是别的运行、只在正文里提到，都不算", async () => {
    const { api } = await github({
      main: ["fix: x\n\nIncident-run: 51077881936 I-261223-abcd\n"],
      pulls: [
        {
          number: 7,
          commits: ["fix: x\n\n看了运行 51162977607，还没查出原因\n\nIncident: I-261223-abcd\n"],
        },
      ],
    });
    expect(await roundClaim({ ...round, api })).toBe("");
  });

  it("GitHub 读不到时当作没人认领，照旧重跑和定位", async () => {
    const lines = [];
    const api = "http://127.0.0.1:1";
    expect(await roundClaim({ ...round, api, delays: [], log: (line) => lines.push(line) })).toBe(
      "",
    );
    expect(lines.join("\n")).toContain("MAIN_IPHONE_CLAIM_UNREADABLE");
  });

  it("这一轮仍算红，小结写清楚谁认领了、下一轮接着测；没认领的照旧说下一轮再找", () => {
    const claimed = concludeRound({ plan, parts, claim: "#1506（I-261223-abcd）" });
    expect(claimed).toMatchObject({
      state: "red",
      red: [unitA],
      broken: [{ unit: unitA, culprit: null, why: "claimed" }],
    });
    const summary = (result) =>
      roundSummary({ plan, result, next: emptyState(), errors: [], useless: [], minutes: 9 });
    expect(summary(claimed)).toContain("#1506（I-261223-abcd） 已经认领这次运行");
    expect(summary(claimed)).not.toContain("没定位出来");
    const unclaimed = concludeRound({ plan, parts, claim: "" });
    expect(unclaimed.broken).toMatchObject([{ why: "not-located" }]);
    expect(summary(unclaimed)).toContain("这次没定位出来");
  });
});

describe("在一台机器上接连重测几个旧版本", () => {
  const probeWith = (over = {}) => {
    const { directory, git, merge } = repository();
    const work = scratch();
    const before = git("rev-parse", "HEAD");
    const after = merge(5, { "clients/apple/App/Page.swift": "let title = 5\n" });
    const steps = [];
    const probe = createProbe({
      root: directory,
      work,
      simulator: "UDID",
      log: () => {},
      run: (command, args) => {
        steps.push([path.basename(command), ...args.filter((arg) => arg === "UDID")].join(" "));
        return over.run?.(command) ?? true;
      },
      suite: async ({ units }) => {
        steps.push("tests");
        return units.map((unit) => ({ unit, state: "passed" }));
      },
    });
    return { probe, steps, before, after };
  };
  const scroll = "scroll";

  it("第二次起，每次开测前先把模拟器清空：不清空的话 App 还登录着上一个测试服务器，24 条全被误判成红（运行 51162977607）", async () => {
    const { probe, steps, before, after } = probeWith();
    await probe(before, [scroll]);
    expect(steps).toEqual(["suite-build.sh", "tests"]);
    await probe(after, [scroll]);
    await probe(after, [scroll]);
    expect(steps.slice(2)).toEqual([
      "suite-build.sh",
      "empty-simulator.sh UDID",
      "tests",
      "empty-simulator.sh UDID",
      "tests",
    ]);
  });

  it("清空没做成就当机器坏了，不拿脏的模拟器接着测", async () => {
    const { probe, before, after, steps } = probeWith({
      run: (command) => !command.endsWith("empty-simulator.sh"),
    });
    await probe(before, [scroll]);
    await expect(probe(after, [scroll])).rejects.toThrow("MAIN_IPHONE_PROBE_SIMULATOR");
    expect(steps.filter((step) => step === "tests")).toHaveLength(1);
  });

  it("empty-simulator.sh 关机、抹掉、重新开机，再等到和第一台一样的状态", () => {
    const bin = scratch();
    const log = path.join(bin, "log");
    writeFileSync(path.join(bin, "xcrun"), `#!/usr/bin/env bash\necho "$*" >>"${log}"\n`, {
      mode: 0o755,
    });
    const said = execFileSync(
      path.join(root, "clients/apple/scripts/empty-simulator.sh"),
      ["UDID"],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          GITHUB_ACTIONS: "",
          PATH: `${bin}${path.delimiter}${process.env.PATH}`,
        },
      },
    );
    expect(said).toContain("IOS_SIMULATOR_EMPTIED UDID");
    expect(readFileSync(log, "utf8").trim().split("\n")).toEqual([
      "simctl shutdown UDID",
      "simctl erase UDID",
      "simctl boot UDID",
      "simctl bootstatus UDID -b",
    ]);
  });
});

describe("红了以后做什么", () => {
  const plan = { base: "b", head: "h", known: [], units: [unitA, unitB], parts: [] };
  const appMerge = { sha: "a".repeat(40), pull: 41, files: ["clients/apple/App/Page.swift"] };
  const serverMerge = {
    sha: "b".repeat(40),
    pull: 42,
    files: ["clients/apple/App/Page.swift", "apps/agent-service/src/a.ts"],
  };
  const result = (over) => ({
    state: "red",
    red: [],
    broken: [],
    fixed: [],
    flaky: [],
    unrun: [],
    seconds: {},
    ...over,
  });
  const recorder = (over = {}) => {
    const calls = [];
    return {
      calls,
      mergesSince: () => [],
      revertState: async () => "waiting",
      revert: async (value) => {
        calls.push(["revert", value.merge.pull, value.units]);
        return 900;
      },
      comment: async (number, body) => {
        calls.push(["comment", number, body]);
        return {};
      },
      incident: async ({ symptom }) => {
        calls.push(["incident", symptom]);
        return { id: "I-261222-aaaa", pull: 901 };
      },
      incidentClosed: () => false,
      ...over,
    };
  };

  it("只改了 App 的自动撤回并留言；连着服务器改的不撤，只留言让它马上修", async () => {
    const actions = recorder();
    const { next } = await settleRound({
      state: emptyState(),
      plan,
      result: result({
        red: [unitA, unitB],
        broken: [
          { unit: unitA, culprit: appMerge, why: "located" },
          { unit: unitB, culprit: serverMerge, why: "located" },
        ],
      }),
      now,
      run,
      actions,
    });
    expect(actions.calls.map((call) => call.slice(0, 2))).toEqual([
      ["revert", 41],
      ["comment", 41],
      ["comment", 42],
    ]);
    expect(actions.calls[1][2]).toContain("#900");
    expect(actions.calls[2][2]).toContain("没有自动撤回");
    expect(next.broken.map((entry) => [entry.unit, entry.pull, entry.revert])).toEqual([
      [unitA, 41, 900],
      [unitB, 42, null],
    ]);
    expect(next.rounds.at(-1).red).toEqual([
      { unit: unitA, pull: 41, culprit: appMerge.sha, revert: 900 },
      { unit: unitB, pull: 42, culprit: serverMerge.sha, revert: null },
    ]);
  });

  it("后面的合并已经又改过同样的文件、或者它自己就是撤回，不自动撤", () => {
    const later = [{ sha: "c".repeat(40), pull: 50, files: ["clients/apple/App/Page.swift"] }];
    expect(whyNotReverted({ merge: appMerge, later, reverts: [] })).toContain("#50");
    expect(whyNotReverted({ merge: appMerge, later: [], reverts: [41] })).toContain("来回打转");
    expect(whyNotReverted({ merge: appMerge, later: [], reverts: [] })).toBe(null);
    expect(revertsByProgram(["clients/apple/a.swift", "docs/a.md"])).toBe(true);
    expect(revertsByProgram(["docs/a.md"])).toBe(false);
    expect(revertsByProgram(["clients/apple/a.swift", "packages/x/src/a.ts"])).toBe(false);
    expect(revertsByProgram(["clients/apple/a.swift", "docs/product-vision.md"])).toBe(false);
  });

  it("没定位出来的不记成已知，下一轮会再找；全绿以后把已知的都划掉", async () => {
    const { next } = await settleRound({
      state: emptyState(),
      plan,
      result: result({
        red: [unitA],
        broken: [{ unit: unitA, culprit: null, why: "out-of-time" }],
      }),
      now,
      run,
      actions: recorder(),
    });
    expect(next.broken).toEqual([]);
    const cleared = await settleRound({
      state: { ...emptyState(), broken: [{ unit: unitA, at: run.startedAt, pull: 1 }] },
      plan,
      result: result({ state: "green" }),
      now,
      run,
      actions: recorder(),
    });
    expect(cleared.next.broken).toEqual([]);
  });

  it("撤回合进去以后还红，就不再当已知，下一轮重新定位；三小时没合进去就催一次", async () => {
    const entry = { unit: unitA, at: "2026-12-21T20:00:00Z", pull: 41, revert: 900 };
    const state = { ...emptyState(), broken: [entry] };
    const red = result({ red: [unitA] });
    const merged = await settleRound({
      state,
      plan,
      result: red,
      now,
      run,
      actions: recorder({ revertState: async () => "in-this-round" }),
    });
    expect(merged.next.broken).toEqual([]);
    const actions = recorder();
    const waiting = await settleRound({ state, plan, result: red, now, run, actions });
    expect(actions.calls.map((call) => call.slice(0, 2))).toEqual([["comment", 41]]);
    const again = recorder();
    await settleRound({ state: waiting.next, plan, result: red, now, run, actions: again });
    expect(again.calls).toEqual([]);
  });

  it("同一条一周内第二次时好时坏才开事故，开过的不重复开", async () => {
    const flaky = result({ state: "green", flaky: [unitA] });
    const first = recorder();
    const one = await settleRound({
      state: emptyState(),
      plan,
      result: flaky,
      now,
      run,
      actions: first,
    });
    expect(first.calls).toEqual([]);
    const second = recorder();
    const later = now + 24 * 3600_000;
    const two = await settleRound({
      state: one.next,
      plan,
      result: flaky,
      now: later,
      run,
      actions: second,
    });
    expect(second.calls.map((call) => call[0])).toEqual(["incident"]);
    const third = recorder();
    await settleRound({ state: two.next, plan, result: flaky, now: later, run, actions: third });
    expect(third.calls).toEqual([]);
    expect(recentFlaky(one.next, unitA, now + 8 * 24 * 3600_000)).toEqual([]);
  });

  const many = Array.from(
    { length: 24 },
    (_, index) => `e2e:HimawariUITests/EndToEndTests/testRed${index}`,
  );
  const flood = result({
    red: [...many, unitA],
    broken: [
      ...many.map((unit) => ({ unit, culprit: null, why: "red-on-the-last-green-too" })),
      { unit: unitA, culprit: null, why: "no-suspect" },
    ],
    flaky: [unitB],
  });
  const flakyBefore = {
    ...emptyState(),
    flaky: [
      {
        unit: unitB,
        at: "2026-12-21T01:00:00Z",
        sha: "e",
        run: "https://github.com/o/r/actions/runs/0",
      },
    ],
  };
  const fakeGitHub = (directory, pulls = {}) => {
    const bin = scratch();
    const log = path.join(bin, "calls.jsonl");
    writeFileSync(log, "");
    writeFileSync(
      path.join(bin, "gh"),
      `#!/usr/bin/env node
const { appendFileSync, readFileSync } = require("node:fs");
const args = process.argv.slice(2);
const input = args.includes("--input") ? JSON.parse(readFileSync(args[args.indexOf("--input") + 1], "utf8")) : null;
const endpoint = args.find((arg) => arg.startsWith("repos/"));
appendFileSync(${JSON.stringify(log)}, JSON.stringify({ endpoint, input }) + "\\n");
const pulls = ${JSON.stringify(pulls)};
const number = /pulls\\/(\\d+)$/.exec(endpoint)?.[1];
process.stdout.write(JSON.stringify(number ? pulls[number] : { number: 901 }));
`,
      { mode: 0o755 },
    );
    const remote = scratch();
    execFileSync("git", ["init", "--quiet", "--bare", remote]);
    execFileSync("git", ["remote", "add", "origin", remote], { cwd: directory });
    execFileSync("git", ["push", "--quiet", "origin", "main"], { cwd: directory });
    vi.stubEnv("PATH", `${bin}${path.delimiter}${process.env.PATH}`);
    return {
      calls: () =>
        readFileSync(log, "utf8")
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line)),
      branches: () =>
        execFileSync(
          "git",
          ["for-each-ref", "--format=%(refname:short)", "refs/heads/main-iphone"],
          {
            cwd: remote,
            encoding: "utf8",
          },
        )
          .split("\n")
          .filter(Boolean),
    };
  };

  it("一轮不管几条没过，只开一个登记 PR，每条都写在里面（2026-12-23 一轮开了 24 个，占满全部机器）", async () => {
    const { directory, git } = repository();
    const github = fakeGitHub(directory);
    const { next, errors } = await settleRound({
      state: flakyBefore,
      plan: { ...plan, head: git("rev-parse", "HEAD") },
      result: flood,
      now,
      run,
      actions: liveActions({ root: directory, repo: "o/r", now: new Date(now) }),
    });
    expect(errors).toEqual([]);
    const opened = github.calls().filter(({ endpoint }) => endpoint === "repos/o/r/pulls");
    expect(opened).toHaveLength(1);
    expect(github.branches()).toHaveLength(1);
    for (const unit of [...many, unitA, unitB])
      expect(opened[0].input.body).toContain(`- \`${unit.split("/").slice(1).join("/")}\``);
    expect(new Set(next.incidents.map((entry) => entry.id)).size).toBe(1);
    expect(next.incidents.map((entry) => entry.unit)).toEqual([...many, unitA, unitB]);
    expect(next.broken).toHaveLength(25);
  });

  it("登记 PR 还开着就不再开；没合就被关掉的，下一轮再红时重新登记", async () => {
    const { directory, git } = repository();
    const incidents = many.map((unit) => ({
      unit,
      at: run.startedAt,
      id: "I-261222-aaaa",
      pull: 7,
    }));
    const settle = (pull) => {
      const github = fakeGitHub(directory, { 7: pull });
      return settleRound({
        state: { ...emptyState(), incidents },
        plan: { ...plan, head: git("rev-parse", "HEAD") },
        result: result({ red: many, broken: flood.broken.slice(0, 24) }),
        now,
        run,
        actions: liveActions({ root: directory, repo: "o/r", now: new Date(now) }),
      }).then(() => {
        execFileSync("git", ["remote", "remove", "origin"], { cwd: directory });
        return github.calls().filter(({ endpoint }) => endpoint === "repos/o/r/pulls").length;
      });
    };
    expect(await settle({ state: "open", merged_at: null })).toBe(0);
    expect(await settle({ state: "closed", merged_at: "2026-12-22T00:30:00Z" })).toBe(0);
    expect(await settle({ state: "closed", merged_at: null })).toBe(1);
  });

  it("GitHub 接口出错时如实报错，状态照样留下", async () => {
    const { next, errors } = await settleRound({
      state: emptyState(),
      plan,
      result: result({
        red: [unitA],
        broken: [{ unit: unitA, culprit: appMerge, why: "located" }],
      }),
      now,
      run,
      actions: recorder({
        revert: async () => {
          throw new Error("502");
        },
      }),
    });
    expect(errors).toEqual(["撤回 #41: 502"]);
    expect(next.broken[0]).toMatchObject({ pull: 41, revert: null });
    const text = roundSummary({
      plan: { ...plan, head: "h".repeat(40), base: null },
      result: result({ red: [unitA] }),
      next,
      errors,
      useless: [],
      minutes: 70,
    });
    expect(text).toContain("ApprovalsTests/testA");
    expect(text).toContain("程序没做成");
  });
});

describe("真的在 git 里撤回", () => {
  it("代码和说明它的文档一起退回去，事故记录留着，带一条事故和一条“无”的更新说明，提交说明过得了钩子", () => {
    const { directory, git, merge } = repository();
    merge(40, { "docs/guide.md": "旧标题\n", "docs/assets/tokens.json": "1\n" });
    const sha = merge(41, {
      "docs/guide.md": "看 `clients/apple/App/New.swift`\n",
      "docs/assets/tokens.json": "2\n",
      "docs/adr/0001-new.md": "新方案\n",
      "clients/apple/App/Page.swift": "let title = 2\n",
      "clients/apple/App/New.swift": "let new = 1\n",
      "docs/incidents/I-261222-zzzz.md":
        "| 编号 | 日期 | 现象 | 根因 | 次数 | 门槛（文件或命令） | 状态 |\n| --- | --- | --- | --- | --- | --- | --- |\n| I-261222-zzzz | 2026-12-22 | 别的事故 | 在 `clients/apple/App/New.swift` | 2 | `clients/apple/App/New.swift` 里的断言 | 已落门槛 |\n",
    });
    const base = merge(43, { "apps/a.ts": "1\n" });
    const [found] = mergesBetween(`${sha}~1`, sha, gitIn(directory));
    const commit = commitIn({
      root: directory,
      base,
      branch: "main-iphone/revert-41",
      prepare: prepareRevert({ merge: found, units: [unitA], runUrl: run.url, now: new Date(now) }),
    });
    const show = (file) => git("show", `${commit}:${file}`);
    expect(show("clients/apple/App/Page.swift")).toBe("let title = 1");
    expect(() => show("clients/apple/App/New.swift")).toThrow();
    expect(show("docs/guide.md")).toBe("旧标题");
    expect(show("docs/assets/tokens.json")).toBe("1");
    expect(() => show("docs/adr/0001-new.md")).toThrow();
    expect(show("docs/incidents/I-261222-zzzz.md")).toContain("I-261222-zzzz");
    expect(show("apps/a.ts")).toBe("1");
    expect(show("clients/apple/Sources/HimawariManage/Changes/2026-12-22-revert-41.txt")).toBe(
      "无",
    );
    expect(git("rev-parse", "main")).toBe(base);

    git("checkout", "--quiet", "--detach", commit);
    const { incidents, errors } = checkIncidentGates({ root: directory });
    const added = incidents.find((incident) => incident.symptom.includes("#41"));
    const known = incidents.find((incident) => incident.id === "I-261222-zzzz");
    expect(errors.filter((error) => error.includes(added.id) || error.includes(known.id))).toEqual(
      [],
    );
    expect(added.state).toBe("已落门槛");
    expect(known.gate).toContain("clients/apple/App/New.swift");
    expect(known.gate).toContain("随 #41 撤回");
    expect(known.cause).toBe("在 `clients/apple/App/New.swift`");
    const counts = new Map(incidents.map((incident) => [incident.id, incident.count]));
    expect(checkCommitMessage(git("show", "-s", "--format=%B", commit), counts)).toEqual([]);
    expect(existsSync(path.join(directory, ".git/REVERT_HEAD"))).toBe(false);
  });

  it("只有文字说明和后来的改动冲突时，说明留后来的，代码照样撤", () => {
    const { directory, git, merge } = repository();
    merge(40, { "docs/guide.md": "一\n", "docs/gone.md": "一\n" });
    const sha = merge(41, {
      "clients/apple/App/Page.swift": "let title = 2\n",
      "docs/guide.md": "二\n",
      "docs/gone.md": "二\n",
    });
    const base = merge(42, { "docs/guide.md": "三\n", "docs/gone.md": null });
    const [found] = mergesBetween(`${sha}~1`, sha, gitIn(directory));
    const commit = commitIn({
      root: directory,
      base,
      branch: "x",
      prepare: prepareRevert({ merge: found, units: [unitA], runUrl: run.url, now: new Date(now) }),
    });
    expect(git("show", `${commit}:clients/apple/App/Page.swift`)).toBe("let title = 1");
    expect(git("show", `${commit}:docs/guide.md`)).toBe("三");
    expect(() => git("show", `${commit}:docs/gone.md`)).toThrow();
  });

  it("和后来的改动冲突时不硬撤", () => {
    const { directory, merge } = repository();
    const sha = merge(41, { "clients/apple/App/Page.swift": "let title = 2\n" });
    const base = merge(42, { "clients/apple/App/Page.swift": "let title = 3\n" });
    const [found] = mergesBetween(`${sha}~1`, sha, gitIn(directory));
    expect(
      commitIn({
        root: directory,
        base,
        branch: "x",
        prepare: prepareRevert({
          merge: found,
          units: [unitA],
          runUrl: run.url,
          now: new Date(now),
        }),
      }),
    ).toBe(null);
  });

  it("时好时坏的事故登记也是一个过得了检查的提交", () => {
    const { directory, git, start } = repository();
    const ids = [];
    const commit = commitIn({
      root: directory,
      base: start,
      branch: "main-iphone/incident-1",
      prepare: prepareIncident({ symptom: "某条时好时坏", cause: "待查", now: new Date(now), ids }),
    });
    expect(git("show", `${commit}:docs/incidents/${ids[0]}.md`)).toContain("某条时好时坏");
    expect(git("show", "-s", "--format=%B", commit)).toContain(`Incident: ${ids[0]}`);
  });
});

it("每一轮的结果存在单独的分支上，下一轮读得回来", () => {
  const { directory, git } = repository();
  const remote = scratch();
  execFileSync("git", ["init", "--quiet", "--bare", remote]);
  git("remote", "add", "origin", remote);
  const store = createStateStore({ cwd: directory });
  const empty = store.load();
  expect(empty).toEqual({ state: emptyState(), parent: null });
  const state = { ...emptyState(), seconds: { [unitA]: 3 } };
  store.save(state, empty.parent);
  const loaded = store.load();
  expect(loaded.state).toEqual(state);
  store.save({ ...state, seconds: { [unitA]: 4 } }, loaded.parent);
  expect(store.load().state.seconds[unitA]).toBe(4);
  expect(() => store.save(state, loaded.parent)).toThrow(/MAIN_IPHONE_GIT_FAILED push/u);
  expect(git("ls-remote", "origin", `refs/heads/${STATE_BRANCH}`)).not.toBe("");
});

it("[I-261231-4iyh] 两个分支同时演练各记各的进度，谁也不会领走或顶掉别人的活", () => {
  const { directory, git } = repository();
  const remote = scratch();
  execFileSync("git", ["init", "--quiet", "--bare", remote]);
  git("remote", "add", "origin", remote);
  const on = (name) =>
    createStateStore({ cwd: directory, branch: "rehearsal", file: stateFile(name) });
  const [measuring, booking] = [on("claude/project-thread-9fq2hs"), on("claude/audit-oldest")];
  const round = (id) => (state) => ({ ...state, current: { id } });
  measuring.change(round("52873347479"));
  expect(booking.load().state.current).toBe(null);
  booking.change(round("52869594415"));
  expect(measuring.load().state.current.id).toBe("52873347479");
  expect(booking.load().state.current.id).toBe("52869594415");
  const { env } = parseDocument(
    readFileSync(path.join(root, ".github/workflows/main-iphone.yml"), "utf8"),
  ).toJS();
  expect(env.MAIN_IPHONE_REHEARSAL).toBe(
    `\${{ github.ref != 'refs/heads/main' && github.ref_name || '' }}`,
  );
  expect(stateFile("")).toBe("state.json");
});

it("两次运行同时改进度，后到的先读最新的再改，两边都不丢", () => {
  const { directory, git } = repository();
  const remote = scratch();
  execFileSync("git", ["init", "--quiet", "--bare", remote]);
  git("remote", "add", "origin", remote);
  const store = createStateStore({ cwd: directory, branch: "rehearsal" });
  const other = createStateStore({ cwd: directory, branch: "rehearsal" });
  let interrupted = 0;
  const saved = store.change((state) => {
    if (interrupted === 0) {
      interrupted += 1;
      other.change((latest) => ({ ...latest, settledRuns: [...latest.settledRuns, "2"] }));
    }
    return { ...state, settledRuns: [...state.settledRuns, "1"] };
  });
  expect(saved.settledRuns).toEqual(["2", "1"]);
  expect(store.load().state.settledRuns).toEqual(["2", "1"]);
  const before = store.load().parent;
  store.change((state) => state);
  expect(store.load().parent).toBe(before);
  expect(git("ls-remote", "origin", `refs/heads/${STATE_BRANCH}`)).toBe("");
});

describe("main-iphone.yml", () => {
  const text = readFileSync(path.join(root, ".github/workflows/main-iphone.yml"), "utf8");
  const workflow = parseDocument(text, { uniqueKeys: true }).toJS();
  const mac = Object.entries(workflow.jobs).filter(([, job]) => job["runs-on"] === "xcode-27");

  it("审计和测速的机器也先关 Spotlight；审计等模拟器开完机、机器安静了才开始", () => {
    const runs = (id) => workflow.jobs[id].steps.map((step) => String(step.run ?? ""));
    const order = (id, parts) =>
      parts.map((part) => runs(id).findIndex((each) => each.includes(part)));
    for (const places of [
      order("audit", ["ready-simulator.sh", "suite-machine.sh", "audit-scenes.sh", "--report"]),
      order("scroll", ["spotlight-off.sh", "scroll-build.sh", "scroll-bench.sh"]),
    ]) {
      expect(places[0]).toBeGreaterThan(-1);
      expect(places).toEqual([...places].sort((one, other) => one - other));
    }
  });

  it("每台开模拟器的机器都先关 Spotlight、等安静，跑端到端的装好真浏览器", () => {
    for (const [, job] of mac.filter(([id]) => ["tests", "locate"].includes(id))) {
      const runs = job.steps.map((step) => String(step.run ?? ""));
      const at = (part) => runs.findIndex((each) => each.includes(part));
      expect(at("ready-simulator.sh")).toBeGreaterThan(-1);
      expect(at("playwright install chromium")).toBeGreaterThan(at("ready-simulator.sh"));
      expect(at("suite-machine.sh")).toBeGreaterThan(at("playwright install chromium"));
      expect(Math.max(at("iphone-suite.mjs"), at("main-iphone-locate.mjs"))).toBeGreaterThan(
        at("suite-machine.sh"),
      );
    }
    const ready = readFileSync(path.join(root, "clients/apple/scripts/ready-simulator.sh"), "utf8");
    expect(ready).toContain("spotlight-off.sh");
    const machine = readFileSync(path.join(root, "clients/apple/scripts/suite-machine.sh"), "utf8");
    expect(machine).toContain("wait-host-settled.sh");
  });

  it("合并前和合并后用同一个脚本编译，测的是同一种 App：只编这台机器的架构、本机临时签名", () => {
    const build = readFileSync(path.join(root, "clients/apple/scripts/suite-build.sh"), "utf8");
    expect(build).toContain('ARCHS="$(uname -m)"');
    expect(build).toContain("ONLY_ACTIVE_ARCH=YES");
    expect(build).toContain("CODE_SIGN_IDENTITY=- ");
    expect(build).toContain("HIMAWARI_ENTITLEMENTS_SUFFIX=.keychain-only");
    const apple = readFileSync(path.join(root, ".github/workflows/apple.yml"), "utf8");
    for (const workflowText of [text, apple])
      expect(workflowText).toContain("clients/apple/scripts/suite-build.sh");
  });
});
