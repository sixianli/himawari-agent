import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const repositoryRoot = path.resolve(import.meta.dirname, "../..");
const workflowsDir = path.join(repositoryRoot, ".github/workflows");

function git(cwd, ...args) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "t",
      GIT_AUTHOR_EMAIL: "t@t",
      GIT_COMMITTER_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@t",
    },
  }).trim();
}

function checkoutAfterTheRemoteGoesAway(fetchArgs) {
  const origin = mkdtempSync(path.join(tmpdir(), "lazy-fetch-origin-"));
  git(origin, "init", "-q", "-b", "main");
  git(origin, "config", "uploadpack.allowFilter", "true");
  writeFileSync(path.join(origin, "script.mjs"), "export {};\n");
  git(origin, "add", "script.mjs");
  git(origin, "commit", "-q", "-m", "start");
  const sha = git(origin, "rev-parse", "HEAD");
  const runner = mkdtempSync(path.join(tmpdir(), "lazy-fetch-runner-"));
  git(runner, "init", "-q");
  git(runner, "remote", "add", "origin", `file://${origin}`);
  git(
    runner,
    "fetch",
    "-q",
    ...fetchArgs,
    "--depth=1",
    "origin",
    `+${sha}:refs/remotes/origin/main`,
  );
  rmSync(origin, { recursive: true, force: true });
  return spawnSync("git", ["checkout", "-q", "--force", "-B", "main", "refs/remotes/origin/main"], {
    cwd: runner,
    encoding: "utf8",
  });
}

function checkoutSteps() {
  return readdirSync(workflowsDir)
    .filter((name) => /\.ya?ml$/u.test(name))
    .flatMap((name) => {
      const workflow = parse(readFileSync(path.join(workflowsDir, name), "utf8"));
      return Object.entries(workflow.jobs ?? {}).flatMap(([job, definition]) =>
        (definition.steps ?? [])
          .filter((step) => String(step.uses ?? "").startsWith("actions/checkout@"))
          .map((step) => ({ where: `${name} ${job}`, with: step.with ?? {} })),
      );
    });
}

describe("[I-261219-jupm] actions/checkout 不留到 git checkout 时才联网取文件", () => {
  it("只取部分文件的检出在 git checkout 这一步还要连远端，连不上就整轮失败；整份浅检出不用", () => {
    const partial = checkoutAfterTheRemoteGoesAway(["--filter=blob:none"]);
    expect(partial.status).not.toBe(0);
    expect(partial.stderr).toContain("promisor remote");
    const whole = checkoutAfterTheRemoteGoesAway([]);
    expect(whole.stderr).toBe("");
    expect(whole.status).toBe(0);
  });

  it("没有工作流的检出用 sparse-checkout 或 filter", () => {
    const steps = checkoutSteps();
    expect(steps.length).toBeGreaterThan(0);
    const lazy = steps
      .filter((step) => "sparse-checkout" in step.with || "filter" in step.with)
      .map((step) => step.where);
    expect(lazy).toEqual([]);
  });
});
