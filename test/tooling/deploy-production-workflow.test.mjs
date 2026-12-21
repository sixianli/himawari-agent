import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { repositoryRoot } from "../../scripts/ci/contracts.mjs";

const workflow = parse(
  readFileSync(path.join(repositoryRoot, ".github/workflows/deploy-production.yml"), "utf8"),
);
const target = workflow.jobs.deploy.steps.find((step) => step.id === "target");
const directories = [];

function git(repo, ...args) {
  const child = spawnSync("git", ["-C", repo, ...args], { encoding: "utf8" });
  expect(child.status, child.stderr).toBe(0);
  return child.stdout.trim();
}

function commit(repo, name) {
  writeFileSync(path.join(repo, name), name);
  git(repo, "add", "-A");
  git(repo, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", name);
  return git(repo, "rev-parse", "HEAD");
}

function repository() {
  const repo = mkdtempSync(path.join(os.tmpdir(), "deploy-target-"));
  directories.push(repo);
  git(repo, "init", "-q");
  return repo;
}

function run(repo, environment) {
  const output = path.join(repo, ".output");
  const summary = path.join(repo, ".summary");
  writeFileSync(output, "");
  writeFileSync(summary, "");
  return spawnSync("bash", ["-e", "-o", "pipefail", "-c", target.run], {
    cwd: repo,
    encoding: "utf8",
    env: {
      PATH: process.env.PATH,
      GITHUB_OUTPUT: output,
      GITHUB_STEP_SUMMARY: summary,
      INPUT_COMMIT: "",
      ...environment,
    },
  });
}

function choose(repo, environment) {
  const output = path.join(repo, ".output");
  const summary = path.join(repo, ".summary");
  writeFileSync(output, "");
  writeFileSync(summary, "");
  const child = spawnSync("bash", ["-e", "-o", "pipefail", "-c", target.run], {
    cwd: repo,
    encoding: "utf8",
    env: {
      PATH: process.env.PATH,
      GITHUB_OUTPUT: output,
      GITHUB_STEP_SUMMARY: summary,
      INPUT_COMMIT: "",
      ...environment,
    },
  });
  expect(child.status, child.stderr).toBe(0);
  return Object.fromEntries(
    readFileSync(output, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => line.split("=")),
  );
}

afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

describe("自动上线选哪个提交", () => {
  it("[I-120] main 在确认跑完前又有新合并时，仍上线刚确认通过的那个提交", () => {
    const repo = repository();
    const confirmed = commit(repo, "confirmed");
    commit(repo, "merged-later");
    const chosen = choose(repo, { EVENT_NAME: "workflow_run", RUN_SHA: confirmed });
    expect(chosen).toEqual({ skip: "false", commit: confirmed });
  });

  it("确认的提交就是 main 最新时照常上线", () => {
    const repo = repository();
    commit(repo, "first");
    const tip = commit(repo, "tip");
    expect(choose(repo, { EVENT_NAME: "workflow_run", RUN_SHA: tip })).toEqual({
      skip: "false",
      commit: tip,
    });
  });

  it("不在 main 上的提交不上线", () => {
    const repo = repository();
    const base = commit(repo, "base");
    git(repo, "checkout", "-q", "-b", "side");
    const side = commit(repo, "side");
    git(repo, "checkout", "-q", "-");
    git(repo, "reset", "-q", "--hard", base);
    commit(repo, "main-only");
    expect(choose(repo, { EVENT_NAME: "workflow_run", RUN_SHA: side })).toEqual({ skip: "true" });
  });

  it("手动触发不填提交时上线 main 最新", () => {
    const repo = repository();
    commit(repo, "first");
    const tip = commit(repo, "tip");
    expect(choose(repo, { EVENT_NAME: "workflow_dispatch", RUN_SHA: "" })).toEqual({
      skip: "false",
      commit: tip,
    });
  });

  it("确认后等 10 分钟再上线，让这段时间内的合并并成一次；手动触发不等", () => {
    expect(target.env.DEPLOY_DEBOUNCE_SECONDS).toContain(
      "github.event_name == 'workflow_run' && '600'",
    );
    expect(target.env.DEPLOY_DEBOUNCE_SECONDS).toContain("|| '0'");
    expect(target.run).toContain("deploy-batch.mjs");
    expect(target.run).toContain("DEPLOY_BATCH_UNAVAILABLE");
  });

  it("同一时间只排一个待上线的运行，新的替换旧的，正在跑的不取消", () => {
    expect(workflow.concurrency).toEqual({
      group: "deploy-production",
      "cancel-in-progress": false,
    });
  });

  it("[I-261219-jupm] 等完 10 分钟取 main 时连不上 GitHub，退避重试，用完才失败", () => {
    const repo = repository();
    const confirmed = commit(repo, "confirmed");
    git(repo, "remote", "add", "origin", "https://127.0.0.1:9/unreachable.git");
    const child = run(repo, {
      EVENT_NAME: "workflow_run",
      RUN_SHA: confirmed,
      DEPLOY_DEBOUNCE_SECONDS: "1",
      DEPLOY_FETCH_RETRY_SECONDS: "0 0 0",
    });
    expect(child.status).not.toBe(0);
    expect(child.stdout.match(/DEPLOY_FETCH_RETRY /gu)).toHaveLength(3);
    expect(child.stderr).toContain("unable to access '");
  });

  it("[I-261219-jupm] 不是网络的取 main 失败不重试", () => {
    const repo = repository();
    const confirmed = commit(repo, "confirmed");
    git(repo, "remote", "add", "origin", path.join(repo, "not-a-repository"));
    const child = run(repo, {
      EVENT_NAME: "workflow_run",
      RUN_SHA: confirmed,
      DEPLOY_DEBOUNCE_SECONDS: "1",
      DEPLOY_FETCH_RETRY_SECONDS: "0 0 0",
    });
    expect(child.status).not.toBe(0);
    expect(child.stdout).not.toContain("DEPLOY_FETCH_RETRY");
  });

  it("[I-261219-jupm] 重试一次后连上时照常上线", () => {
    const repo = repository();
    const confirmed = commit(repo, "confirmed");
    const origin = mkdtempSync(path.join(os.tmpdir(), "deploy-origin-"));
    directories.push(origin);
    git(origin, "init", "-q", "--bare");
    git(repo, "push", "-q", origin, "HEAD:refs/heads/main");
    const flaky = path.join(repo, ".flaky-git");
    writeFileSync(
      flaky,
      `#!/bin/bash\nif [ "$1" = fetch ] && [ ! -e "${repo}/.tried" ]; then touch "${repo}/.tried"; echo "fatal: unable to access 'https://github.com/x/': Failed to connect" >&2; exit 128; fi\nexec ${spawnSync("bash", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim()} "$@"\n`,
      { mode: 0o755 },
    );
    const bin = path.join(repo, ".bin");
    spawnSync("mkdir", ["-p", bin]);
    spawnSync("cp", [flaky, path.join(bin, "git")]);
    git(repo, "remote", "add", "origin", origin);
    const child = run(repo, {
      EVENT_NAME: "workflow_run",
      RUN_SHA: confirmed,
      DEPLOY_DEBOUNCE_SECONDS: "1",
      DEPLOY_FETCH_RETRY_SECONDS: "0 0 0",
      PATH: `${bin}:${process.env.PATH}`,
    });
    expect(child.status, child.stderr).toBe(0);
    expect(child.stdout.match(/DEPLOY_FETCH_RETRY /gu)).toHaveLength(1);
  });
});
