import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ensureGitleaks } from "../../scripts/check-gitleaks.mjs";
import { stagedScan } from "../../scripts/check-gitleaks-staged.mjs";
import { repositoryRoot } from "../../scripts/ci/contracts.mjs";

const typeName = ["P256", "Signing", "PrivateKey"].join(".");
const lineFrom37958ca1 = `        let ${"key"}: ${typeName}\n`;

let executable;
let root;

const git = (...args) =>
  execFileSync("git", ["-C", root, ...args], {
    env: {
      ...process.env,
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_COUNT: "2",
      GIT_CONFIG_KEY_0: "maintenance.auto",
      GIT_CONFIG_VALUE_0: "false",
      GIT_CONFIG_KEY_1: "gc.auto",
      GIT_CONFIG_VALUE_1: "0",
    },
    stdio: "pipe",
  });

const stage = (path, content) => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
  git("add", path);
};

beforeAll(async () => {
  executable = await ensureGitleaks();
  root = mkdtempSync(join(tmpdir(), "gitleaks-staged-"));
  mkdirSync(join(root, "ci/rules"), { recursive: true });
  copyFileSync(
    join(repositoryRoot, "ci/rules/gitleaks.toml"),
    join(root, "ci/rules/gitleaks.toml"),
  );
  git("init", "--quiet");
  git("add", ".");
  git("-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "--quiet", "-m", "base");
}, 180000);

afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

describe("提交前用 gitleaks 扫暂存的改动（I-261129-3f7j）", () => {
  it("暂存了 PR 701 那次被 CI 拦下的那一行，提交前就失败", () => {
    stage("clients/apple/Sources/HimawariCore/Other.swift", lineFrom37958ca1);
    const result = stagedScan({ executable, root });
    expect(result.status).toBe("failed");
    expect(result.output).toContain("leaks found: 1");
    git("rm", "--cached", "--quiet", "clients/apple/Sources/HimawariCore/Other.swift");
  });

  it("白名单里那个文件的同一行、和普通改动都放行", () => {
    stage("clients/apple/Sources/HimawariCore/VirtualPasskeys.swift", lineFrom37958ca1);
    stage("docs/notes.md", "普通说明\n");
    expect(stagedScan({ executable, root }).status).toBe("passed");
  });

  it("仓库的提交前钩子真的调用这道扫描，过不去就拦下提交", () => {
    const hook = readFileSync(join(repositoryRoot, "scripts/git-hooks/pre-commit"), "utf8");
    expect(hook).toContain('node "$root/scripts/check-gitleaks-staged.mjs" >&2 || {');
    expect(hook.indexOf("check-gitleaks-staged.mjs")).toBeLessThan(hook.indexOf("exec "));
  });
});
