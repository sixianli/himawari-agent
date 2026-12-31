import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseDocument } from "yaml";
import { canaryAgainstStalls } from "../../clients/apple/scripts/stall-diagnosis.mjs";
import { repositoryRoot } from "../../scripts/ci/contracts.mjs";

const scripts = path.join(repositoryRoot, "clients/apple/scripts");
const settle = path.join(scripts, "wait-host-settled.sh");
const spotlightOff = path.join(scripts, "spotlight-off.sh");
const diskThrottleOff = path.join(scripts, "disk-throttle-off.sh");

const busyAtE2eStart = "117 3.3";
const busyLater = "80 0";
const justBusy = "26 41.3";
const calm = "1 85.1";
const waitingOnDisk = "8 60.4 28";

function runSettle(scenario, extra = {}) {
  const directory = mkdtempSync(path.join(tmpdir(), "host-settle-"));
  const bin = path.join(directory, "bin");
  mkdirSync(bin);
  writeFileSync(path.join(directory, "scenario"), `${scenario.join("\n")}\n`);
  writeFileSync(path.join(directory, "cursor"), "0\n");
  writeFileSync(
    path.join(bin, "top"),
    [
      "#!/usr/bin/env bash",
      'case "$*" in *"-o mem"*) echo "PID    MEM    CMPRS  COMMAND"; echo "2031   262M   140M   SimRenderServer"; exit 0;; esac',
      `cursor=$(cat ${directory}/cursor)`,
      `echo $((cursor + 1)) >${directory}/cursor`,
      `row=$(sed -n "$((cursor + 1))p" ${directory}/scenario)`,
      `[ -n "$row" ] || row=$(tail -1 ${directory}/scenario)`,
      `echo "$row" >${directory}/row`,
      `idle=$(echo "$row" | cut -d' ' -f2)`,
      'case "$*" in',
      '  *"-o cpu"*)',
      '    for _ in 1 2; do echo "Processes: 700 total"; echo "PID    PPID COMMAND          %CPU MEM"; echo "1306   1    diskimagesiod    28.1 48M"; echo "114    1    mds              7.1  27M+"; done;;',
      `  *) echo "CPU usage: 50.0% user, 40.0% sys, 99.9% idle"; echo "CPU usage: 1.0% user, 1.0% sys, \${idle}% idle";;`,
      "esac",
    ].join("\n"),
  );
  writeFileSync(
    path.join(bin, "ps"),
    [
      "#!/usr/bin/env bash",
      `running=$(cut -d' ' -f1 ${directory}/row)`,
      'for _ in $(seq 1 "$running"); do echo "R"; done',
      `waiting=$(cut -d' ' -f3 ${directory}/row)`,
      `for _ in $(seq 1 "\${waiting:-0}"); do echo "Us"; done`,
      "echo S; echo S",
    ].join("\n"),
  );
  chmodSync(path.join(bin, "top"), 0o755);
  chmodSync(path.join(bin, "ps"), 0o755);
  const result = spawnSync("bash", [settle], {
    encoding: "utf8",
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, GITHUB_ACTIONS: "true", ...extra },
  });
  return {
    status: result.status,
    output: result.stdout + result.stderr,
    samples: Number(readFileSync(path.join(directory, "cursor"), "utf8")),
  };
}

