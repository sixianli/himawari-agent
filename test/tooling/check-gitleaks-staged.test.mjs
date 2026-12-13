import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ensureGitleaks } from "../../scripts/check-gitleaks.mjs";
import { stagedScan } from "../../scripts/check-gitleaks-staged.mjs";
import { repositoryRoot } from "../../scripts/ci/contracts.mjs";

const typeName = ["P256", "Signing", "PrivateKey"].join(".");
const lineFrom37958ca1 = `        let ${"key"}: ${typeName}\n`;
const reviewedTag = ["GoQirhdHT3P5", "mO5uuh2kfg"].join("");
const lineFrom67b154b5 = `        wrapAuthenticationTag: "${reviewedTag}",\n`;
const unreviewedValue = ["Zq8vR3nT6w", "Lx1Kp4sYb9", "Hd2FmQ7cJ0eW"].join("");
const reviewedPath = "packages/platform-node/test/payload-protector.unit.test.ts";
const reviewedException = JSON.parse(
  readFileSync(join(repositoryRoot, "ci/security-exceptions.json"), "utf8"),
).exceptions.find((entry) => entry.kind === "synthetic-secret" && entry.path === reviewedPath);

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
  writeFileSync(
    join(root, "ci/security-exceptions.json"),
    JSON.stringify({ schemaVersion: 1, exceptions: [reviewedException] }),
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
    expect(result.output).toContain("clients/apple/Sources/HimawariCore/Other.swift");
    git("rm", "--cached", "--quiet", "clients/apple/Sources/HimawariCore/Other.swift");
  });

  it("白名单里那个文件的同一行、和普通改动都放行", () => {
    stage("clients/apple/Sources/HimawariCore/VirtualPasskeys.swift", lineFrom37958ca1);
    stage("docs/notes.md", "普通说明\n");
    expect(stagedScan({ executable, root })).toEqual({ status: "passed", output: "" });
  });

  it("已登记例外里的那个值、在登记的文件里暂存（合 main 时 67b154b5 那一行），提交前放行", () => {
    stage(reviewedPath, lineFrom67b154b5);
    expect(stagedScan({ executable, root }).status).toBe("passed");
    git("rm", "--cached", "--quiet", reviewedPath);
  });

  it("同一个值放进别的文件、或登记的文件里换成别的值，照样拦下", () => {
    stage("packages/platform-node/test/other.unit.test.ts", lineFrom67b154b5);
    const moved = stagedScan({ executable, root });
    expect(moved.status).toBe("failed");
    expect(moved.output).toContain("packages/platform-node/test/other.unit.test.ts");
    expect(moved.output).not.toContain(reviewedTag);
    git("rm", "--cached", "--quiet", "packages/platform-node/test/other.unit.test.ts");
    const fresh = unreviewedValue;
    stage(reviewedPath, `        wrapAuthenticationTag: "${fresh}",\n`);
    const changed = stagedScan({ executable, root });
    expect(changed.status).toBe("failed");
    expect(changed.output).not.toContain(fresh);
    git("rm", "--cached", "--quiet", reviewedPath);
  });

  it("只在这次暂存里新加的例外不算数，要先提交进历史", () => {
    const fresh = unreviewedValue;
    const digest = createHash("sha256").update(fresh).digest("hex");
    stage(
      "ci/security-exceptions.json",
      JSON.stringify({
        schemaVersion: 1,
        exceptions: [reviewedException, { ...reviewedException, path: "src/new.ts", digest }],
      }),
    );
    stage("src/new.ts", `const config = { apiKey: "${fresh}" };\n`);
    expect(stagedScan({ executable, root }).status).toBe("failed");
    git("reset", "--quiet", "HEAD", "--", "ci/security-exceptions.json", "src/new.ts");
  });

  it("合并别的分支时，那个分支已提交的例外也算数", () => {
    const fresh = unreviewedValue;
    const digest = createHash("sha256").update(fresh).digest("hex");
    const commit = (...args) =>
      git("-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args);
    git("reset", "--quiet", "--hard");
    git("checkout", "--quiet", "-b", "upstream");
    writeFileSync(
      join(root, "ci/security-exceptions.json"),
      JSON.stringify({
        schemaVersion: 1,
        exceptions: [reviewedException, { ...reviewedException, path: "src/merged.ts", digest }],
      }),
    );
    git("add", "ci/security-exceptions.json");
    commit("commit", "--quiet", "--no-verify", "-m", "exception");
    git("checkout", "--quiet", "-");
    stage("src/merged.ts", `const config = { apiKey: "${fresh}" };\n`);
    expect(stagedScan({ executable, root }).status).toBe("failed");
    git("rm", "--cached", "--quiet", "src/merged.ts");
    rmSync(join(root, "src/merged.ts"));
    commit("merge", "--quiet", "--no-commit", "--no-ff", "upstream");
    stage("src/merged.ts", `const config = { apiKey: "${fresh}" };\n`);
    expect(stagedScan({ executable, root }).status).toBe("passed");
    git("merge", "--abort");
  });

  it("仓库的提交前钩子真的调用这道扫描，过不去就拦下提交", () => {
    const hook = readFileSync(join(repositoryRoot, "scripts/git-hooks/pre-commit"), "utf8");
    expect(hook).toContain('node "$root/scripts/check-gitleaks-staged.mjs" >&2 || {');
    expect(hook.indexOf("check-gitleaks-staged.mjs")).toBeLessThan(hook.indexOf("exec "));
  });
});
