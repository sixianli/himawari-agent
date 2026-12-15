import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  diagnose,
  readSample,
  readSnapshots,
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
    expect(snapshot).toMatchObject({ label: "during", pid: String(process.pid) });
    expect(snapshot.host).toMatchObject({ load1: null, ncpu: null, memoryFreePercent: null });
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
});

describe("e2e.sh 接上现场记录", () => {
  const e2e = readFileSync(script("e2e.sh"), "utf8");

  it("计时的用例开跑前先单独跑一遍热身用例，计时那一遍跳过它，热身用例在测试文件里存在", () => {
    const swift = readFileSync(
      path.join(repositoryRoot, "clients/apple/App/UITests/EndToEndTests.swift"),
      "utf8",
    );
    const name = /warm_up_test="(\w+)"/u.exec(e2e)?.[1];
    expect(name).toBe("testWarmUpTheSimulatorBeforeTheTimedTests");
    expect(swift).toMatch(new RegExp(`^ {4}func ${name}\\(`, "mu"));
    const body = swift.slice(swift.indexOf(`func ${name}(`)).split(/\n {4}func /u)[0];
    expect(body).toContain("focusedComposer()");
    expect(body).toContain("typeText");
    expect(e2e.indexOf('-only-testing:"$only/$warm_up_test"')).toBeGreaterThan(0);
    expect(e2e.indexOf('-only-testing:"$only/$warm_up_test"')).toBeLessThan(
      e2e.indexOf("tests_started=$SECONDS"),
    );
    expect(e2e).toContain('skip_warm_up=(-skip-testing:"$only/$warm_up_test")');
    expect(e2e).toMatch(/\$\{skip_warm_up\[@\]\+"\$\{skip_warm_up\[@\]\}"\}/u);
  });

  it("卡顿自检只读热身之后的日志，热身那一段的卡顿照样打印出来，热身没过就失败", () => {
    expect(e2e).toMatch(
      /log show --start "\$warmed_at"[^\n]*\n\s+--predicate "\$stall_predicate"[^\n]*\n\s+>"\$work\/app\.log"/u,
    );
    expect(e2e).toMatch(/--start "\$paused_at" --end "\$warmed_at"/u);
    expect(e2e).toContain("IOS_E2E_WARMUP_PHASE");
    expect(e2e).toContain("IOS_E2E_WARMUP_FAILED");
    expect(readFileSync(script("main-thread-stalls.mjs"), "utf8")).toContain(
      "STALL_LIMIT_SECONDS = 20",
    );
  });

  it("看门狗每次对 App 进程采样，都同时记下采样期间和采样后的机器与进程现场", () => {
    expect(e2e).toMatch(/stall-snapshot\.sh" "\$pid" during >"\$load"/u);
    expect(e2e).toMatch(/stall-snapshot\.sh" "\$pid" after >>"\$load"/u);
    expect(e2e).toContain('wait "$sample_job"');
    expect(e2e).toContain('-load.log"');
  });

  it("整个测试期间每 5 秒记一行机器负载，收尾时停掉，开测前记一份基线，收尾读出判断", () => {
    expect(e2e).toContain('stall-timeline.sh" "$work/load-timeline.log" "$stop"');
    expect(e2e).toContain('kill "$timeline_pid"');
    expect(e2e).toContain('stall-snapshot.sh" "$$" start >"$work/load-start.log"');
    expect(e2e).toContain('node "$here/stall-diagnosis.mjs" "$work"');
  });

  it("记录文件都以 .log 结尾，工作流上传结果包时一并带走", () => {
    for (const workflow of [".github/workflows/apple.yml", ".github/workflows/testflight.yml"])
      expect(readFileSync(path.join(repositoryRoot, workflow), "utf8")).toMatch(
        /runner\.temp \}\}\/ios-e2e\/\*\.log/u,
      );
  });
});