describe("端到端开始前等机器安静下来", () => {
  it("运行 49632065185 开测时的状态（117 个进程在跑、CPU 空闲 3.3%）不放行，要连续 5 次安静才放行", () => {
    const result = runSettle([busyAtE2eStart, busyLater, justBusy, calm, calm, calm, calm, calm]);
    expect(result.status).toBe(0);
    expect(result.output).toMatch(
      /IOS_E2E_HOST_SETTLED waited_seconds=\d+ running=1 disk_waiting=0 cpu_idle_percent=85\.1/u,
    );
    expect(result.samples).toBe(8);
  });

  it("中间又忙起来就重新数：安静三次、忙一次、再安静五次，一共看 9 次", () => {
    const result = runSettle([calm, calm, calm, justBusy, calm, calm, calm, calm, calm]);
    expect(result.output).toContain("IOS_E2E_HOST_SETTLED");
    expect(result.samples).toBe(9);
  });

  it("出包运行 50888864233 开测时在跑 8 个、空闲 60.4%，但有 28 个卡在等磁盘：不放行，等它们退下去再数 5 次", () => {
    const result = runSettle([
      waitingOnDisk,
      waitingOnDisk,
      waitingOnDisk,
      waitingOnDisk,
      waitingOnDisk,
      calm,
    ]);
    expect(result.output).toMatch(
      /IOS_E2E_HOST_SETTLED waited_seconds=\d+ running=1 disk_waiting=0 cpu_idle_percent=85\.1/u,
    );
    expect(result.samples).toBe(10);
  });

  it("进程不多但 CPU 空闲只有 12%（真实那次是 0%~31% 来回）不算安静", () => {
    const result = runSettle(["2 12.0", "2 12.0", "2 12.0", "2 12.0", "2 12.0"], {
      HOST_SETTLE_LIMIT_SECONDS: "0",
    });
    expect(result.output).toContain("IOS_E2E_HOST_NOT_SETTLED");
  });

  it("等到上限还没安静：不拦下运行，打印最占 CPU 的进程，并写明这次卡顿可能来自机器", () => {
    const result = runSettle([busyAtE2eStart], { HOST_SETTLE_LIMIT_SECONDS: "0" });
    expect(result.status).toBe(0);
    expect(result.output).toMatch(
      /IOS_E2E_HOST_NOT_SETTLED waited_seconds=\d+ running=117 disk_waiting=0 cpu_idle_percent=3\.3 limit_seconds=0;/u,
    );
    expect(result.output).toContain("the machine did not go quiet");
    expect(result.output).toContain("IOS_E2E_HOST_BUSIEST");
    expect(result.output).toContain("diskimagesiod");
  });

  it("开始等之前先按实际占用（含被压缩的部分）列出最占内存的进程", () => {
    const result = runSettle([calm, calm, calm, calm, calm]);
    expect(result.output).toContain(
      "IOS_E2E_HOST_MEMORY_BEFORE_SETTLE 2031 262 140 SimRenderServer",
    );
    expect(result.samples).toBe(5);
  });

  it("一直没安静时每隔一段打印最占 CPU 的进程，好知道是谁拖着不放行", () => {
    const result = runSettle([busyAtE2eStart, busyLater, busyAtE2eStart, busyLater, calm], {
      HOST_SETTLE_REPORT_EVERY: "2",
      HOST_SETTLE_QUIET_SAMPLES: "1",
    });
    expect(result.output).toContain("IOS_E2E_HOST_SETTLED");
    expect(result.output).toMatch(/IOS_E2E_HOST_WAITING waited_seconds=\d+ .*diskimagesiod/u);
    expect(result.output).toMatch(/IOS_E2E_HOST_WAITING waited_seconds=\d+ .*mds/u);
  });

  it("不在 GitHub Actions 里什么都不做", () => {
    const result = spawnSync("bash", [settle], {
      encoding: "utf8",
      env: { ...process.env, GITHUB_ACTIONS: "" },
    });
    expect(result.status).toBe(0);
    expect(result.stdout).toBe("");
  });
});

function fakeTop(listing) {
  const directory = mkdtempSync(path.join(tmpdir(), "memory-top-"));
  const bin = path.join(directory, "bin");
  mkdirSync(bin);
  writeFileSync(
    path.join(bin, "top"),
    [
      "#!/usr/bin/env bash",
      'echo "Processes: 821 total, 3 running, 818 sleeping, 2543 threads"',
      'echo "PhysMem: 7019M used (1961M wired, 2749M compressor), 134M unused."',
      'echo ""',
      'echo "PID    MEM    CMPRS  COMMAND"',
      ...listing.map((row) => `echo "${row}"`),
    ].join("\n"),
  );
  chmodSync(path.join(bin, "top"), 0o755);
  return { ...process.env, PATH: `${bin}:${process.env.PATH}`, GITHUB_ACTIONS: "true" };
}

