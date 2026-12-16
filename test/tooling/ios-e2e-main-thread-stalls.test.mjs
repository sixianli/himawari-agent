import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  mainThreadStalls,
  STALL_LIMIT_SECONDS,
} from "../../clients/apple/scripts/main-thread-stalls.mjs";
import { repositoryRoot } from "../../scripts/ci/contracts.mjs";

const apple49140256587 = [
  "2026-12-13 17:45:53.438 F  Himawari[40162:1a585] [com.apple.UIKit:KeyboardTaskQueue] -[UIKeyboardTaskQueue _lockWhenReadyForMainThread] Keyboard queue task timeout detected",
  '2026-12-13 17:46:53.031 E  Himawari[40162:1a770] [com.apple.dt.xctest:Default] XCTAS Error: Error Domain=com.apple.dt.xctest.automation-support.error Code=6 "Unable to perform work on main run loop, process main thread busy for 30.0s" UserInfo={NSLocalizedDescription=Unable to perform work on main run loop, process main thread busy for 30.0s}',
].join("\n");

const apple49051072705 = [
  "2026-12-13 02:57:53.862 F  Himawari[30523:1547c] [com.apple.UIKit:KeyboardTaskQueue] -[UIKeyboardTaskQueue _lockWhenReadyForMainThread] Keyboard queue task timeout detected",
  "2026-12-13 02:59:20.551 E  Himawari[30523:1547c] [win.siyi.himawari.app:main-thread-stall] main thread was busy for 9.5 s; rows=1/1",
  "2026-12-13 03:01:55.223 E  Himawari[36556:19306] [win.siyi.himawari.app:main-thread-stall] main thread was busy for 34.9 s; rows=6/6",
].join("\n");

const passingRun = [
  "2026-12-13 02:59:20.551 E  Himawari[30523:1547c] [win.siyi.himawari.app:main-thread-stall] main thread was busy for 9.5 s; rows=1/1",
  "2026-12-13 02:59:27.295 E  Himawari[30523:1547c] [win.siyi.himawari.app:main-thread-stall] main thread was busy for 6.2 s; rows=2/2",
  "2026-12-13 03:00:01.000 E  Himawari[30523:1547c] [win.siyi.himawari.app:main-thread-stall] main thread stuck for 5.0 s so far; rows=2/2",
].join("\n");

describe("端到端里 App 主线程被卡住的自检", () => {
  it("运行 49140256587：登录时主线程被卡 30 秒（XCTest 报的），报出来", () => {
    expect(mainThreadStalls(apple49140256587)).toEqual({
      stalls: [
        {
          at: "2026-12-13 17:46:53.031",
          pid: "40162",
          seconds: 30,
          source: "xctest",
          hostFrozenSeconds: 0,
          appSeconds: 30,
        },
      ],
      hostFrozen: [],
      keyboardTimeouts: [{ at: "2026-12-13 17:45:53.438", pid: "40162" }],
    });
  });

  it("运行 49051072705：第一次点输入框时主线程被卡 34.9 秒（App 自己记的），只报这一次，9.5 秒那次不报", () => {
    expect(mainThreadStalls(apple49051072705).stalls).toEqual([
      {
        at: "2026-12-13 03:01:55.223",
        pid: "36556",
        seconds: 34.9,
        source: "app",
        hostFrozenSeconds: 0,
        appSeconds: 34.9,
      },
    ]);
  });

  it("短于端到端最短等待的卡顿和“卡了 5 秒还没好”的现场记录都不报", () => {
    expect(STALL_LIMIT_SECONDS).toBe(20);
    expect(mainThreadStalls(passingRun).stalls).toEqual([]);
  });

  it("命令行：有超过限度的卡顿就失败并打印标记，没有就通过", () => {
    const directory = mkdtempSync(path.join(tmpdir(), "main-thread-stalls-"));
    const script = path.join(repositoryRoot, "clients/apple/scripts/main-thread-stalls.mjs");
    const run = (text) => {
      const file = path.join(directory, "app.log");
      writeFileSync(file, text);
      return spawnSync(process.execPath, [script, file], { encoding: "utf8" });
    };
    const stalled = run(apple49140256587);
    expect(stalled.status).toBe(1);
    expect(stalled.stdout).toContain(
      "IOS_E2E_MAIN_THREAD_STALL pid=40162 seconds=30 source=xctest",
    );
    expect(stalled.stdout).toContain("IOS_E2E_KEYBOARD_TIMEOUT pid=40162");
    const healthy = run(passingRun);
    expect(healthy.status).toBe(0);
  });

  it("e2e.sh 跑这道自检、卡住时让端到端失败，并在主线程卡住时抓 App 的调用栈", () => {
    const script = readFileSync(path.join(repositoryRoot, "clients/apple/scripts/e2e.sh"), "utf8");
    expect(script).toContain(
      'node "$here/main-thread-stalls.mjs" "$work/app.log" "$work/host-heartbeat.log" "$work/host-canary.log" || stalled=$?',
    );
    expect(script).toContain('[ "$stalled" -ne 0 ] && exit "$stalled"');
    expect(script).toMatch(/eventMessage BEGINSWITH "main thread stuck"/);
    expect(script).toMatch(/sample "\$pid" 5 -mayDie -file "\$work\/stall-\$pid-\$taken\.log"/);
  });

  it("App 一启动就开始盯主线程，卡了 5 秒还没好就先记一笔，让主机去抓栈", () => {
    const watch = readFileSync(
      path.join(repositoryRoot, "clients/apple/Sources/HimawariCore/MainThreadWatch.swift"),
      "utf8",
    );
    expect(watch).toContain(
      "main thread stuck for \\(stuck.0, format: .fixed(precision: 1)) s so far",
    );
    const delegate = readFileSync(
      path.join(repositoryRoot, "clients/apple/Sources/HimawariShell/AppDelegate.swift"),
      "utf8",
    );
    expect(delegate).toContain("MainThreadWatch.start()");
  });
});

