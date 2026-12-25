import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  cpuOverRun,
  diagnose,
  heldUpSeconds,
  readSample,
  readSnapshots,
  stallsAgainstHeartbeat,
} from "../../clients/apple/scripts/stall-diagnosis.mjs";
import { repositoryRoot } from "../../scripts/ci/contracts.mjs";

const fixture = (name) =>
  readFileSync(path.join(repositoryRoot, "test/tooling/fixtures/ios-e2e-stalls", name), "utf8");
const script = (name) => path.join(repositoryRoot, "clients/apple/scripts", name);

const runningMainThread = [
  "Analysis of sampling Himawari (pid 1) every 1 millisecond",
  "Date/Time:       2026-12-14 21:08:59.239 +0000",
  "Call graph:",
  "    40 Thread_1   DispatchQueue_1: com.apple.main-thread  (serial)",
  "    + 40 start  (in dyld) + 6992  [0x1]",
  "    +   30 -[UIApplication _run]  (in UIKitCore) + 776  [0x2]",
  "    +   10 swift_getTypeByMangledName  (in libswiftCore.dylib) + 4  [0x3]",
  "    5 Thread_2",
  "    + 5 __workq_kernreturn  (in libsystem_kernel.dylib) + 8  [0x4]",
  "",
  "Total number in stack (recursive counted multiple, when >=5):",
].join("\n");

const harnessMainThread = [
  "Analysis of sampling Himawari (pid 1) every 1 millisecond",
  "Date/Time:       2026-12-14 23:49:49.423 +0000",
  "Call graph:",
  "    100 Thread_1: Main Thread   DispatchQueue_<multiple>",
  "    + 100 start  (in dyld) + 6992  [0x1]",
  "    +   60 __CFRunLoopDoBlocks  (in CoreFoundation) + 340  [0x2]",
  "    +     60 __XCTPerformOnMainRunLoop_block_invoke  (in XCTAutomationSupport) + 392  [0x3]",
  "    +       60 -[XCTElementQuery matchingSnapshots]  (in XCTAutomationSupport) + 1  [0x4]",
  "    +         60 pread  (in libsystem_kernel.dylib) + 8  [0x5]",
  "    +   40 __CFRunLoopServiceMachPort  (in CoreFoundation) + 156  [0x6]",
  "    +     40 mach_msg2_trap  (in libsystem_kernel.dylib) + 8  [0x7]",
  "",
  "Total number in stack (recursive counted multiple, when >=5):",
].join("\n");

