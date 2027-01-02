import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { parseConfig } from "../../scripts/check-repo-hygiene.mjs";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const script = join(repositoryRoot, "scripts/check-repo-hygiene.mjs");
const realConfig = readFileSync(join(repositoryRoot, "scripts/repo-hygiene/config.json"), "utf8");

const roots = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function git(root, ...args) {
  return execFileSync("git", args, { cwd: root, encoding: "utf8" });
}

function put(root, path, content) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
}

function repository({
  config = realConfig,
  gitignore = ".claude/worktrees/\n.agents/local/\n.cb-delegate/\n",
} = {}) {
  const root = mkdtempSync(join(tmpdir(), "repo-hygiene-"));
  roots.push(root);
  git(root, "init", "-q", "-b", "main");
  git(root, "config", "user.email", "test@example.invalid");
  git(root, "config", "user.name", "test");
  git(root, "config", "commit.gpgsign", "false");
  put(root, "scripts/repo-hygiene/config.json", config);
  put(root, ".gitignore", gitignore);
  put(root, "README.md", "hello\n");
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "base");
  git(root, "branch", "base");
  git(root, "checkout", "-q", "-b", "work");
  return root;
}

function commit(root, files) {
  for (const [path, content] of Object.entries(files)) put(root, path, content);
  git(root, "add", "-A", "-f");
  git(root, "commit", "-q", "-m", "change");
}

function run(root, env = {}) {
  const child = spawnSync(process.execPath, [script], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, HIMAWARI_REPO_HYGIENE_BASE: "base", ...env },
  });
  return { status: child.status, output: `${child.stdout}${child.stderr}` };
}

function bytes(count) {
  return Buffer.alloc(count, 1);
}

const oneKbConfig = JSON.stringify({
  ...JSON.parse(realConfig),
  maxFileBytes: 1000,
  maxChangeBytes: 2500,
});

