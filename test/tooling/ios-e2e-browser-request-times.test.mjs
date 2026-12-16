import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  coldOwnerOpens,
  OWNER_OPEN_LIMIT_MS,
  SITE_ACTION_LIMIT_MS,
  slowSiteRequests,
} from "../../clients/apple/scripts/browser-request-times.mjs";
import { repositoryRoot } from "../../scripts/ci/contracts.mjs";

const apple49528625468 = [
  "IOS_E2E_REQUEST_START GET /api/device/v1/browser/sites at=2026-12-15T12:09:39.581Z",
  'IOS_E2E_BROWSER_DAEMON {"at":"2026-12-15T12:09:43.227Z","event":"request.queued","action":"sites","profile":"owner"}',
  'IOS_E2E_BROWSER_DAEMON {"at":"2026-12-15T12:09:43.296Z","event":"request.done","action":"sites","profile":"owner","waitedMs":4,"ranMs":65,"code":""}',
  "IOS_E2E_REQUEST_START POST /api/device/v1/browser/sites/sign-out at=2026-12-15T12:09:47.365Z",
  'IOS_E2E_BROWSER_DAEMON {"at":"2026-12-15T12:09:48.537Z","event":"request.queued","action":"sign_out","profile":"owner"}',
  'IOS_E2E_BROWSER_DAEMON {"at":"2026-12-15T12:09:55.378Z","event":"step","step":"sign_out.clear_data.https","ms":6767}',
  'IOS_E2E_BROWSER_DAEMON {"at":"2026-12-15T12:09:59.786Z","event":"step","step":"sign_out.clear_data.http","ms":4406}',
  'IOS_E2E_BROWSER_DAEMON {"at":"2026-12-15T12:09:59.804Z","event":"request.done","action":"sign_out","profile":"owner","waitedMs":2,"ranMs":11265,"code":""}',
  'IOS_E2E_BROWSER_DAEMON {"at":"2026-12-15T12:17:02.558Z","event":"request.done","action":"open","profile":"public","waitedMs":1,"ranMs":16518,"code":""}',
].join("\n");

const fastSignOut = [
  'IOS_E2E_BROWSER_DAEMON {"at":"2026-12-15T11:31:44.376Z","event":"request.done","action":"sites","profile":"owner","waitedMs":0,"ranMs":2,"code":""}',
  'IOS_E2E_BROWSER_DAEMON {"at":"2026-12-15T11:31:44.737Z","event":"request.done","action":"sign_out","profile":"owner","waitedMs":0,"ranMs":14,"code":""}',
  "IOS_E2E_BROWSER_DAEMON not json",
].join("\n");

const apple49790725530 =
  'IOS_E2E_BROWSER_DAEMON {"at":"2026-12-16T14:45:37.728Z","event":"request.done","action":"open","profile":"owner","waitedMs":8,"ranMs":46777,"code":""}';

const apple49677836184 = [
  'IOS_E2E_BROWSER_DAEMON {"at":"2026-12-16T01:01:13.759Z","event":"request.done","action":"open","profile":"owner","waitedMs":14,"ranMs":32641,"code":""}',
  'IOS_E2E_BROWSER_DAEMON {"at":"2026-12-16T01:10:24.592Z","event":"request.done","action":"open","profile":"public","waitedMs":4,"ranMs":41117,"code":""}',
].join("\n");

const warmedFirst = [
  'IOS_E2E_BROWSER_DAEMON {"at":"2026-12-16T14:30:00.000Z","event":"request.queued","action":"sites","profile":"owner"}',
  'IOS_E2E_BROWSER_DAEMON {"at":"2026-12-16T14:30:46.000Z","event":"request.done","action":"sites","profile":"owner","waitedMs":3,"ranMs":45997,"code":""}',
  "IOS_E2E_BROWSER_WARMED ms=46100 at=2026-12-16T14:30:46.100Z",
  'IOS_E2E_BROWSER_DAEMON {"at":"2026-12-16T14:57:35.889Z","event":"request.done","action":"open","profile":"owner","waitedMs":1,"ranMs":2398,"code":""}',
].join("\n");