describe("按实际占用（含被压缩的部分）列出最占内存的进程", () => {
  it("把 top 的 MEM 和 CMPRS 换成 MB，带空格的进程名连成一个字段", () => {
    const result = spawnSync("bash", [path.join(scripts, "memory-by-process.sh"), "5"], {
      encoding: "utf8",
      env: fakeTop([
        "1043   1203M+ 820M   SWBBuildService",
        "30019  470M   12M    node",
        "2837   2G     1536M- Google Chrome He",
        "88     512K   0B     mdsync",
      ]),
    });
    expect(result.stdout.trim().split("\n")).toEqual([
      "1043 1203 820 SWBBuildService",
      "30019 470 12 node",
      "2837 2048 1536 Google_Chrome_He",
      "88 0 0 mdsync",
    ]);
  });
});

describe("开测前停掉闲着的 Xcode 编译服务", () => {
  it("只停编译服务，打印停掉了几个、各占多少内存；其他进程不动", async () => {
    const build = spawn("sleep", ["60"]);
    const other = spawn("sleep", ["60"]);
    const result = spawnSync("bash", [path.join(scripts, "stop-idle-build-services.sh")], {
      encoding: "utf8",
      env: fakeTop([
        `${build.pid}  1203M  820M   SWBBuildService`,
        `${other.pid}  470M   12M    node`,
      ]),
    });
    expect(result.stdout).toContain(
      "IOS_IDLE_BUILD_SERVICES_STOPPED count=1 footprint_mb=1203 compressed_mb=820 services=SWBBuildService:1203M",
    );
    const signal = await new Promise((resolve) =>
      build.once("exit", (_, received) => resolve(received)),
    );
    expect(signal).toBe("SIGTERM");
    expect(other.exitCode).toBe(null);
    expect(other.signalCode).toBe(null);
    other.kill();
  });

  it("没有闲着的编译服务时照常放行", () => {
    const result = spawnSync("bash", [path.join(scripts, "stop-idle-build-services.sh")], {
      encoding: "utf8",
      env: fakeTop(["30019  470M   12M    node"]),
    });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("IOS_IDLE_BUILD_SERVICES_STOPPED count=0");
  });

  it("模拟器开测前（等安静一开始）和端到端开测前都先停一次", () => {
    expect(readFileSync(settle, "utf8")).toContain("stop-idle-build-services.sh");
    const e2e = readFileSync(path.join(scripts, "e2e.sh"), "utf8");
    expect(e2e.indexOf("stop-idle-build-services.sh")).toBeGreaterThan(-1);
    expect(e2e.indexOf("stop-idle-build-services.sh")).toBeLessThan(
      e2e.indexOf('stall-snapshot.sh" "$$" start'),
    );
  });
});

describe("开机前关掉 Spotlight 索引", () => {
  function runSpotlightOff(environment) {
    const directory = mkdtempSync(path.join(tmpdir(), "spotlight-off-"));
    const bin = path.join(directory, "bin");
    mkdirSync(bin);
    writeFileSync(
      path.join(bin, "mdutil"),
      [
        "#!/usr/bin/env bash",
        `echo "$*" >>${directory}/calls`,
        `if [ -f ${directory}/off ]; then echo "/:"; echo "\tIndexing disabled."; else echo "/:"; echo "\tIndexing enabled."; fi`,
      ].join("\n"),
    );
    writeFileSync(
      path.join(bin, "sudo"),
      ["#!/usr/bin/env bash", `echo "sudo $*" >>${directory}/calls`, `touch ${directory}/off`].join(
        "\n",
      ),
    );
    chmodSync(path.join(bin, "mdutil"), 0o755);
    chmodSync(path.join(bin, "sudo"), 0o755);
    const result = spawnSync("bash", [spotlightOff], {
      encoding: "utf8",
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, ...environment },
    });
    let calls = "";
    try {
      calls = readFileSync(path.join(directory, "calls"), "utf8");
    } catch {}
    return { status: result.status, output: result.stdout + result.stderr, calls };
  }

  it("用 sudo 关掉所有卷的索引，并打印关之前和之后的状态", () => {
    const result = runSpotlightOff({ GITHUB_ACTIONS: "true" });
    expect(result.status).toBe(0);
    expect(result.calls).toContain("sudo mdutil -a -i off");
    expect(result.output).toMatch(
      /IOS_SPOTLIGHT_OFF exit=0 before=\[\/: \tIndexing enabled\. \] after=\[\/: \tIndexing disabled\. \]/u,
    );
  });

  it("不在 GitHub Actions 里不动本机设置", () => {
    const result = runSpotlightOff({ GITHUB_ACTIONS: "" });
    expect(result.status).toBe(0);
    expect(result.calls).toBe("");
    expect(result.output).toBe("");
  });

  it("ready-simulator.sh 在模拟器开机之前就关掉", () => {
    const ready = readFileSync(path.join(scripts, "ready-simulator.sh"), "utf8");
    const off = ready.indexOf("spotlight-off.sh");
    expect(off).toBeGreaterThan(-1);
    expect(off).toBeLessThan(ready.indexOf("xcrun simctl boot"));
  });
});

