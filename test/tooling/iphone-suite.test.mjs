import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { findCrashes } from "../../clients/apple/scripts/app-crashes.mjs";
import {
  allUnits,
  blameCrashes,
  failing,
  judgeEndToEnd,
  judgeTests,
  kindOf,
  reader,
  runUnits,
  SCROLL_ARGUMENTS,
  splitUnits,
  stream,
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

  it("按上次的用时分成两份，端到端始终在同一台机器上，一条不丢", () => {
    const seconds = Object.fromEntries(
      units.map((unit) => [
        unit,
        kindOf(unit) === "scroll" ? 960 : kindOf(unit) === "e2e" ? 60 : 28,
      ]),
    );
    const parts = splitUnits(units, seconds);
    expect(parts).toHaveLength(2);
    expect(parts.flat().sort()).toEqual([...units].sort());
    expect(parts.filter((part) => part.some((unit) => kindOf(unit) === "e2e"))).toHaveLength(1);
    const loads = parts.map((part) => part.reduce((sum, unit) => sum + seconds[unit], 0));
    expect(Math.abs(loads[0] - loads[1])).toBeLessThan(120);
  });

  it("还没有用时记录时，端到端单独一份", () => {
    const parts = splitUnits(units, {});
    expect(parts.map((part) => new Set(part.map(kindOf)))).toEqual([
      new Set(["ui", "scroll"]),
      new Set(["e2e"]),
    ]);
    expect(splitUnits([], {})).toEqual([]);
  });

  it("滚动测速的场景和上限与 PR 上那一步一样", () => {
    const apple = readFileSync(path.join(root, ".github/workflows/apple.yml"), "utf8");
    for (const argument of SCROLL_ARGUMENTS) expect(apple).toContain(argument);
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

  it("卡住的命令到时间连同它起的子进程一起停掉，没跑到的算红", async () => {
    const started = Date.now();
    const { status } = await stream("bash", ["-c", "sleep 60 & sleep 60"], {
      cwd: root,
      limitMs: 300,
    });
    expect(status).not.toBe(0);
    expect(Date.now() - started).toBeLessThan(10_000);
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
