import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { repositoryRoot } from "../../scripts/ci/contracts.mjs";
import { isolatedEnvironment } from "../../scripts/ci/install-tools.mjs";

const SCANNED = /^(?:test\/|scripts\/|packages\/[^/]+\/test\/|apps\/[^/]+\/test\/)/u;
const FROZEN_ON_PRODUCTION_HOST = /^scripts\/delivery-mode\/packet-template\//u;
const SOURCE = /\.(?:mjs|cjs|js|ts|mts|py|sh)$/u;
const OWN_GLOBAL_CONFIG = /GIT_CONFIG_GLOBAL/u;
const STARTS_MAINTENANCE =
  /["'](?:commit|fetch|merge|am|rebase|pull|push)["']|\bgit\s+(?:-C\s+\S+\s+)?(?:commit|fetch|merge|am|rebase|pull|push)\b/u;
const TURNS_MAINTENANCE_OFF = /maintenance\.auto/u;

function needsOwnMaintenanceSwitch(text) {
  return (
    OWN_GLOBAL_CONFIG.test(text) &&
    STARTS_MAINTENANCE.test(text) &&
    !TURNS_MAINTENANCE_OFF.test(text)
  );
}

const temporary = [];
afterEach(() => {
  for (const directory of temporary.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe("测试和 CI 脚本里的临时仓库不让 git 在后台做自动维护", () => {
  it("CI 给每个检查准备的 HOME 里，git 读到的全局设置关掉了自动维护", () => {
    const directory = mkdtempSync(path.join(tmpdir(), "quiet-git-"));
    temporary.push(directory);
    const env = isolatedEnvironment(directory, path.dirname(process.execPath));
    const read = (key) =>
      execFileSync("git", ["config", "--global", "--get", key], { env, encoding: "utf8" }).trim();
    expect(read("maintenance.auto")).toBe("false");
    expect(read("gc.auto")).toBe("0");
  });

  it("自己指定全局 git 设置、又会跑提交或拉取的文件，必须自己关掉自动维护", () => {
    const files = String(
      execFileSync("git", ["ls-files", "-z"], { cwd: repositoryRoot, encoding: "utf8" }),
    )
      .split("\0")
      .filter((file) => SCANNED.test(file) && SOURCE.test(file))
      .filter((file) => !FROZEN_ON_PRODUCTION_HOST.test(file));
    const offenders = files.filter((file) =>
      needsOwnMaintenanceSwitch(readFileSync(path.join(repositoryRoot, file), "utf8")),
    );
    expect(offenders).toEqual([]);
  });

  it("认得出 PR 1015 撞上的那种写法：全局设置指到 /dev/null、提交后马上删临时仓库", () => {
    const incident = `const isolatedGit = {
  PATH: process.env.PATH,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
};
run("-c", "user.name=Synthetic Fixture", "commit", "-qm", "duplicate one reviewed entry");`;
    expect(needsOwnMaintenanceSwitch(incident)).toBe(true);
    expect(
      needsOwnMaintenanceSwitch(
        incident.replace(
          '"/dev/null",',
          '"/dev/null",\n  GIT_CONFIG_KEY_0: "maintenance.auto",\n  GIT_CONFIG_VALUE_0: "false",',
        ),
      ),
    ).toBe(false);
    expect(needsOwnMaintenanceSwitch('git(["diff", "HEAD"]); GIT_CONFIG_GLOBAL: "/dev/null"')).toBe(
      false,
    );
    expect(needsOwnMaintenanceSwitch("subprocess.run(['git', 'commit'])")).toBe(false);
  });
});