describe("repo hygiene check (ADR 0276)", () => {
  it("passes an ordinary change", () => {
    const root = repository({ config: oneKbConfig });
    commit(root, { "src/a.ts": "export const a = 1;\n" });
    const result = run(root);
    expect(result.output).toContain("REPO_HYGIENE_PASSED");
    expect(result.status).toBe(0);
  });

  it("fails a new file over the size limit and passes once it is removed", () => {
    const root = repository({ config: oneKbConfig });
    commit(root, { "assets/big.bin": bytes(1001), "assets/ok.bin": bytes(1000) });
    const failed = run(root);
    expect(failed.status).toBe(1);
    expect(failed.output).toContain(
      "REPO_HYGIENE_FILE_TOO_LARGE assets/big.bin bytes=1001 limit=1000",
    );
    expect(failed.output).not.toContain("assets/ok.bin");
    git(root, "rm", "-q", "assets/big.bin");
    git(root, "commit", "-q", "-m", "remove");
    expect(run(root).status).toBe(0);
  });

  it("fails when many small files add up past the change limit", () => {
    const root = repository({ config: oneKbConfig });
    commit(root, { "a.bin": bytes(900), "b.bin": bytes(900), "c.bin": bytes(900) });
    const result = run(root);
    expect(result.status).toBe(1);
    expect(result.output).toContain("REPO_HYGIENE_CHANGE_TOO_LARGE bytes=2700 limit=2500");
  });

  it("counts only the lines written into an old text file, not the whole file, so a wide small edit and a large deletion pass", () => {
    const root = repository({ config: oneKbConfig });
    const lines = (marker) =>
      Array.from({ length: 90 }, (_, index) => `${marker}${index}`.padEnd(9, ".")).join("\n");
    const files = ["a.ts", "b.ts", "c.ts", "d.ts"];
    commit(root, Object.fromEntries(files.map((file) => [file, `${lines("x")}\n`])));
    git(root, "branch", "-f", "base");
    commit(root, {
      "a.ts": `${lines("x").replace("x5.......", "y5.......")}\n`,
      "b.ts": `${lines("x")}\n++ b\n`,
      "c.ts": `${lines("x").slice(100)}\n`,
      "d.ts": `${lines("x").slice(300)}\n`,
    });
    const result = run(root);
    expect(result.status).toBe(0);
    expect(result.output).toContain("changed=4 bytes=15 ");
  });

  it("still fails when the lines written into old text files add up past the change limit", () => {
    const root = repository({ config: oneKbConfig });
    const files = ["a.ts", "b.ts", "c.ts"];
    commit(root, Object.fromEntries(files.map((file) => [file, "old\n"])));
    git(root, "branch", "-f", "base");
    commit(root, Object.fromEntries(files.map((file) => [file, `old\n${"n".repeat(899)}\n`])));
    const result = run(root);
    expect(result.status).toBe(1);
    expect(result.output).toContain("REPO_HYGIENE_CHANGE_TOO_LARGE bytes=2700 limit=2500");
  });

  it("counts a changed picture or other binary file whole, because it is stored whole again", () => {
    const root = repository({ config: oneKbConfig });
    const picture = (first) => Buffer.concat([Buffer.from([0, first]), bytes(898)]);
    const files = ["a.png", "b.png", "c.png"];
    commit(root, Object.fromEntries(files.map((file) => [file, picture(1)])));
    git(root, "branch", "-f", "base");
    commit(root, Object.fromEntries(files.map((file) => [file, picture(2)])));
    const result = run(root);
    expect(result.status).toBe(1);
    expect(result.output).toContain("REPO_HYGIENE_CHANGE_TOO_LARGE bytes=2700 limit=2500");
  });

  it("still fails an old text file that grew past the single-file limit, whatever was written into it", () => {
    const root = repository({ config: oneKbConfig });
    commit(root, { "a.ts": `${"a".repeat(98)}\n`.repeat(10) });
    git(root, "branch", "-f", "base");
    commit(root, { "a.ts": `${"a".repeat(98)}\n`.repeat(11) });
    const result = run(root);
    expect(result.status).toBe(1);
    expect(result.output).toContain("REPO_HYGIENE_FILE_TOO_LARGE a.ts bytes=1089 limit=1000");
  });

  it("judges a merge-queue candidate per PR: two PRs each under the change limit pass together (candidates 49986181650, 50012454356, 50018655296)", () => {
    const root = repository({ config: oneKbConfig });
    const pr = (name, files) => {
      git(root, "checkout", "-q", "-b", name, "base");
      commit(root, files);
      return git(root, "rev-parse", "HEAD").trim();
    };
    const first = pr("pr-1", { "a.bin": bytes(900), "b.bin": bytes(900) });
    const second = pr("pr-2", { "c.bin": bytes(900), "d.bin": bytes(900) });
    git(root, "checkout", "-q", "work");
    git(root, "merge", "-q", "--no-ff", "-m", `merge-queue: #1 ${first}`, first);
    git(root, "merge", "-q", "--no-ff", "-m", `merge-queue: #2 ${second}`, second);
    const result = run(root);
    expect(result.output).not.toContain("REPO_HYGIENE_CHANGE_TOO_LARGE");
    expect(result.status).toBe(0);
    expect(result.output).toContain("REPO_HYGIENE_PASSED");
    expect(result.output).toContain("prs=2");
  });

  it("still fails a merge-queue candidate when one of its PRs is over the change limit on its own, and names that PR", () => {
    const root = repository({ config: oneKbConfig });
    git(root, "checkout", "-q", "-b", "pr-big", "base");
    commit(root, { "a.bin": bytes(900), "b.bin": bytes(900), "c.bin": bytes(900) });
    const big = git(root, "rev-parse", "HEAD").trim();
    git(root, "checkout", "-q", "work");
    git(root, "merge", "-q", "--no-ff", "-m", `merge-queue: #7 ${big}`, big);
    const result = run(root);
    expect(result.status).toBe(1);
    expect(result.output).toContain("REPO_HYGIENE_CHANGE_TOO_LARGE pr=#7 bytes=2700 limit=2500");
  });

  it("keeps summing an ordinary branch that merged other work in, so only queue candidates are split per PR", () => {
    const root = repository({ config: oneKbConfig });
    git(root, "checkout", "-q", "-b", "side", "base");
    commit(root, { "a.bin": bytes(900), "b.bin": bytes(900) });
    git(root, "checkout", "-q", "work");
    commit(root, { "c.bin": bytes(900) });
    git(root, "merge", "-q", "--no-ff", "-m", "merge side", "side");
    const result = run(root);
    expect(result.status).toBe(1);
    expect(result.output).toContain("REPO_HYGIENE_CHANGE_TOO_LARGE bytes=2700 limit=2500");
  });

  it("lets registered large paths through and leaves them out of the change total", () => {
    const root = repository({ config: oneKbConfig });
    commit(root, {
      "clients/apple/Tests/Snapshots/iPhone-390/a-light.png": bytes(5000),
      "package-lock.json": bytes(3000),
    });
    expect(run(root).status).toBe(0);
  });

  it("does not count a pure rename of an existing large file", () => {
    const root = repository({ config: oneKbConfig });
    git(root, "checkout", "-q", "main");
    commit(root, { "old/big.bin": bytes(4000) });
    git(root, "branch", "-f", "base");
    git(root, "checkout", "-q", "work");
    git(root, "reset", "-q", "--hard", "main");
    mkdirSync(join(root, "new"));
    git(root, "mv", "old/big.bin", "new/big.bin");
    git(root, "commit", "-q", "-m", "rename");
    expect(run(root).status).toBe(0);
  });

  it("fails force-added screenshots and recordings even though .gitignore lists them", () => {
    const root = repository({
      gitignore:
        ".claude/worktrees/\n.agents/local/\n.cb-delegate/\nclients/apple/ui-review/latest/\n*.mp4\n",
    });
    commit(root, {
      "clients/apple/ui-review/latest/01-today-light.png": "png",
      "docs/demo.mp4": "mp4",
    });
    const failed = run(root);
    expect(failed.status).toBe(1);
    expect(failed.output).toContain(
      "REPO_HYGIENE_TRACKED_GENERATED clients/apple/ui-review/latest/01-today-light.png",
    );
    expect(failed.output).toContain("REPO_HYGIENE_TRACKED_GENERATED docs/demo.mp4 (.mp4)");
    git(root, "rm", "-q", "-r", "--cached", "clients/apple/ui-review/latest", "docs/demo.mp4");
    git(root, "commit", "-q", "-m", "untrack");
    expect(run(root).status).toBe(0);
  });

  it("fails when a worktree directory is not ignored", () => {
    const root = repository({ gitignore: ".agents/local/\n.cb-delegate/\n" });
    commit(root, { "src/a.ts": "1\n" });
    const result = run(root);
    expect(result.status).toBe(1);
    expect(result.output).toContain("REPO_HYGIENE_LOCAL_DIR_NOT_IGNORED .claude/worktrees/");
  });

  it("fails when the base cannot be found instead of skipping the check", () => {
    const root = repository();
    const result = run(root, { HIMAWARI_REPO_HYGIENE_BASE: "no-such-ref" });
    expect(result.status).toBe(1);
    expect(result.output).toContain("REPO_HYGIENE_BASE_MISSING no-such-ref");
  });

  it("rejects a config with a wildcard path, a missing reason or a zero limit", () => {
    const base = JSON.parse(realConfig);
    expect(() =>
      parseConfig(JSON.stringify({ ...base, allowedLarge: [{ path: "clients/**", reason: "x" }] })),
    ).toThrow("REPO_HYGIENE_CONFIG_INVALID allowedLarge");
    expect(() =>
      parseConfig(JSON.stringify({ ...base, allowedLarge: [{ path: "docs/", reason: " " }] })),
    ).toThrow("REPO_HYGIENE_CONFIG_INVALID allowedLarge");
    expect(() => parseConfig(JSON.stringify({ ...base, maxFileBytes: 0 }))).toThrow(
      "REPO_HYGIENE_CONFIG_INVALID maxFileBytes",
    );
    expect(() => parseConfig(realConfig)).not.toThrow();
  });
});