describe("整台机器停住的那段时间不算 App 卡（2026-12-16 Andy 定）", () => {
  const fixture = (name) =>
    readFileSync(path.join(repositoryRoot, "test/tooling/fixtures/ios-e2e-stalls", name), "utf8");
  const heartbeat = fixture("run-49678071501-host-heartbeat.txt");
  const canary = fixture("run-49678071501-host-canary.txt");
  const stall49678071501 =
    "2026-12-16 00:47:40.537 E  Himawari[14027:46c0a] [win.siyi.himawari.app:main-thread-stall] main thread was busy for 26.6 s; rows=59/126";

  it("运行 49678071501：26.6 秒里机器心跳停了约 22 秒、金丝雀停了约 26 秒，App 自己只卡约 4.5 秒，不报", () => {
    const { stalls, hostFrozen } = mainThreadStalls(stall49678071501, STALL_LIMIT_SECONDS, {
      heartbeat,
      canary,
    });
    expect(stalls).toEqual([]);
    expect(hostFrozen).toHaveLength(1);
    expect(hostFrozen[0].hostFrozenSeconds).toBeGreaterThan(21);
    expect(hostFrozen[0].appSeconds).toBeLessThan(STALL_LIMIT_SECONDS);
  });

  it("同一段卡顿如果机器心跳一秒不落（运行 49632065185 那种），照样报", () => {
    const steady = [];
    for (let second = 0; second < 60; second += 1)
      steady.push(`2026-12-16 00:47:${String(second).padStart(2, "0")}`);
    const { stalls } = mainThreadStalls(stall49678071501, STALL_LIMIT_SECONDS, {
      heartbeat: steady.join("\n"),
      canary,
    });
    expect(stalls).toHaveLength(1);
    expect(stalls[0]).toMatchObject({ seconds: 26.6, hostFrozenSeconds: 0, appSeconds: 26.6 });
  });

  it("只有一路停了不扣：两路都停才算整台机器停住", () => {
    const { stalls } = mainThreadStalls(stall49678071501, STALL_LIMIT_SECONDS, { heartbeat });
    expect(stalls).toHaveLength(1);
  });

  it("扣完还有 20 秒以上照样报，20 秒的限值不变", () => {
    const long =
      "2026-12-16 00:47:40.537 E  Himawari[14027:46c0a] [win.siyi.himawari.app:main-thread-stall] main thread was busy for 90 s; rows=59/126";
    const { stalls } = mainThreadStalls(long, STALL_LIMIT_SECONDS, { heartbeat, canary });
    expect(stalls).toHaveLength(1);
    expect(stalls[0].appSeconds).toBeGreaterThanOrEqual(STALL_LIMIT_SECONDS);
  });

  it("命令行：把心跳和金丝雀文件传进来，整机停住的卡顿打印 IOS_E2E_STALL_HOST_FROZEN 并通过", () => {
    const directory = mkdtempSync(path.join(tmpdir(), "main-thread-frozen-"));
    const script = path.join(repositoryRoot, "clients/apple/scripts/main-thread-stalls.mjs");
    writeFileSync(path.join(directory, "app.log"), stall49678071501);
    writeFileSync(path.join(directory, "heartbeat.log"), heartbeat);
    writeFileSync(path.join(directory, "canary.log"), canary);
    const result = spawnSync(
      process.execPath,
      [
        script,
        path.join(directory, "app.log"),
        path.join(directory, "heartbeat.log"),
        path.join(directory, "canary.log"),
      ],
      { encoding: "utf8" },
    );
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("IOS_E2E_STALL_HOST_FROZEN pid=14027 seconds=26.6");
  });
});
