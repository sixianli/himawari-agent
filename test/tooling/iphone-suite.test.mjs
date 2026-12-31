import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { findCrashes } from "../../clients/apple/scripts/app-crashes.mjs";
import {
  allUnits,
  blameCrashes,
  failing,
  judgeEndToEnd,
  judgePullRequestTests,
  judgeTests,
  kindOf,
  PIECE_MINUTES,
  reader,
  runUnits,
  SCROLL_ARGUMENTS,
  sampleBusyApp,
  splitUnits,
  stream,
  suiteReport,
  testOutcomes,
  trackedAppleFiles,
} from "../../scripts/ci/iphone-suite.mjs";

const root = path.resolve(import.meta.dirname, "../..");
const made = [];
const scratch = () => {
  const directory = mkdtempSync(path.join(tmpdir(), "iphone-suite-"));
  made.push(directory);
  return directory;
};
afterEach(() => {
  for (const directory of made.splice(0)) rmSync(directory, { recursive: true, force: true });
});

const line = (name, event, seconds) =>
  event === "started"
    ? `Test Case '-[HimawariUITests.${name}]' started.`
    : `Test Case '-[HimawariUITests.${name}]' ${event} (${seconds} seconds).`;

describe("整套 iPhone 测试的清单", () => {
  const units = allUnits(trackedAppleFiles(root), reader(root));

  it("从测试源码里数出来：界面测试、滚动测速、端到端都在，审计和截图不在", () => {
    const kinds = Map.groupBy(units, kindOf);
    expect(kinds.get("scroll")).toHaveLength(1);
    const swift = readFileSync(
      path.join(root, "clients/apple/App/UITests/EndToEndTests.swift"),
      "utf8",
    );
    expect(kinds.get("e2e")).toHaveLength((swift.match(/^ {4}func test\w+\(/gmu) ?? []).length);
    expect(kinds.get("ui").length).toBeGreaterThan(50);
    expect(units.filter((unit) => /AccessibilityAudit|e2e:.*Approvals/u.test(unit))).toEqual([]);
    expect(new Set(units).size).toBe(units.length);
  });

  it("改动没碰 App 时只剩端到端，都没碰时一条不跑", () => {
    const files = trackedAppleFiles(root);
    const read = reader(root);
    expect(new Set(allUnits(files, read, { client: false, e2e: true }).map(kindOf))).toEqual(
      new Set(["e2e"]),
    );
    expect(allUnits(files, read, { client: false, e2e: false })).toEqual([]);
  });

  const measured = Object.fromEntries(
    units.map((unit) => [unit, kindOf(unit) === "scroll" ? 870 : kindOf(unit) === "e2e" ? 63 : 35]),
  );
  const minutes = (part, seconds) => part.reduce((sum, unit) => sum + seconds[unit], 0) / 60;

  it("按上次的用时切成小份，每份连上准备约 25 分钟，一条不丢；要后端的和不要后端的不混在一起", () => {
    const parts = splitUnits(units, measured);
    expect(parts.flat().sort()).toEqual([...units].sort());
    for (const part of parts) {
      expect(minutes(part, measured)).toBeLessThanOrEqual(PIECE_MINUTES * 1.1);
      expect(new Set(part.map((unit) => kindOf(unit) === "e2e")).size).toBe(1);
    }
    const total = minutes(units, measured);
    expect(parts.length).toBeLessThanOrEqual(Math.ceil(total / PIECE_MINUTES) + 1);
    expect(splitUnits([], {})).toEqual([]);
  });

  it("用例多了就多切一份，不会把哪一份撑大；一条自己就超过一份的单独占一份", () => {
    const more = Array.from(
      { length: 40 },
      (_, index) => `ui:HimawariUITests/MoreTests/test${index}`,
    );
    const seconds = { ...measured, ...Object.fromEntries(more.map((unit) => [unit, 35])) };
    const before = splitUnits(units, measured);
    const after = splitUnits([...units, ...more], seconds);
    expect(after.length).toBeGreaterThan(before.length);
    for (const part of after)
      expect(minutes(part, seconds)).toBeLessThanOrEqual(PIECE_MINUTES * 1.1);
    const [huge, ...small] = more;
    const alone = splitUnits([huge, ...small], { ...seconds, [huge]: PIECE_MINUTES * 60 * 2 });
    expect(alone.find((part) => part.includes(huge))).toEqual([huge]);
  });

  it("还没有用时记录时也切成小份，新加的那条按平常的用时估", () => {
    const parts = splitUnits(units, {});
    expect(parts.length).toBeGreaterThan(3);
    expect(parts.flat().sort()).toEqual([...units].sort());
  });

  it("滚动测速仍然挡住数得清的次数，时间类数字只在有对照时比（PR 1187 的病根）", () => {
    const joined = SCROLL_ARGUMENTS.join(" ");
    for (const count of [
      "realistic.answerLayoutsBuiltWhileShowing=0",
      "sheet-memory.cellConfigures=0",
      "sheet-memory.cellSizings=0",
      "sheet-memory.pageBuilds=0",
      "sheet-her.pageBuilds=0",
      "sheet-memory.chatViewBuilds=1",
      "sheet-stack.coveredPageBuilds=0",
      "feed-other.chatViewBuilds=0",
      "feed-other.listUpdates=0",
      "feed-other.chatPartBuilds=0",
      "feed-redraw.chatPartBuilds=0",
      "feed-step.chatViewBuilds=0",
      "feed-step.listChanges=0",
      "feed-step.chatPartBuilds=0",
      "feed-progress.chatViewBuilds=0",
      "feed-progress.listChanges=0",
      "feed-progress.chatPartBuilds=0",
      "feed-work.chatViewBuilds=0",
      "realistic.mostSizingsOfOneRow=1",
      "realistic.mostRowsBuiltForOlder=2",
      "realistic.jumpButtonsBuilt=0",
    ])
      expect(joined).toContain(count);
    for (const measured of ["--max-over-baseline", "--max-main-cpu", "--max-worst-ms"])
      expect(joined).toContain(measured);
  });
});

describe("从 xcodebuild 的输出判每一条", () => {
  const asked = [
    "ui:HimawariUITests/ApprovalsTests/testA",
    "ui:HimawariUITests/ApprovalsTests/testB",
  ];

  it("过的记用时，红的记红", () => {
    const log = [
      line("ApprovalsTests testA", "started"),
      line("ApprovalsTests testA", "passed", "35.904"),
      line("ApprovalsTests testB", "started"),
      line("ApprovalsTests testB", "failed", "12.1"),
    ].join("\n");
    expect(judgeTests(asked, log, 65)).toEqual([
      { unit: asked[0], state: "passed", seconds: 35.904 },
      { unit: asked[1], state: "failed", seconds: 12.1 },
    ]);
  });

  it("中途断掉的和没轮到跑的都算红，不会漏报", () => {
    const log = line("ApprovalsTests testA", "started");
    expect(judgeTests(asked, log, 65).map((result) => [result.state, result.why])).toEqual([
      ["failed", "没有跑完"],
      ["failed", "没有轮到跑"],
    ]);
  });

  it("App 崩了重启后又跑过同一条，之前那次真失败不会被盖掉", () => {
    const outcomes = testOutcomes(
      [
        line("ApprovalsTests testA", "failed", "3.0"),
        line("ApprovalsTests testA", "passed", "4.0"),
      ].join("\n"),
    );
    expect(outcomes.get("HimawariUITests/ApprovalsTests/testA").state).toBe("failed");
  });

  it("端到端每条都过、但整步的卡顿检查没过，也要报红", () => {
    const unit = "e2e:HimawariUITests/EndToEndTests/testA";
    const log = line("EndToEndTests testA", "passed", "20");
    expect(failing(judgeEndToEnd([unit], log, 0))).toEqual([]);
    expect(failing(judgeEndToEnd([unit], log, 1))).toEqual(["e2e:*"]);
    expect(failing(judgeEndToEnd(["e2e:*"], log, 0))).toEqual([]);
  });
});

describe("合并前只跑本 PR 改到的几条", () => {
  const asked = [
    "ui:HimawariUITests/ApprovalsTests/testA",
    "ui:HimawariUITests/ApprovalsTests/testB",
    "ui:HimawariUITests/ApprovalsTests/testC",
  ];

  it("时间到了还没跑完的留给合并后，不算红；时间到之前已经红的照样拦", () => {
    const log = [
      line("ApprovalsTests testA", "failed", "9"),
      line("ApprovalsTests testB", "started"),
    ].join("\n");
    const results = judgePullRequestTests(asked, log, { status: 137, outOfTime: true });
    expect(results.map((result) => result.state)).toEqual(["failed", "left", "left"]);
    expect(failing(results)).toEqual([asked[0]]);
  });

  it("不是因为时间到了而断掉的，没跑到的仍然算红，不会当成通过", () => {
    const log = line("ApprovalsTests testA", "passed", "9");
    const results = judgePullRequestTests(asked, log, { status: 65, outOfTime: false });
    expect(results.map((result) => result.state)).toEqual(["passed", "failed", "failed"]);
  });

  it("挑出来的测试根本不存在时算红，不会什么都没测也显示通过", () => {
    const log = line("ApprovalsTests testA", "passed", "9");
    const results = judgePullRequestTests(asked.slice(0, 2), log, { status: 0, outOfTime: false });
    expect(results.map((result) => result.state)).toEqual(["passed", "failed"]);
    expect(results[1].why).toBe("没有这条测试");
  });

  it("轮到它时已经没有时间，一条都不跑、全部留给合并后", async () => {
    const outcome = await stream("bash", ["-c", "exit 0"], { cwd: root, limitMs: 0 });
    expect(judgePullRequestTests(asked, outcome.log, outcome).map(({ state }) => state)).toEqual([
      "left",
      "left",
      "left",
    ]);
  });
});

describe("App 主线程长时间忙时留下调用栈（9 月那次忙 30 秒没抓到原因）", () => {
  it("界面测试期间在 Mac 上一直看着，写进这台机器的结果目录；测完停掉，别的系统上不起", () => {
    const started = [];
    const killed = [];
    const start = (command, args, options) => {
      started.push({ command, args, options });
      return { pid: 4_194_304, on: () => {}, kill: (signal) => killed.push(signal) };
    };
    const stop = sampleBusyApp({ root, work: "/work", platform: "darwin", start });
    expect(started).toHaveLength(1);
    expect(started[0].args).toEqual([
      "clients/apple/scripts/sample-busy-app.sh",
      "/work/busy-samples",
    ]);
    stop();
    expect(killed).toEqual(["SIGKILL"]);
    sampleBusyApp({ root, work: "/work", platform: "linux", start })();
    expect(started).toHaveLength(1);
  });
});

describe("在一台机器上跑一份", () => {
  const units = [
    "ui:HimawariUITests/ApprovalsTests/testA",
    "scroll",
    "e2e:HimawariUITests/EndToEndTests/testB",
    "e2e:HimawariUITests/EndToEndTests/testC",
  ];
  const prepared = () => {
    const derived = scratch();
    const products = path.join(derived, "Build/Products");
    mkdirSync(products, { recursive: true });
    writeFileSync(path.join(products, "Himawari_iphonesimulator26.2-arm64.xctestrun"), "");
    return derived;
  };

  it("三种测试都用同一份编好的 App，端到端只跑点名的几条", async () => {
    const calls = [];
    const results = await runUnits({
      units,
      root,
      derived: prepared(),
      simulator: "SIM",
      work: scratch(),
      crashReportWaitMs: 0,
      run: async (command, args, options) => {
        calls.push({ command, args, env: options.env });
        if (command === "xcodebuild")
          return { status: 0, log: line("ApprovalsTests testA", "passed", "9") };
        if (args[0].endsWith("scroll-bench.sh")) return { status: 1, log: "" };
        return {
          status: 0,
          log: `${line("EndToEndTests testB", "passed", "9")}\n${line("EndToEndTests testC", "passed", "9")}`,
        };
      },
    });
    expect(failing(results)).toEqual(["scroll"]);
    expect(results).toHaveLength(4);
    expect(calls[0].args).toContain("-only-testing:HimawariUITests/ApprovalsTests/testA");
    expect(calls[2].env.HIMAWARI_E2E_ONLY).toBe(
      "HimawariUITests/EndToEndTests/testB HimawariUITests/EndToEndTests/testC",
    );
    expect(calls[2].env.HIMAWARI_E2E_XCTESTRUN).toBe(
      calls[0].args[calls[0].args.indexOf("-xctestrun") + 1],
    );
  });

  it("端到端跑到时间被停掉：日志里已经出结果的照记，没跑完和没轮到的留着再跑，不算红", async () => {
    const work = scratch();
    const results = await runUnits({
      units: ["ui:HimawariUITests/ApprovalsTests/testA", ...units.slice(2), `${units[3]}Later`],
      root,
      derived: prepared(),
      simulator: "SIM",
      work,
      crashReportWaitMs: 0,
      run: async (command) => {
        if (command === "xcodebuild")
          return { status: 0, log: line("ApprovalsTests testA", "passed", "9") };
        mkdirSync(path.join(work, "ios-e2e"));
        writeFileSync(
          path.join(work, "ios-e2e/test.log"),
          [
            line("EndToEndTests testB", "started"),
            line("EndToEndTests testB", "failed", "301"),
            line("EndToEndTests testC", "started"),
          ].join("\n"),
        );
        return { status: 1, log: "IOS_E2E_BACKEND ready\n", outOfTime: true };
      },
    });
    expect(results.map(({ unit, state }) => [unit.split("/").at(-1), state])).toEqual([
      ["testA", "passed"],
      ["testB", "failed"],
      ["testC", "left"],
      ["testCLater", "left"],
    ]);
    expect(failing(results)).toEqual([units[2]]);
  });

  it("界面测试到时间被停掉，没轮到的也留着再跑", async () => {
    const [unit] = units;
    const results = await runUnits({
      units: [unit, `${unit}Later`],
      root,
      derived: prepared(),
      simulator: "SIM",
      work: scratch(),
      crashReportWaitMs: 0,
      run: async () => ({
        status: 1,
        log: line("ApprovalsTests testA", "passed", "9"),
        outOfTime: true,
      }),
    });
    expect(results.map(({ state }) => state)).toEqual(["passed", "left"]);
  });

  it("卡住的命令到时间连同它起的子进程一起停掉，不留在机器上", async () => {
    const { status } = await stream("bash", ["-c", "sleep 60 & sleep 60"], {
      cwd: root,
      limitMs: 300,
    });
    expect(status).not.toBe(0);
    expect((await stream("bash", ["-c", "true"], { cwd: root, limitMs: 0 })).status).toBe(1);
  });
});

describe("App 闪退算到当时在跑的那一条头上 [I-261222-m73d]", () => {
  const [recorded] = findCrashes(path.join(root, "test/tooling/fixtures/app-crashes"));
  const at = Date.parse(recorded.crash.at);
  const steps = [
    {
      prefix: "ui:",
      unit: "ui:HimawariUITests/ATests/testA",
      from: at - 9000,
      started: [
        { id: "HimawariUITests/ATests/testA", at: at - 8000 },
        { id: "HimawariUITests/ATests/testB", at: at - 1000 },
        { id: "HimawariUITests/ATests/testC", at: at + 1000 },
      ],
    },
    { prefix: "", unit: "scroll", from: at + 5000, started: [] },
  ];
  const passed = ["testA", "testB", "testC"].map((name) => ({
    unit: `ui:HimawariUITests/ATests/${name}`,
    state: "passed",
  }));
  const moved = (ms) => ({
    ...recorded,
    crash: { ...recorded.crash, at: new Date(at + ms).toISOString() },
  });

  it("用例自己报通过，闪退时在跑的那条也记红，写明是闪退；别的不受牵连", () => {
    const blamed = blameCrashes(passed, steps, [recorded]);
    expect(failing(blamed)).toEqual(["ui:HimawariUITests/ATests/testB"]);
    expect(blamed[1].why).toContain("App 闪退：EXC_BAD_ACCESS SIGSEGV");
  });

  it("滚动测速时闪退算滚动测速红；开测前就闪退算第一条红，不会没人认", () => {
    const scroll = [...passed, { unit: "scroll", state: "passed" }];
    expect(failing(blameCrashes(scroll, steps, [moved(6000)]))).toEqual(["scroll"]);
    expect(failing(blameCrashes(passed, steps, [moved(-8500)]))).toEqual([
      "ui:HimawariUITests/ATests/testA",
    ]);
  });

  it("没有闪退时结果原样不动", () => {
    expect(blameCrashes(passed, steps, [])).toEqual(passed);
  });

  it("真跑一遍：读输出记下每条几点开始，闪退报告留进产物", async () => {
    const work = scratch();
    const derived = scratch();
    mkdirSync(path.join(derived, "Build/Products"), { recursive: true });
    writeFileSync(path.join(derived, "Build/Products/Himawari_x.xctestrun"), "");
    const script = [
      `echo "${line("ATests testA", "started")}"; sleep 0.4`,
      `echo "${line("ATests testA", "passed", "1")}"; echo "${line("ATests testB", "started")}"; sleep 0.4`,
      `echo "${line("ATests testB", "passed", "1")}"`,
    ].join("; ");
    let since;
    const results = await runUnits({
      units: ["ui:HimawariUITests/ATests/testA", "ui:HimawariUITests/ATests/testB"],
      root,
      derived,
      simulator: "SIM",
      work,
      run: (_command, _args, options) => stream("bash", ["-c", script], options),
      crashReportWaitMs: 0,
      crashesSince: (from) => {
        since = from;
        const during = new Date(from + 200).toISOString();
        return [{ ...recorded, crash: { ...recorded.crash, at: during } }];
      },
    });
    expect(Date.now() - since).toBeGreaterThan(700);
    expect(failing(results)).toEqual(["ui:HimawariUITests/ATests/testA"]);
    expect(readdirSync(path.join(work, "app-crashes"))).toEqual([path.basename(recorded.file)]);
  });
});

it("e2e.sh 能直接用编好的测试包，也能一次点名好几条", () => {
  const script = readFileSync(path.join(root, "clients/apple/scripts/e2e.sh"), "utf8");
  expect(script).toContain('tested=(-xctestrun "$HIMAWARI_E2E_XCTESTRUN")');
  expect(script).toContain('selected+=("-only-testing:$each")');
});

describe("只红了已知等修的几条，也要留下能查的结果包", () => {
  const unit = (name) => `e2e:HimawariUITests/EndToEndTests/${name}`;
  const known = new Set([unit("testKnown")]);
  const step = (name) =>
    parse(
      readFileSync(path.join(root, ".github/workflows/main-iphone.yml"), "utf8"),
    ).jobs.tests.steps.find((each) => each.name?.startsWith(name));

  it("已知的红了：这一份不算红，但照样报出红了几条", () => {
    const report = suiteReport({
      results: [
        { unit: unit("testKnown"), state: "failed", why: "没等到回答" },
        { unit: unit("testFine"), state: "passed" },
      ],
      known,
    });
    expect(report).toMatchObject({ failed: 1, exitCode: 0 });
    expect(report.lines[0]).toContain("（已知，等修）");
  });

  it("新红的这一份算红；全过的报 0 条", () => {
    const results = [{ unit: unit("testNew"), state: "failed" }];
    expect(suiteReport({ results, known })).toMatchObject({ failed: 1, exitCode: 1 });
    expect(
      suiteReport({ results: [{ unit: unit("testFine"), state: "passed" }], known }),
    ).toMatchObject({ failed: 0, exitCode: 0 });
  });

  it("工作流按红了几条决定留不留，不看这一步成没成功", () => {
    const suite = step("跑领到的这一份");
    expect(suite.run).toContain("scripts/ci/iphone-suite.mjs");
    const keep = step("红了就保存测试结果包和日志");
    expect(keep.if).toContain("!cancelled()");
    expect(keep.if).toContain(`steps.${suite.id}.outputs.failed != '0'`);
    expect(keep.with.path).toMatch(/\/suite$/u);
  });
});
