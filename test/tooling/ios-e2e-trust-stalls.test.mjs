import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { busiestTrustPeer, trustStalls } from "../../clients/apple/scripts/trust-stalls.mjs";
import { repositoryRoot } from "../../scripts/ci/contracts.mjs";

const testflight403 = [
  "2026-11-30 03:18:47.846 Df trustd[30862:15bb7] [com.apple.securityd:OTATrust] Got notification about a new PKITrustSupplementals asset from mobileassetd.",
  "2026-11-30 03:21:27.682 Df Himawari[36869:19869] [com.apple.network:boringssl] boringssl_context_evaluate_trust_async_external(2234) [C16.1.1.2:2][0x11d9e3260] Asyncing for external verify block",
  "2026-11-30 03:23:33.609 Df Himawari[42320:1cd84] [com.apple.network:boringssl] boringssl_context_evaluate_trust_async_external(2234) [C1.1.1.2:2][0x104f88560] Asyncing for external verify block",
  "2026-11-30 03:24:24.503 Df Himawari[42320:1ce41] [com.apple.network:boringssl] boringssl_context_evaluate_trust_async_external_block_invoke_3(2148) [C1.1.1.2:2][0x104f88560] Returning from external verify block with result: true",
].join("\n");

const healthy = [
  "2026-11-30 03:32:09.517 Df Himawari[61144:2824c] [com.apple.network:boringssl] boringssl_context_evaluate_trust_async_external(2234) [C7.1.1:2][0x11c1847e0] Asyncing for external verify block",
  "2026-11-30 03:32:09.523 Df Himawari[61144:2824c] [com.apple.network:boringssl] boringssl_context_evaluate_trust_async_external_block_invoke_3(2148) [C7.1.1:2][0x11c1847e0] Returning from external verify block with result: true",
  "2026-11-30 03:33:00.000 Df trustd[30862:15bb7] [com.apple.xpc:connection] idle",
].join("\n");

const testflight418 = [
  "2026-12-03 02:06:03.968 Df Himawari[36270:1896b] [com.apple.network:boringssl] boringssl_context_evaluate_trust_async_external(2234) [C6.1.1:2][0x10d55afe0] Asyncing for external verify block",
  "2026-12-03 02:06:04.006 I  Himawari[36270:1896b] [com.apple.network:connection] nw_endpoint_handler_cancel [C6.1.1 127.0.0.1:51772 in_progress socket-flow (satisfied (Path is satisfied), interface: lo0)]",
  "2026-12-03 02:06:04.018 Df Himawari[36270:1896b] [com.apple.network:boringssl] boringssl_context_evaluate_trust_async_external_block_invoke(2222) [C6.1.1:2][0x10d55afe0] Cancelled during verify block",
  "2026-12-03 02:06:43.832 A  trustd[1862:93c5] (Security) SecKeyVerifySignature",
].join("\n");

const mainApple47046098841 = [
  "2026-12-03 08:42:15.623 Df Himawari[49278:20e38] [com.apple.network:boringssl] boringssl_context_evaluate_trust_async_external(2234) [C9.1.1:2][0x1096047e0] Asyncing for external verify block",
  "2026-12-03 08:42:15.696 Df Himawari[49278:20e38] [com.apple.network:boringssl] boringssl_context_evaluate_trust_async_external_block_invoke(2222) [0x0] Cancelled during verify block",
  "2026-12-03 08:43:00.000 A  trustd[1862:93c5] (Security) SecKeyVerifySignature",
].join("\n");

const apple47128558823 = [
  "2026-12-03 16:23:11.934 Df Himawari[19762:4ba6e] [com.apple.network:boringssl] boringssl_context_evaluate_trust_async_external(2234) [C2.1.1:2][0x10c4107e0] Asyncing for external verify block",
  "2026-12-03 16:23:11.944 Df Himawari[19762:4ba6e] [com.apple.network:boringssl] boringssl_context_evaluate_trust_async_external(2234) [C6.1.1:2][0x10c5c0560] Asyncing for external verify block",
  "2026-12-03 16:23:11.989 Df Himawari[19762:4ba6e] [com.apple.network:boringssl] boringssl_context_evaluate_trust_async_external_block_invoke_3(2148) [C2.1.1:2][0x10c4107e0] Returning from external verify block with result: true",
  "2026-12-03 16:23:12.071 Df Himawari[19762:4ba73] [com.apple.network:boringssl] boringssl_context_evaluate_trust_async_external(2234) [C7.1.1:2][0x10c5c2860] Asyncing for external verify block",
  "2026-12-03 16:23:12.093 Df Himawari[19762:4ba5a] [com.apple.network:boringssl] boringssl_context_evaluate_trust_async_external_block_invoke_3(2148) [C7.1.1:2][0x10c5c2860] Returning from external verify block with result: true",
  "2026-12-03 16:23:30.294 I  Himawari[19762:4bb4c] [com.apple.network:connection] nw_flow_passthrough_notify [C5.1.1 127.0.0.1:60842 ready socket-flow] received notification connection_idle",
].join("\n");