describe("端到端里主线程卡住时的现场判断", () => {
  it("主线程标成“Main Thread”（不带 com.apple.main-thread）时也认得，并算出花在测试自己的界面查询里的比例", () => {
    expect(readSample(harnessMainThread)).toMatchObject({
      state: "waiting",
      samples: 100,
      harnessShare: 0.6,
      leaf: { name: "pread", image: "libsystem_kernel.dylib" },
    });
  });

  it("运行 49385494429 里 36.1 秒那次的采样：整张调用图是空的，判断为 empty，不是“没有信息”", () => {
    const sample = readSample(fixture("empty-sample.txt"));
    expect(sample).toMatchObject({
      state: "empty",
      samples: 0,
      leaf: null,
      intervalMilliseconds: 1,
    });
    expect(sample.startedAt).toBe(Date.parse("2026-12-14T21:08:59.239Z"));
  });

  it("同一次运行里另一次采样：主线程停在内核等待里，判断为 waiting，并给出采到的次数", () => {
    expect(readSample(fixture("waiting-sample.txt"))).toMatchObject({
      state: "waiting",
      samples: 188,
      leaf: { name: "mach_msg2_trap", image: "libsystem_kernel.dylib" },
    });
  });

  it("主线程在跑 App 或框架代码时判断为 running，取次数最多的那一帧", () => {
    expect(readSample(runningMainThread)).toMatchObject({
      state: "running",
      samples: 40,
      leaf: { name: "-[UIApplication _run]", image: "UIKitCore" },
    });
  });

  it("现场脚本在缺这些命令的机器上也跑完、退出码 0，并按块写出各项", () => {
    const run = spawnSync("bash", [script("stall-snapshot.sh"), String(process.pid), "during"], {
      encoding: "utf8",
    });
    expect(run.status).toBe(0);
    const [snapshot] = readSnapshots(run.stdout);
    expect(snapshot).toMatchObject({
      label: "during",
      pid: String(process.pid),
    });
    expect(snapshot.host).toMatchObject({
      load1: null,
      ncpu: null,
      memoryFreePercent: null,
    });
    expect(run.stdout).toContain("END_SNAPSHOT label=during");
  });

  it("命令行：把采样、两次现场和机器负载记录并在一起，不写死任何阈值，数字原样打出来", () => {
    const directory = mkdtempSync(path.join(tmpdir(), "stall-diagnosis-"));
    writeFileSync(path.join(directory, "stall-22002-1.log"), fixture("empty-sample.txt"));
    writeFileSync(
      path.join(directory, "stall-22002-1-load.log"),
      [
        "SNAPSHOT label=during at=2026-12-14T21:08:59Z pid=22002",
        "HOST ncpu=4 memsize=8589934592 loadavg=7.50 6.20 4.10",
        "HOST_MEMORY_FREE_PERCENT 12",
        "PROCESS 22002 1724 S 0.0 0:03.00 0:34.00 180000",
        "PROCESS_THREADS",
        "TOP",
        "  CPU usage: 4.28% user, 7.14% sys, 88.57% idle",
        "END_SNAPSHOT label=during",
        "SAMPLE seconds=5 started=2026-12-14T21:08:59Z ended=2026-12-14T21:09:04Z",
        "SNAPSHOT label=after at=2026-12-14T21:09:06Z pid=22002",
        "PROCESS 22002 1724 U 0.0 0:03.70 0:41.00 181000",
        "END_SNAPSHOT label=after",
      ].join("\n"),
    );
    writeFileSync(
      path.join(directory, "load-timeline.log"),
      [
        "at=2026-12-14T21:08:50Z load=6.1,5.0,3.9 mem_free_percent=15 app_pid=22002 app=S,0:02.10,170000",
        "at=2026-12-14T21:08:55Z load=7.2,5.4,4.0 mem_free_percent=13 app_pid=22002 app=S,0:03.00,180000",
        "at=2026-12-14T21:09:30Z load=3.0,4.0,3.9 mem_free_percent=30 app_pid=22002 app=S,0:04.00,181000",
      ].join("\n"),
    );
    const lines = diagnose(directory);
    expect(lines[0]).toBe(
      "IOS_E2E_STALL_DIAGNOSIS sample=stall-22002-1.log main_thread=empty in_xctest_automation=unknown leaf=none samples=0/5000 app_state=S app_state_after=U app_cpu_share=0.1 host_load1=7.5 ncpu=4 host_cpu_idle_percent=88.6 memory_free_percent=12",
    );
    expect(lines[1]).toContain(
      "IOS_E2E_STALL_DIAGNOSIS_READING stall-22002-1.log the sample returned no thread",
    );
    expect(lines.filter((line) => line.startsWith("IOS_E2E_LOAD_TIMELINE"))).toHaveLength(2);
    expect(lines.join("\n")).not.toContain("at=2026-12-14T21:09:30Z");
  });

  it("前一份采样还在跑、这次没抓栈时，现场照样进判断，标成 skipped", () => {
    const directory = mkdtempSync(path.join(tmpdir(), "stall-diagnosis-"));
    writeFileSync(
      path.join(directory, "stall-25117-2-load.log"),
      [
        "SNAPSHOT label=during at=2026-12-16T11:16:10Z pid=25117",
        "HOST ncpu=3 memsize=7516192768 loadavg=120.00 140.00 130.00",
        "HOST_MEMORY_FREE_PERCENT 27",
        "PROCESS 25117 1724 R 0.0 0:03.00 0:34.00 180000",
        "END_SNAPSHOT label=during",
        "SAMPLE skipped reason=previous_sample_still_running started=2026-12-16T11:16:09Z",
        "SNAPSHOT label=after at=2026-12-16T11:16:15Z pid=25117",
        "PROCESS 25117 1724 R 0.0 0:03.50 0:34.00 180000",
        "END_SNAPSHOT label=after",
      ].join("\n"),
    );
    const lines = diagnose(directory);
    expect(lines[0]).toBe(
      "IOS_E2E_STALL_DIAGNOSIS sample=stall-25117-2.log main_thread=skipped in_xctest_automation=unknown leaf=none samples=0/unknown app_state=R app_state_after=R app_cpu_share=0.1 host_load1=120 ncpu=3 host_cpu_idle_percent=unknown memory_free_percent=27",
    );
    expect(lines[1]).toContain("no sample was taken because the previous one was still running");
  });
});

