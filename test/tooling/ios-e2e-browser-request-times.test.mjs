import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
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
    const fast = run(fastSignOut);
    expect(fast.status).toBe(0);
    expect(fast.stdout).toBe("");
  });
});