const apple47139360441 = [
  "2026-12-03 18:39:38.858 Df Himawari[57262:254ac] [com.apple.network:boringssl] boringssl_context_evaluate_trust_async_external(2234) [C8.1.1:2][0x11fc782e0] Asyncing for external verify block",
  "2026-12-03 18:39:38.946 Df Himawari[57262:254ac] [com.apple.network:boringssl] boringssl_context_evaluate_trust_async_external(2234) [C9.1.1:2][0x11fc79960] Asyncing for external verify block",
  "2026-12-03 18:39:39.021 Df Himawari[57262:254ad] [com.apple.network:boringssl] boringssl_context_evaluate_trust_async_external_block_invoke_3(2148) [C8.1.1:2][0x11fc782e0] Returning from external verify block with result: true",
  "2026-12-03 18:39:46.441 Df Himawari[57262:25500] [com.apple.network:boringssl] boringssl_context_evaluate_trust_async_external(2234) [C10.1.1:2][0x11b9a8060] Asyncing for external verify block",
  "2026-12-03 18:39:46.450 Df Himawari[57262:25500] [com.apple.network:boringssl] boringssl_context_evaluate_trust_async_external_block_invoke_3(2148) [C10.1.1:2][0x11b9a8060] Returning from external verify block with result: true",
  "2026-12-03 18:40:02.948 Df Himawari[57262:25602] [com.apple.network:connection] nw_protocol_socket_notify [C5.1.1:3] idle",
].join("\n");

describe("模拟器证书校验卡住的自检", () => {
  it("PR 954 的运行 47139360441：C9.1.1 没回来，但 7 秒后开始的 C10.1.1 九毫秒就回来了，不报", () => {
    expect(trustStalls(apple47139360441).stalls).toEqual([]);
  });

  it("Apple 运行 47128558823：一条校验没有回来，但同一进程里它之后开始的校验都在几十毫秒内回来了，说明信任服务没卡，不报", () => {
    expect(trustStalls(apple47128558823).stalls).toEqual([]);
  });

  it("同一份日志去掉它之后开始的那条已返回的校验，这条没回来的校验仍然报", () => {
    const withoutLater = apple47128558823
      .split("\n")
      .filter((line) => !line.includes("[C7.1.1:2]"))
      .join("\n");
    expect(trustStalls(withoutLater).stalls).toHaveLength(1);
  });

  it("TestFlight 403 那次的日志：一条校验 50 秒才回来，一条一直没回来", () => {
    const { stalls, downloads } = trustStalls(testflight403);
    expect(stalls).toEqual([
      { started: "2026-11-30 03:23:33.609", connection: "C1.1.1.2", seconds: 50.89 },
      { started: "2026-11-30 03:21:27.682", connection: "C16.1.1.2", seconds: null },
    ]);
    expect(downloads).toEqual(["2026-11-30 03:18:47.846"]);
  });

  it("TestFlight 418 那次的日志：App 自己取消了握手中的连接，校验没卡住，不报", () => {
    expect(trustStalls(testflight418)).toEqual({ stalls: [], downloads: [] });
  });

  it("main 的运行 47046098841：取消那一行不带连接编号（[0x0]），按同一线程认出是哪条校验结束了", () => {
    expect(trustStalls(mainApple47046098841)).toEqual({ stalls: [], downloads: [] });
  });

  it("别的线程的取消不会结束这条校验", () => {
    const other = mainApple47046098841.replace(
      "Himawari[49278:20e38] [com.apple.network:boringssl] boringssl_context_evaluate_trust_async_external_block_invoke",
      "Himawari[49278:20e39] [com.apple.network:boringssl] boringssl_context_evaluate_trust_async_external_block_invoke",
    );
    expect(trustStalls(other).stalls).toEqual([
      { started: "2026-12-03 08:42:15.623", connection: "C9.1.1", seconds: null },
    ]);
  });

  it("校验几毫秒就回来的日志不报", () => {
    expect(trustStalls(healthy)).toEqual({ stalls: [], downloads: [] });
  });

  it("日志在一条校验开始后不到 5 秒就结束，不算卡住", () => {
    expect(trustStalls(healthy.split("\n")[0]).stalls).toEqual([]);
  });
});