describe("[I-261227-vok9] 开机前关掉 macOS 对低优先级读盘的限制", () => {
  function runDiskThrottleOff(environment, { stuck = false } = {}) {
    const directory = mkdtempSync(path.join(tmpdir(), "disk-throttle-off-"));
    const bin = path.join(directory, "bin");
    mkdirSync(bin);
    writeFileSync(path.join(directory, "limit"), "1\n");
    writeFileSync(path.join(directory, "calls"), "");
    writeFileSync(
      path.join(bin, "sysctl"),
      [
        "#!/usr/bin/env bash",
        `echo "$*" >>${directory}/calls`,
        `case "$1" in -n) cat ${directory}/limit;; *=0) ${stuck ? "exit 1" : `echo 0 >${directory}/limit`};; esac`,
      ].join("\n"),
    );
    writeFileSync(path.join(bin, "sudo"), '#!/usr/bin/env bash\nexec "$@"\n');
    chmodSync(path.join(bin, "sysctl"), 0o755);
    chmodSync(path.join(bin, "sudo"), 0o755);
    const result = spawnSync("bash", [diskThrottleOff], {
      encoding: "utf8",
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, ...environment },
    });
    return {
      status: result.status,
      output: result.stdout + result.stderr,
      calls: readFileSync(path.join(directory, "calls"), "utf8"),
    };
  }

  it("关掉，并读回来确认关上了", () => {
    const result = runDiskThrottleOff({ GITHUB_ACTIONS: "true" });
    expect(result.status).toBe(0);
    expect(result.calls).toContain("debug.lowpri_throttle_enabled=0");
    expect(result.output).toContain("IOS_DISK_THROTTLE_OFF before=1 after=0");
  });

  it("关不掉就让作业当场失败，不带着限制开测（运行 52898067178 里扩展卡了 40 秒，关掉后 0.85 秒就动）", () => {
    const result = runDiskThrottleOff({ GITHUB_ACTIONS: "true" }, { stuck: true });
    expect(result.status).toBe(1);
    expect(result.output).toContain("IOS_DISK_THROTTLE_STILL_ON");
  });

  it("不在 GitHub Actions 里不动本机设置", () => {
    const result = runDiskThrottleOff({ GITHUB_ACTIONS: "" });
    expect(result.status).toBe(0);
    expect(result.calls).toBe("");
  });

  it("ready-simulator.sh 在模拟器开机之前就关掉，脚本出错时会停下", () => {
    const ready = readFileSync(path.join(scripts, "ready-simulator.sh"), "utf8");
    expect(ready).toContain("set -euo pipefail");
    const off = ready.indexOf('\n"$here/disk-throttle-off.sh"\n');
    expect(off).toBeGreaterThan(-1);
    expect(off).toBeLessThan(ready.indexOf("xcrun simctl boot"));
  });
});