describe("卡顿同一时段机器自己有没有被拖住", () => {
  const stall =
    "2026-12-15 08:45:21.123 E  Himawari[95367:77943] [win.siyi.himawari.app:main-thread-stall] main thread was busy for 12.6 s; rows=36/134";
  const beats = (from, to, skip = []) => {
    const rows = [];
    for (let second = from; second <= to; second += 1)
      if (!skip.includes(second)) rows.push(`2026-12-15 08:45:${String(second).padStart(2, "0")}`);
    return rows.join("\n");
  };

  it("心跳一秒不落，卡住的那段里机器自己没被拖住：0 秒", () => {
    const [row] = stallsAgainstHeartbeat(stall, beats(0, 59));
    expect(row).toMatchObject({ pid: "95367", seconds: 12.6, heldUp: 0 });
  });

  it("心跳在卡住的这段里隔了 11 秒才有下一次（9 秒之后是 20 秒）：算出机器被拖住 11 秒", () => {
    const text = beats(0, 59, [10, 11, 12, 13, 14, 15, 16, 17, 18, 19]);
    expect(
      heldUpSeconds(text, Date.parse("2026-12-15T08:45:08Z"), Date.parse("2026-12-15T08:45:21Z")),
    ).toBe(11);
  });

  it("不到 5 秒的卡顿不列", () => {
    expect(stallsAgainstHeartbeat(stall.replace("12.6 s", "4.2 s"), beats(0, 59))).toEqual([]);
  });

  it("收尾把每个 5 秒以上的卡顿和同时段机器被拖住的秒数并排打印，不写阈值", () => {
    const directory = mkdtempSync(path.join(tmpdir(), "stall-heartbeat-"));
    writeFileSync(path.join(directory, "app.log"), stall);
    writeFileSync(path.join(directory, "host-heartbeat.log"), beats(0, 59, [12, 13, 14, 15]));
    expect(diagnose(directory)).toEqual([
      "IOS_E2E_STALL_HOST_HELD_UP pid=95367 at=2026-12-15 08:45:21.123 stalled_seconds=12.6 host_loop_held_up_seconds=5",
    ]);
  });
});