describe("信任库下载自检的命令行", () => {
  const script = path.join(repositoryRoot, "clients/apple/scripts/trust-stalls.mjs");
  const run = (text, githubActions) => {
    const file = path.join(mkdtempSync(path.join(tmpdir(), "trust-stalls-")), "network.log");
    writeFileSync(file, text);
    return spawnSync(process.execPath, [script, file], {
      encoding: "utf8",
      env: { ...process.env, GITHUB_ACTIONS: githubActions },
    });
  };
  const downloadOnly = testflight403.split("\n")[0];

  it("在 GitHub 机器上，挡住更新地址之后仍有信任库下载就失败", () => {
    const result = run(downloadOnly, "true");
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("IOS_E2E_TRUST_STORE_DOWNLOAD_HELP");
  });

  it("本机没挡地址，下载只打印不失败；没有下载时 GitHub 机器上也通过", () => {
    expect(run(downloadOnly, "false").status).toBe(0);
    expect(run(healthy, "true").status).toBe(0);
  });
});

describe("端到端脚本", () => {
  const script = readFileSync(path.join(repositoryRoot, "clients/apple/scripts/e2e.sh"), "utf8");

  it("在 GitHub 机器上启动模拟器之前挡掉苹果的信任库更新地址", () => {
    const block = script.indexOf('"$here/block-trust-store-updates.sh"');
    expect(block).toBeGreaterThan(-1);
    expect(block).toBeLessThan(script.indexOf('xcrun simctl boot "$udid"'));
    const blocker = readFileSync(
      path.join(repositoryRoot, "clients/apple/scripts/block-trust-store-updates.sh"),
      "utf8",
    );
    for (const host of [
      "mesu.apple.com",
      "gdmf.apple.com",
      "valid.apple.com",
      "updates.cdn-apple.com",
    ]) {
      expect(blocker).toContain(host);
    }
  });

  it("跑端到端的工作流里，模拟器第一次开机之前就挡掉信任库更新", () => {
    const workflows = readdirSync(path.join(repositoryRoot, ".github/workflows"))
      .map((name) => readFileSync(path.join(repositoryRoot, ".github/workflows", name), "utf8"))
      .filter((text) => text.includes("clients/apple/scripts/e2e.sh"));
    expect(workflows.length).toBeGreaterThan(0);
    for (const text of workflows) {
      const boot = text.indexOf("xcrun simctl boot");
      if (boot === -1) continue;
      const block = text.indexOf("clients/apple/scripts/block-trust-store-updates.sh");
      expect(block).toBeGreaterThan(-1);
      expect(block).toBeLessThan(boot);
    }
  });

  it("跑测试之前先给 App 动作与健身权限，免得系统弹窗在打字时抢走输入框", () => {
    const grant = script.indexOf('xcrun simctl privacy "$udid" grant motion "$bundle"');
    expect(grant).toBeGreaterThan(-1);
    expect(grant).toBeLessThan(script.indexOf("xcodebuild test-without-building"));
  });

  it("测完用网络日志自检，证书校验卡住就失败", () => {
    expect(script).toMatch(/trust-stalls\.mjs" "\$work\/network\.log"/u);
    expect(script.indexOf("trust-stalls.mjs")).toBeGreaterThan(
      script.indexOf('>"$work/network.log"'),
    );
  });
});

describe("找出一直缠着证书校验服务的那个进程（build 479 的 network.log）", () => {
  const build479 = [
    "2026-12-09 23:44:59.120 Df trustd[1972:9d53] [com.apple.xpc:connection] [0x1019126c0] activating connection: mach=false listener=false peer=true name=com.apple.trustd.peer[1919].0x1019126c0",
    "2026-12-09 23:45:37.202 Df trustd[1972:13311] [com.apple.xpc:connection] [0x101912940] activating connection: mach=false listener=false peer=true name=com.apple.trustd.peer[29917].0x101912940",
    "2026-12-09 23:45:37.268 Df trustd[1972:9d53] [com.apple.xpc:connection] [0x1019126c0] activating connection: mach=false listener=false peer=true name=com.apple.trustd.peer[1919].0x1019126c0",
    "2026-12-09 23:45:41.534 Df trustd[1972:13311] [com.apple.xpc:connection] [0x101912a80] activating connection: mach=false listener=false peer=true name=com.apple.trustd.peer[1919].0x101912a80",
    "2026-12-09 23:45:41.534 Df trustd[1972:13311] [com.apple.xpc:connection] [0x1019126c0] invalidated because the client process (pid 1919) either cancelled the connection or exited",
  ].join("\n");

  it("按连接次数挑出最忙的进程，并给出每分钟最多几次", () => {
    expect(busiestTrustPeer(build479)).toEqual({
      pid: "1919",
      connections: 3,
      minutes: 2,
      peakPerMinute: 2,
    });
  });

  it("没有任何进程连证书校验服务时不报", () => {
    expect(busiestTrustPeer(healthy)).toBeNull();
  });
});

describe("模拟器的推送服务 apsd 不停重连，把证书校验服务占满（I-261130-njes 第 12 次）", () => {
  const flood = path.join(
    repositoryRoot,
    "test/fixtures/ios-e2e-trust/run-48430596030-trustd-2345.txt",
  );
  const checker = path.join(repositoryRoot, "clients/apple/scripts/trust-stalls.mjs");

  it("build 479 那一分钟的真实日志（一个进程连了 378 次）会被拦下", () => {
    const run = spawnSync(process.execPath, [checker, flood], { encoding: "utf8" });
    expect(run.status).toBe(1);
    expect(run.stdout).toContain("IOS_E2E_TRUST_FLOOD pid=1919 peak_per_minute=378");
  });

  it("同一分钟里去掉 apsd 那个进程，剩下的正常连接不拦", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "trust-flood-"));
    const calm = path.join(dir, "network.log");
    writeFileSync(
      calm,
      readFileSync(flood, "utf8")
        .split("\n")
        .filter((line) => !line.includes("peer[1919]"))
        .join("\n"),
    );
    const run = spawnSync(process.execPath, [checker, calm], { encoding: "utf8" });
    expect(run.stdout).not.toContain("IOS_E2E_TRUST_FLOOD");
    expect(run.status).toBe(0);
  });

  it("端到端脚本开机后先暂停 apsd 再测", () => {
    const text = readFileSync(path.join(repositoryRoot, "clients/apple/scripts/e2e.sh"), "utf8");
    const ready = text.indexOf("xcrun simctl bootstatus");
    const pause = text.indexOf('pause-simulator-push-daemon.sh" "$udid"');
    expect(ready).toBeGreaterThan(-1);
    expect(pause).toBeGreaterThan(ready);
    const pauser = readFileSync(
      path.join(repositoryRoot, "clients/apple/scripts/pause-simulator-push-daemon.sh"),
      "utf8",
    );
    expect(pauser).toContain("ApplePushService.framework/apsd");
    expect(pauser).toContain("kill -STOP");
    expect(pauser).toContain('pgrep -P "$launchd"');
    const e2e = readFileSync(path.join(repositoryRoot, "clients/apple/scripts/e2e.sh"), "utf8");
    const pausedAt = e2e.indexOf('paused_at="$(date');
    expect(pausedAt).toBeGreaterThan(e2e.indexOf("pause-simulator-push-daemon.sh"));
    expect(e2e).toMatch(
      /log show --start "\$paused_at" .*\n.*trustd.*\n\s*>"\$work\/network\.log"/u,
    );
  });

  it("[I-261212-46ra] 截图和测速脚本自己开的模拟器不暂停 apsd", () => {
    const scripts = path.join(repositoryRoot, "clients/apple/scripts");
    const booting = readdirSync(scripts)
      .filter((name) => name.endsWith(".sh"))
      .filter((name) =>
        readFileSync(path.join(scripts, name), "utf8").includes("xcrun simctl boot"),
      );
    expect(booting).toEqual(
      expect.arrayContaining(["e2e.sh", "ui-review.sh", "scroll-bench.sh", "send-bench.sh"]),
    );
    for (const name of booting.filter((name) => !["e2e.sh", "suite-machine.sh"].includes(name))) {
      expect(readFileSync(path.join(scripts, name), "utf8"), name).not.toContain(
        "pause-simulator-push-daemon",
      );
    }
  });

  it("工作流和整套测试的机器每次等模拟器开机完成后都暂停 apsd", () => {
    const read = (name) => readFileSync(path.join(repositoryRoot, name), "utf8");
    for (const [name, pattern] of [
      [
        ".github/workflows/apple.yml",
        /xcrun simctl bootstatus "([^"]+)" -b\n\s*clients\/apple\/scripts\/pause-simulator-push-daemon\.sh "\1"/gu,
      ],
      [
        "clients/apple/scripts/suite-machine.sh",
        /xcrun simctl bootstatus "([^"]+)" -b\n"\$here\/pause-simulator-push-daemon\.sh" "\1"/gu,
      ],
    ]) {
      const text = read(name);
      const booted = text.match(/xcrun simctl bootstatus/gu).length;
      expect([...text.matchAll(pattern)].length, name).toBe(booted);
    }
  });
});