describe("[I-261130-ltnr] 每个在模拟器上跑测试的 Mac 作业都先关 Spotlight 索引", () => {
  const directory = path.join(repositoryRoot, ".github/workflows");
  const jobs = readdirSync(directory)
    .filter((name) => /\.ya?ml$/u.test(name))
    .flatMap((name) => {
      const workflow = parseDocument(readFileSync(path.join(directory, name), "utf8")).toJS();
      return Object.entries(workflow.jobs ?? {}).map(([id, job]) => ({
        job: `${name}#${id}`,
        runs: (job.steps ?? []).map((step) => String(step.run ?? "")),
        spotlightLimits: (job.steps ?? [])
          .filter((step) => /spotlight-off\.sh|ready-simulator\.sh/u.test(String(step.run ?? "")))
          .map((step) => step["timeout-minutes"] ?? Number.POSITIVE_INFINITY),
      }));
    })
    .filter(({ runs }) =>
      runs.some((run) => /e2e\.sh|iphone-suite\.mjs|main-iphone-locate\.mjs/u.test(run)),
    );

  it("覆盖到合并前检查和合并后的整套测试", () => {
    expect(jobs.map(({ job }) => job).sort()).toEqual([
      "apple-screens.yml#screens",
      "apple.yml#iphone",
      "main-iphone.yml#locate",
      "main-iphone.yml#tests",
    ]);
  });

  it.each(jobs)(
    "$job 关索引排在开模拟器和编译之前（出包运行 50676124171、50888864233 漏了这一步）",
    ({ runs }) => {
      const off = runs.findIndex((run) => /spotlight-off\.sh|ready-simulator\.sh/u.test(run));
      const busy = runs.findIndex((run) =>
        /simctl boot|xcodebuild build|suite-build\.sh|suite-machine\.sh|unit-tests\.sh|iphone-suite\.mjs|main-iphone-locate\.mjs/u.test(
          run,
        ),
      );
      expect(off).toBeGreaterThanOrEqual(0);
      expect(off).toBeLessThan(busy);
    },
  );

  it.each(jobs)(
    "[I-261227-vok9] $job 开测之前用 ready-simulator.sh 准备机器，读盘限制才关得掉",
    ({ runs }) => {
      const ready = runs.findIndex((run) => run.includes("ready-simulator.sh"));
      const tested = runs.findIndex((run) =>
        /e2e\.sh|iphone-suite\.mjs|main-iphone-locate\.mjs/u.test(run),
      );
      expect(ready).toBeGreaterThanOrEqual(0);
      expect(ready).toBeLessThan(tested);
    },
  );

  it.each(jobs)(
    "$job 给关索引至少 5 分钟（运行 50980166039 关了 61 秒，1 分钟的时限把已经关成功的作业判失败）",
    ({ spotlightLimits }) => {
      expect(spotlightLimits.length).toBeGreaterThan(0);
      for (const limit of spotlightLimits) expect(limit).toBeGreaterThanOrEqual(5);
    },
  );
});

describe("在模拟器上开测之前先等机器安静", () => {
  const machine = readFileSync(path.join(scripts, "suite-machine.sh"), "utf8");
  const macSteps = ["apple.yml", "main-iphone.yml"].flatMap((name) =>
    Object.entries(
      parseDocument(
        readFileSync(path.join(repositoryRoot, ".github/workflows", name), "utf8"),
      ).toJS().jobs,
    )
      .filter(([, job]) =>
        (job.steps ?? []).some((step) =>
          /iphone-suite\.mjs|main-iphone-locate\.mjs/u.test(String(step.run)),
        ),
      )
      .map(([id, job]) => ({
        job: `${name}#${id}`,
        steps: job.steps,
        jobMinutes: job["timeout-minutes"],
      })),
  );

  it("每台机器只等一次，紧跟在模拟器开机完成之后，排在所有 UI 测试、滚动测速和端到端之前（2026-12-16 PR 1322 的滚动测速在开机后忙碌段跑，空闲主线程 CPU 34.6 超过 30）", () => {
    expect(machine.match(/wait-host-settled\.sh/gu)).toHaveLength(1);
    expect(machine.indexOf("simctl bootstatus")).toBeGreaterThan(-1);
    expect(machine.indexOf("simctl bootstatus")).toBeLessThan(
      machine.indexOf("wait-host-settled.sh"),
    );
    expect(macSteps).toHaveLength(3);
    for (const { job, steps } of macSteps) {
      const settle = steps.filter((step) => String(step.run).includes("suite-machine.sh"));
      expect(settle, job).toHaveLength(1);
      const tests = steps.findIndex((step) =>
        /iphone-suite\.mjs|main-iphone-locate\.mjs/u.test(String(step.run)),
      );
      expect(steps.indexOf(settle[0]), job).toBeLessThan(tests);
    }
  });

  it("步骤的超时比脚本自己的等待上限长，不会等到一半被掐断", () => {
    const longest = Number(
      /HOST_SETTLE_LIMIT_SECONDS:-(\d+)/u.exec(
        readFileSync(path.join(scripts, "wait-host-settled.sh"), "utf8"),
      )[1],
    );
    for (const { job, steps, jobMinutes } of macSteps) {
      const step = steps.find((each) => String(each.run).includes("suite-machine.sh"));
      const limit = Number(step.env?.HOST_SETTLE_LIMIT_SECONDS ?? longest);
      const minutes = step["timeout-minutes"] ?? jobMinutes;
      expect(minutes * 60, job).toBeGreaterThan(limit);
    }
  });

  it("e2e.sh 起会占 CPU 和内存的金丝雀，收尾停掉", () => {
    const e2e = readFileSync(path.join(scripts, "e2e.sh"), "utf8");
    expect(e2e).toContain('python3 -I "$here/host-canary.py" "$work/host-canary.log" "$stop"');
    expect(e2e).toContain('kill "$canary_pid"');
  });
});