describe("整次端到端里 App 和模拟器渲染进程各用了多少 CPU", () => {
  const rows = [
    "at=2026-12-19T10:00:00Z load=3,3,3 mem_free_percent=30 app_pid=100 app=S,0:01.00,170000 render_cpu=SimMetalHost:10.0,SimRenderServer:2.0",
    "at=2026-12-19T10:00:05Z load=3,3,3 mem_free_percent=30 app_pid=100 app=S,0:04.00,170000 render_cpu=SimMetalHost:12.5,SimRenderServer:2.5",
    "at=2026-12-19T10:00:10Z load=3,3,3 mem_free_percent=30 app_pid=none render_cpu=SimMetalHost:13.0,SimRenderServer:2.5",
    "at=2026-12-19T10:00:15Z load=3,3,3 mem_free_percent=30 app_pid=200 app=S,0:00.50,90000 render_cpu=SimMetalHost:1.0,SimRenderServer:3.0",
    "at=2026-12-19T10:00:20Z load=3,3,3 mem_free_percent=30 app_pid=200 app=R,0:02.50,95000 render_cpu=SimMetalHost:3.0,SimRenderServer:3.5",
  ];

  it("App 每个用例重开一次换进程号：按进程号分别累加；渲染进程重启后计数归零：从新值接着加", () => {
    const usage = cpuOverRun(rows);
    expect(usage.wallSeconds).toBe(20);
    expect(usage.cores.app).toBeCloseTo((3 + 2) / 20, 6);
    expect(usage.cores.SimMetalHost).toBeCloseTo((2.5 + 0.5 + 1 + 2) / 20, 6);
    expect(usage.cores.SimRenderServer).toBeCloseTo((0.5 + 0.5 + 0.5) / 20, 6);
  });

  it("旧格式的记录（没有渲染进程那一栏）只算 App，不报渲染进程", () => {
    const usage = cpuOverRun(rows.map((row) => row.replace(/ render_cpu=\S+/u, "")));
    expect(usage.cores.app).toBeCloseTo(0.25, 6);
    expect(Object.keys(usage.cores)).toEqual(["app"]);
  });

  it("收尾判断把整次的 CPU 打成一行，每次运行都能直接拿来比，不写阈值", () => {
    const directory = mkdtempSync(path.join(tmpdir(), "stall-diagnosis-"));
    writeFileSync(path.join(directory, "load-timeline.log"), rows.join("\n"));
    expect(diagnose(directory)).toContain(
      `IOS_E2E_CPU_OVER_RUN wall_seconds=20 app_cores=0.25 SimMetalHost_cores=0.30 SimRenderServer_cores=${(1.5 / 20).toFixed(2)}`,
    );
  });

  it("机器负载记录每 5 秒带上 SimMetalHost 和 SimRenderServer 的累计 CPU 秒数：模拟器里 SceneKit 的画面是在这两个进程里画的，不算在 App 里", () => {
    const timeline = readFileSync(script("stall-timeline.sh"), "utf8");
    expect(timeline).toContain("render_cpu=");
    expect(timeline).toContain("SimMetalHost");
    expect(timeline).toContain("SimRenderServer");
  });
});

describe("e2e.sh 接上现场记录", () => {
  const e2e = readFileSync(script("e2e.sh"), "utf8");

  it("不再有热身用例：运行 49482330680 里热身自己在满载的机器上超时，把 27 个全过的运行拖红，卡顿也不是出在第一次启动", () => {
    const swift = readFileSync(
      path.join(repositoryRoot, "clients/apple/App/UITests/EndToEndTests.swift"),
      "utf8",
    );
    expect(swift).not.toMatch(/func testWarmUp/u);
    expect(e2e).not.toMatch(/warm/iu);
    expect(readFileSync(script("main-thread-stalls.mjs"), "utf8")).toContain(
      "STALL_LIMIT_SECONDS = 20",
    );
  });

  it("每秒记一次机器心跳，收尾停掉，卡顿日志从启动模拟器之后一路读到底", () => {
    expect(e2e).toContain('host-heartbeat.sh" "$work/host-heartbeat.log" "$stop"');
    expect(e2e).toContain('kill "$heartbeat_pid"');
    expect(e2e).toMatch(
      /log show --start "\$paused_at"[^\n]*\n\s+--predicate "\$stall_predicate"[^\n]*\n\s+>"\$work\/app\.log"/u,
    );
  });

  it("整个测试期间每 5 秒记一行机器负载，收尾时停掉，开测前记一份基线，收尾读出判断", () => {
    expect(e2e).toContain('stall-timeline.sh" "$work/load-timeline.log" "$stop"');
    expect(e2e).toContain('kill "$timeline_pid"');
    expect(e2e).toContain('stall-snapshot.sh" "$$" start >"$work/load-start.log"');
    expect(e2e).toContain('node "$here/stall-diagnosis.mjs" "$work"');
  });

  it("记录写进每台机器自己的结果目录，合并前和合并后都整个目录上传", () => {
    const suite = readFileSync(path.join(repositoryRoot, "scripts/ci/iphone-suite.mjs"), "utf8");
    expect(suite).toContain("HIMAWARI_E2E_WORK: work");
    for (const name of ["apple.yml", "main-iphone.yml"]) {
      const text = readFileSync(path.join(repositoryRoot, ".github/workflows", name), "utf8");
      expect(text).toContain('--out "$RUNNER_TEMP/suite"');
      expect(text).toMatch(/path: \$\{\{ runner\.temp \}\}\/suite$/mu);
    }
  });
});