describe("[I-261217-2w3s] 端到端里主人的云端浏览器不在用例中途冷启动", () => {
  it("运行 49790725530、49677836184：主人浏览器在接手用例里第一次打开网页才启动，花 47、33 秒，报出来；公共浏览器每次都是新的，不在此列", () => {
    expect(OWNER_OPEN_LIMIT_MS).toBe(20_000);
    expect(coldOwnerOpens(apple49790725530)).toEqual([
      { at: "2026-12-16T14:45:37.728Z", action: "open", waitedMs: 8, ranMs: 46777 },
    ]);
    expect(coldOwnerOpens(apple49677836184)).toEqual([
      { at: "2026-12-16T01:01:13.759Z", action: "open", waitedMs: 14, ranMs: 32641 },
    ]);
  });

  it("后端开测前已把主人浏览器起好：起浏览器那次列网站不算，之后打开网页几秒内完成，都不报", () => {
    expect(coldOwnerOpens(warmedFirst)).toEqual([]);
    expect(slowSiteRequests(warmedFirst)).toEqual([]);
  });

  it("e2e 后端在报“准备好”之前先起主人浏览器，e2e.sh 等它起好、机器安静后才开测", () => {
    const tools = readFileSync(path.join(repositoryRoot, "test/ios-e2e/tools.ts"), "utf8");
    const start = tools.indexOf("export async function startE2eBrowser");
    expect(tools.indexOf("await warmOwnerBrowser(tools);", start)).toBeGreaterThan(start);
    const e2e = readFileSync(path.join(repositoryRoot, "clients/apple/scripts/e2e.sh"), "utf8");
    const backendReady = e2e.indexOf('echo "IOS_E2E_BACKEND $control"');
    const settle = e2e.indexOf('"$here/wait-host-settled.sh"');
    expect(settle).toBeGreaterThan(backendReady);
    expect(settle).toBeLessThan(e2e.indexOf("test-without-building"));
  });
});

describe("端到端里云端浏览器列网站、退出登录的耗时自检", () => {
  it("运行 49528625468：按“全部类型”清网站数据，退出登录 11 秒，报出来；打开网页 16 秒不在此列", () => {
    expect(slowSiteRequests(apple49528625468)).toEqual([
      { at: "2026-12-15T12:09:59.804Z", action: "sign_out", waitedMs: 2, ranMs: 11265 },
    ]);
  });

  it("只清这个网站自己的数据时几毫秒完成，不报；坏行跳过", () => {
    expect(SITE_ACTION_LIMIT_MS).toBe(5_000);
    expect(slowSiteRequests(fastSignOut)).toEqual([]);
  });

  it("排队等待也算进耗时", () => {
    expect(
      slowSiteRequests(
        'IOS_E2E_BROWSER_DAEMON {"at":"x","event":"request.done","action":"sites","waitedMs":4990,"ranMs":20,"code":""}',
      ),
    ).toEqual([{ at: "x", action: "sites", waitedMs: 4990, ranMs: 20 }]);
  });

  it("命令行：有超时的就失败并打印标记，没有就通过", () => {
    const directory = mkdtempSync(path.join(tmpdir(), "browser-request-times-"));
    const script = path.join(repositoryRoot, "clients/apple/scripts/browser-request-times.mjs");
    const run = (text) => {
      const file = path.join(directory, "backend.log");
      writeFileSync(file, text);
      return spawnSync(process.execPath, [script, file], { encoding: "utf8" });
    };
    const slow = run(apple49528625468);
    expect(slow.status).toBe(1);
    expect(slow.stdout).toContain(
      "IOS_E2E_BROWSER_SLOW_SITE_REQUEST action=sign_out waitedMs=2 ranMs=11265",
    );
    expect(slow.stdout).toContain("I-261215-sksg");
    const cold = run(apple49790725530);
    expect(cold.status).toBe(1);
    expect(cold.stdout).toContain("IOS_E2E_BROWSER_COLD_OWNER_OPEN waitedMs=8 ranMs=46777");
    expect(cold.stdout).toContain("I-261217-2w3s");
    expect(run(warmedFirst).status).toBe(0);
    const fast = run(fastSignOut);
    expect(fast.status).toBe(0);
    expect(fast.stdout).toBe("");
  });
});