describe("卡顿同一时段金丝雀有没有变慢", () => {
  const stall =
    "2026-12-15 21:34:56.824 E  Himawari[34363:77943] [win.siyi.himawari.app:main-thread-stall] main thread was busy for 36.5 s; rows=0/0";
  const reading = (second, cpu, touch, fsync) =>
    `2026-12-15 21:34:${String(second).padStart(2, "0")}.100 cpu_ms=${cpu} touch_ms=${touch} fsync_ms=${fsync}`;

  it("金丝雀照常每 2 秒一条：卡顿那段里数字和平时一样、没有空档", () => {
    const readings = [];
    for (let second = 0; second <= 58; second += 2) readings.push(reading(second, 30, 1, 2));
    const [row] = canaryAgainstStalls(stall, readings.join("\n"));
    expect(row).toMatchObject({
      pid: "34363",
      seconds: 36.5,
      cpu: 30,
      touch: 1,
      fsync: 2,
      silent: 0,
    });
    expect(row.typical).toEqual({ cpu: 30, touch: 1, fsync: 2 });
  });

  it("金丝雀自己在卡顿那段里隔了 20 秒没出声、读内存和写盘变慢：并排给出和平时的比", () => {
    const readings = [];
    for (let second = 0; second <= 58; second += 2) {
      if (second > 28 && second < 52) continue;
      readings.push(
        reading(
          second,
          second === 52 ? 900 : 30,
          second === 52 ? 4000 : 1,
          second === 52 ? 2500 : 2,
        ),
      );
    }
    const [row] = canaryAgainstStalls(stall, readings.join("\n"));
    expect(row.silent).toBeGreaterThan(18);
    expect(row).toMatchObject({ touch: 4000, fsync: 2500, cpu: 900 });
    expect(row.typical).toEqual({ cpu: 30, touch: 1, fsync: 2 });
  });
});

describe("e2e.sh 起好后端（含浏览器）以后、开测之前等机器安静", () => {
  const e2e = readFileSync(path.join(scripts, "e2e.sh"), "utf8");

  it("[I-261216-t02m] 在编译和后端就绪之后、test-without-building 之前，不分谁编的 App 都等一次", () => {
    const settles = e2e.split('"$here/wait-host-settled.sh"').length - 1;
    const settle = e2e.indexOf('"$here/wait-host-settled.sh"');
    expect(settles).toBe(1);
    expect(settle).toBeGreaterThan(e2e.indexOf("xcodebuild build-for-testing"));
    expect(settle).toBeGreaterThan(e2e.indexOf('echo "IOS_E2E_BACKEND $control"'));
    expect(settle).toBeLessThan(e2e.indexOf("test-without-building"));
    const lineStart = e2e.lastIndexOf("\n", settle) + 1;
    expect(e2e.slice(lineStart, settle)).toBe("");
  });
});
