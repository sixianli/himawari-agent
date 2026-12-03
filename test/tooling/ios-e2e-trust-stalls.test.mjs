import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { trustStalls } from "../../clients/apple/scripts/trust-stalls.mjs";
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

const cancelledAtOnce = [
  "2026-12-03 06:55:59.297 Df Himawari[53825:22c6f] [com.apple.network:boringssl] boringssl_context_evaluate_trust_async_external(2234) [C6.1.1:2][0x10b98c2e0] Asyncing for external verify block",
  "2026-12-03 06:55:59.310 I  Himawari[53825:22c67] [com.apple.network:connection] nw_endpoint_handler_cancel [C6.1.1 127.0.0.1:57532 in_progress socket-flow (satisfied (Path is satisfied), interface: lo0)]",
  "2026-12-03 06:56:22.278 Df Himawari[53825:22c67] [com.apple.network:connection] idle",
].join("\n");

const cancelledWholeConnection = [
  "2026-12-03 08:42:15.623 Df Himawari[49278:20e38] [com.apple.network:boringssl] boringssl_context_evaluate_trust_async_external(2234) [C9.1.1:2][0x1096047e0] Asyncing for external verify block",
  "2026-12-03 08:42:15.680 Df Himawari[49278:20e38] [com.apple.network:connection] [C9 C954557E-26DD-4735-A694-868BD932AFF0 localhost:58589 tcp, url: https://localhost:58589/api/device/v1/gateway, tls, definite, attribution: developer] cancel",
  "2026-12-03 08:42:36.468 Df Himawari[49278:20e8a] [com.apple.network:connection] [C2] event: client:connection_idle @23.134s",
].join("\n");

const cancelledAfterAWhile = [
  "2026-12-03 06:55:00.000 Df Himawari[53825:22c6f] [com.apple.network:boringssl] boringssl_context_evaluate_trust_async_external(2234) [C6.1.1:2][0x10b98c2e0] Asyncing for external verify block",
  "2026-12-03 06:55:40.000 I  Himawari[53825:22c67] [com.apple.network:connection] nw_endpoint_handler_cancel [C6.1.1 127.0.0.1:57532 in_progress socket-flow (satisfied (Path is satisfied), interface: lo0)]",
].join("\n");

describe("模拟器证书校验卡住的自检", () => {
  it("App 自己在校验开始后几十毫秒就取消了这条连接（main 运行 47031576819），不算卡住", () => {
    expect(trustStalls(cancelledAtOnce).stalls).toEqual([]);
  });

  it("App 取消的是整条连接 C9，校验在它名下的 C9.1.1（main 运行 47046098841），不算卡住", () => {
    expect(trustStalls(cancelledWholeConnection).stalls).toEqual([]);
  });

  it("校验挂了 40 秒后 App 才取消连接，仍算卡住", () => {
    expect(trustStalls(cancelledAfterAWhile).stalls).toEqual([
      { started: "2026-12-03 06:55:00.000", connection: "C6.1.1", seconds: 40 },
    ]);
  });

  it("TestFlight 403 那次的日志：一条校验 50 秒才回来，一条一直没回来", () => {
    const { stalls, downloads } = trustStalls(testflight403);
    expect(stalls).toEqual([
      { started: "2026-11-30 03:23:33.609", connection: "C1.1.1.2", seconds: 50.89 },
      { started: "2026-11-30 03:21:27.682", connection: "C16.1.1.2", seconds: null },
    ]);
    expect(downloads).toEqual(["2026-11-30 03:18:47.846"]);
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
