import { spawn, spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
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
const servers = [];
const TESTED = "scripts/delivery-mode/tested-commit.mjs";
const READER = "scripts/github-reader.mjs";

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
  git(repo, "init", "-q", "-b", "main");
  mkdirSync(path.join(repo, path.dirname(TESTED)), { recursive: true });
  for (const file of [TESTED, READER])
    copyFileSync(path.join(repositoryRoot, file), path.join(repo, file));
  writeFileSync(path.join(repo, ".gitignore"), ".output\n.summary\n.bin/\n.tried\n");
  return repo;
}

function published(repo) {
  const origin = mkdtempSync(path.join(os.tmpdir(), "deploy-origin-"));
  directories.push(origin);
  git(origin, "init", "-q", "--bare");
  git(repo, "remote", "add", "origin", origin);
  git(repo, "push", "-q", "origin", "HEAD:refs/heads/main");
  return origin;
}

const candidate = (repo, sha, overrides = {}) => ({
  id: 7001,
  event: "workflow_dispatch",
  status: "completed",
  conclusion: "success",
  path: ".github/workflows/ci.yml",
  repository: { full_name: "owner/name" },
  head_branch: "mq/9001-1",
  head_sha: "c".repeat(40),
  head_commit: { id: "c".repeat(40), tree_id: git(repo, "rev-parse", `${sha}^{tree}`) },
  ...overrides,
});

async function github(answer) {
  const seen = [];
  const server = createServer((request, response) => {
    seen.push(new URL(request.url, "http://127.0.0.1"));
    const token = request.headers.authorization?.replace("Bearer ", "");
    const id = /\/actions\/runs\/(\d+)$/u.exec(seen.at(-1).pathname)?.[1];
    const { status = 200, runs = [], now, headers = {}, message } = answer(seen.length, token);
    response.writeHead(status, { "content-type": "application/json", ...headers });
    const run = (now ?? runs).find((entry) => String(entry.id) === id);
    response.end(JSON.stringify(message ? { message } : id ? run : { workflow_runs: runs }));
  });
  servers.push(server);
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  return { api: `http://127.0.0.1:${server.address().port}`, seen };
}

function choose(repo, environment) {
  const output = path.join(repo, ".output");
  writeFileSync(output, "");
  return new Promise((done) => {
    const child = spawn("bash", ["-e", "-o", "pipefail", "-c", target.run], {
      cwd: repo,
      env: {
        PATH: process.env.PATH,
        GITHUB_OUTPUT: output,
        GITHUB_STEP_SUMMARY: path.join(repo, ".summary"),
        GITHUB_REPOSITORY: "owner/name",
        DEPLOY_BATCH_WAIT_SECONDS: "0",
        DEPLOY_FETCH_RETRY_SECONDS: "0 0 0",
        DEPLOY_TESTED_RETRY_MS: "0 0 0",
        GITHUB_LIMIT_WAIT_MINUTES: String(target.env.GITHUB_LIMIT_WAIT_MINUTES),
        INPUT_COMMIT: "",
        ...environment,
      },
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("close", (status) =>
      done({
        status,
        stdout,
        stderr,
        chosen: Object.fromEntries(
          readFileSync(output, "utf8")
            .split("\n")
            .filter(Boolean)
            .map((line) => line.split("=")),
        ),
      }),
    );
  });
}

function fetched(directory) {
  const temporary = path.join(directory, "runner-temp");
  mkdirSync(path.join(temporary, "release-package"), { recursive: true });
  writeFileSync(path.join(temporary, "release-package/release-package.tar"), "the fetched package");
  return temporary;
}

afterEach(() => {
  for (const server of servers.splice(0)) server.close();
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

describe("合进 main 就上线：只认内容一模一样、通过了 CI 的合并队列候选", () => {
  it("main 一有推送就触发，不等合并后的重复确认，也没有固定等待", () => {
    expect(workflow.on.push).toEqual({ branches: ["main"] });
    expect(workflow.on.workflow_run).toBeUndefined();
    expect(target.run).not.toContain("DEBOUNCE");
    expect(existsSync(path.join(repositoryRoot, ".github/workflows/main.yml"))).toBe(false);
  });

  it("main 最新提交和通过的候选内容一样时，马上上线它，只问 GitHub 一次", async () => {
    const repo = repository();
    commit(repo, "first");
    const tip = commit(repo, "tip");
    published(repo);
    const { api, seen } = await github(() => ({ runs: [candidate(repo, tip)] }));
    const result = await choose(repo, { EVENT_NAME: "push", GITHUB_API_URL: api });
    expect(result.status, result.stderr).toBe(0);
    expect(result.chosen).toEqual({ skip: "false", commit: tip });
    expect(result.stdout).toContain(`DEPLOY_TESTED ${tip} candidate_run=7001`);
    expect(result.stdout).not.toContain("DEPLOY_BATCH_WAIT");
    expect(seen).toHaveLength(1);
    expect(seen[0].pathname).toBe("/repos/owner/name/actions/workflows/ci.yml/runs");
    expect(seen[0].searchParams.has("status")).toBe(false);
  });

  it("[I-261225-oh3a] 列表里的候选还没更新成通过时，直接读那一次运行，照样上线", async () => {
    const repo = repository();
    const tip = commit(repo, "tip");
    published(repo);
    const stale = candidate(repo, tip, { status: "in_progress", conclusion: null });
    const { api, seen } = await github(() => ({ runs: [stale], now: [candidate(repo, tip)] }));
    const result = await choose(repo, { EVENT_NAME: "push", GITHUB_API_URL: api });
    expect(result.status, result.stderr).toBe(0);
    expect(result.chosen).toEqual({ skip: "false", commit: tip });
    expect(seen.map(({ pathname }) => pathname)).toEqual([
      "/repos/owner/name/actions/workflows/ci.yml/runs",
      "/repos/owner/name/actions/runs/7001",
    ]);
  });

  it("一批合到一半时等一下再看，上线这一批的最后一个提交", async () => {
    const repo = repository();
    commit(repo, "first-of-batch");
    const origin = published(repo);
    const last = commit(repo, "last-of-batch");
    const { api, seen } = await github((count) => {
      if (count === 1) git(repo, "push", "-q", origin, `${last}:refs/heads/main`);
      return { runs: [candidate(repo, last)] };
    });
    const result = await choose(repo, { EVENT_NAME: "push", GITHUB_API_URL: api });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout.match(/DEPLOY_BATCH_WAIT /gu)).toHaveLength(1);
    expect(result.chosen).toEqual({ skip: "false", commit: last });
    expect(seen).toHaveLength(2);
  });

  it.each([
    ["没有候选", () => []],
    ["候选的内容不一样", (repo, base) => [candidate(repo, base)]],
    [
      "同样内容只有 PR 自己的 CI 通过",
      (repo, _base, tip) => [candidate(repo, tip, { event: "pull_request" })],
    ],
    [
      "同样内容是手动在普通分支上跑的",
      (repo, _base, tip) => [candidate(repo, tip, { head_branch: "claude/some-branch" })],
    ],
    [
      "同样内容的候选没通过",
      (repo, _base, tip) => [candidate(repo, tip, { conclusion: "failure" })],
    ],
    [
      "同样内容的候选还在跑",
      (repo, _base, tip) => [candidate(repo, tip, { status: "in_progress", conclusion: null })],
    ],
    [
      "同样内容跑的是别的工作流",
      (repo, _base, tip) => [candidate(repo, tip, { path: ".github/workflows/quality.yml" })],
    ],
    [
      "同样内容来自别的仓库",
      (repo, _base, tip) => [candidate(repo, tip, { repository: { full_name: "fork/name" } })],
    ],
  ])("反向：%s，最新提交就不自动上线，并且报错说清楚", async (_name, runs) => {
    const repo = repository();
    const base = commit(repo, "base");
    const tip = commit(repo, "tip");
    published(repo);
    const { api, seen } = await github(() => ({ runs: runs(repo, base, tip) }));
    const result = await choose(repo, { EVENT_NAME: "push", GITHUB_API_URL: api });
    expect(result.status).toBe(1);
    expect(result.chosen).toEqual({});
    expect(result.stdout).toContain(`::error title=DEPLOY_UNTESTED::main 最新提交 ${tip}`);
    expect(seen.filter(({ pathname }) => pathname.endsWith("/ci.yml/runs"))).toHaveLength(2);
  });

  it("GitHub 接口一时出错会重试，一直读不到就失败，不当成测过", async () => {
    const repo = repository();
    const tip = commit(repo, "tip");
    published(repo);
    const flaky = await github((count) =>
      count < 3 ? { status: 502 } : { runs: [candidate(repo, tip)] },
    );
    const recovered = await choose(repo, { EVENT_NAME: "push", GITHUB_API_URL: flaky.api });
    expect(recovered.status, recovered.stderr).toBe(0);
    expect(recovered.chosen.commit).toBe(tip);
    const down = await github(() => ({ status: 502 }));
    const failed = await choose(repo, { EVENT_NAME: "push", GITHUB_API_URL: down.api });
    expect(failed.status).toBe(1);
    expect(failed.chosen).toEqual({});
    expect(failed.stderr).toContain("DEPLOY_TESTED_UNAVAILABLE");
    expect(down.seen).toHaveLength(4);
    const refused = await github(() => ({ status: 403 }));
    expect((await choose(repo, { EVENT_NAME: "push", GITHUB_API_URL: refused.api })).status).toBe(
      1,
    );
    expect(refused.seen).toHaveLength(1);
  });

  const usedUp = (seconds, limit = 1000) => ({
    status: 403,
    message: "API rate limit exceeded for installation.",
    headers: {
      "x-ratelimit-limit": String(limit),
      "x-ratelimit-used": String(limit),
      "x-ratelimit-remaining": "0",
      "x-ratelimit-reset": String(Math.floor(Date.now() / 1000) + seconds),
    },
  });
  const tokens = { GITHUB_TOKEN: "queue-app", GITHUB_SPARE_TOKEN: "shared" };

  it("[I-261223-zero] 公用的读取次数被别的工作流用完时，用合并队列 App 自己的那份照常上线", async () => {
    const repo = repository();
    const tip = commit(repo, "tip");
    published(repo);
    const { api, seen } = await github((_count, token) =>
      token === "queue-app" ? { runs: [candidate(repo, tip)] } : usedUp(3000),
    );
    const result = await choose(repo, { EVENT_NAME: "push", GITHUB_API_URL: api, ...tokens });
    expect(result.status, result.stderr).toBe(0);
    expect(result.chosen).toEqual({ skip: "false", commit: tip });
    expect(seen).toHaveLength(1);
    for (const id of ["target", "brake"]) {
      const { env } = workflow.jobs.deploy.steps.find((step) => step.id === id);
      expect(env.GITHUB_TOKEN).toContain("steps.app.outputs.token");
      expect(env.GITHUB_SPARE_TOKEN).toContain("github.token");
    }
    const app = workflow.jobs.deploy.steps.findIndex((step) => step.id === "app");
    expect(app).toBeLessThan(workflow.jobs.deploy.steps.indexOf(target));
    expect(workflow.jobs.deploy.steps[app]).toMatchObject({
      "continue-on-error": true,
      with: { "permission-actions": "read" },
    });
  });

  it.each([
    ["App 的令牌没换到", { GITHUB_TOKEN: "" }, undefined],
    ["App 的令牌过期了", {}, { status: 401, message: "Bad credentials" }],
    ["App 自己的次数也用完了", {}, usedUp(3000, 5000)],
  ])("%s时改用公用的那份，不等", async (_name, environment, answer) => {
    const repo = repository();
    const tip = commit(repo, "tip");
    published(repo);
    const { api, seen } = await github((_count, token) =>
      token === "shared" ? { runs: [candidate(repo, tip)] } : answer,
    );
    const result = await choose(repo, {
      EVENT_NAME: "push",
      GITHUB_API_URL: api,
      ...tokens,
      ...environment,
    });
    expect(result.status, result.stderr).toBe(0);
    expect(result.chosen.commit).toBe(tip);
    expect(seen).toHaveLength(answer ? 2 : 1);
    expect(result.stderr).not.toContain("LIMIT_WAIT");
    expect(result.stderr).toContain("DEPLOY_TESTED_ALLOWANCE");
  });

  it("两份都用完时，等到 GitHub 说的恢复时刻再问，不提前问", async () => {
    const repo = repository();
    const tip = commit(repo, "tip");
    published(repo);
    let resetAt;
    let answeredAt;
    const { api, seen } = await github((count) => {
      if (count <= 2) {
        const refused = usedUp(count === 1 ? 3000 : 2);
        if (count === 2) resetAt = Number(refused.headers["x-ratelimit-reset"]) * 1000;
        return refused;
      }
      answeredAt = Date.now();
      return { runs: [candidate(repo, tip)] };
    });
    const result = await choose(repo, { EVENT_NAME: "push", GITHUB_API_URL: api, ...tokens });
    expect(result.status, result.stderr).toBe(0);
    expect(result.chosen.commit).toBe(tip);
    expect(seen).toHaveLength(3);
    expect(answeredAt).toBeGreaterThanOrEqual(resetAt);
    expect(result.stderr).toContain("used=1000/1000 API rate limit exceeded");
    expect(result.stderr).toContain("DEPLOY_TESTED_LIMIT_WAIT");
  });

  it("恢复时刻比上限还远就马上失败，写明用了多少、什么时候恢复", async () => {
    const repo = repository();
    commit(repo, "tip");
    published(repo);
    const { api, seen } = await github(() => usedUp(2 * 3600));
    const result = await choose(repo, { EVENT_NAME: "push", GITHUB_API_URL: api, ...tokens });
    expect(result.status).toBe(1);
    expect(result.chosen).toEqual({});
    expect(seen).toHaveLength(2);
    expect(result.stderr).toMatch(/DEPLOY_TESTED_UNAVAILABLE .*used=1000\/1000 .*resets=20/u);
  });

  it("手动触发不查候选：不填提交时上线 main 最新，填了就上线填的那个，不在 main 上的不上线", async () => {
    const repo = repository();
    const first = commit(repo, "first");
    git(repo, "checkout", "-q", "-b", "side");
    const side = commit(repo, "side");
    git(repo, "checkout", "-q", "main");
    const tip = commit(repo, "tip");
    const manual = { EVENT_NAME: "workflow_dispatch" };
    expect((await choose(repo, manual)).chosen).toEqual({ skip: "false", commit: tip });
    git(repo, "checkout", "-q", "main");
    expect((await choose(repo, { ...manual, INPUT_COMMIT: first })).chosen).toEqual({
      skip: "false",
      commit: first,
    });
    git(repo, "checkout", "-q", "main");
    expect((await choose(repo, { ...manual, INPUT_COMMIT: side })).chosen).toEqual({
      skip: "true",
    });
  });

  it("[I-261230-rkn0] 上线后剩下的磁盘开不了项目电脑，另一个作业报红，但不算上线失败", () => {
    const { deploy, room } = workflow.jobs;
    const step = deploy.steps.find((candidate) => candidate.id === "deploy");
    const bin = mkdtempSync(path.join(os.tmpdir(), "deploy-room-"));
    directories.push(bin);
    const answered = (line) => {
      writeFileSync(path.join(bin, "ssh"), `#!/bin/bash\necho "${line}"\n`, { mode: 0o755 });
      writeFileSync(path.join(bin, "output"), "");
      const child = spawnSync("bash", ["-eo", "pipefail", "-c", step.run], {
        cwd: bin,
        encoding: "utf8",
        env: {
          PATH: `${bin}:${process.env.PATH}`,
          RUNNER_TEMP: fetched(bin),
          GITHUB_OUTPUT: path.join(bin, "output"),
          COMMIT: "a".repeat(40),
          PROD_HOST: "198.51.100.9",
        },
      });
      expect(child.status, child.stderr).toBe(0);
      return readFileSync(path.join(bin, "output"), "utf8");
    };
    expect(answered("CI_DEPLOY_ROOM_LOW free=1 wanted=2: x")).toBe("serving=true\nroom=low\n");
    expect(answered("CI_DEPLOY_ROOM_ENOUGH free=3 wanted=2")).toBe("serving=true\n");
    expect(deploy.outputs.room).toContain("steps.deploy.outputs.room");
    expect(room.needs).toBe("deploy");
    expect(room.if).toContain("needs.deploy.outputs.room == 'low'");
    expect(room.name).not.toBe(deploy.name);
    expect(spawnSync("bash", ["-c", room.steps[0].run]).status).toBe(1);
  });

  it("同一时间只排一个待上线的运行，新的替换旧的，正在跑的不取消", () => {
    expect(workflow.concurrency).toEqual({
      group: "deploy-production",
      "cancel-in-progress": false,
    });
  });

  it("[I-261219-jupm] 取 main 时连不上 GitHub，退避重试，用完才失败", async () => {
    const repo = repository();
    commit(repo, "tip");
    git(repo, "remote", "add", "origin", "https://127.0.0.1:9/unreachable.git");
    const result = await choose(repo, { EVENT_NAME: "push" });
    expect(result.status).not.toBe(0);
    expect(result.chosen).toEqual({});
    expect(result.stdout.match(/DEPLOY_FETCH_RETRY /gu)).toHaveLength(3);
    expect(result.stderr).toContain("unable to access '");
  });

  it("[I-261219-jupm] 不是网络的取 main 失败不重试", async () => {
    const repo = repository();
    commit(repo, "tip");
    git(repo, "remote", "add", "origin", path.join(repo, "not-a-repository"));
    const result = await choose(repo, { EVENT_NAME: "push" });
    expect(result.status).not.toBe(0);
    expect(result.stdout).not.toContain("DEPLOY_FETCH_RETRY");
  });

  it("[I-261219-jupm] 重试一次后连上时照常上线", async () => {
    const repo = repository();
    const tip = commit(repo, "tip");
    published(repo);
    const bin = path.join(repo, ".bin");
    mkdirSync(bin);
    writeFileSync(
      path.join(bin, "git"),
      `#!/bin/bash\nif [ "$1" = fetch ] && [ ! -e "${repo}/.tried" ]; then touch "${repo}/.tried"; echo "fatal: unable to access 'https://github.com/x/': Failed to connect" >&2; exit 128; fi\nexec ${spawnSync("bash", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim()} "$@"\n`,
      { mode: 0o755 },
    );
    const { api } = await github(() => ({ runs: [candidate(repo, tip)] }));
    const result = await choose(repo, {
      EVENT_NAME: "push",
      GITHUB_API_URL: api,
      PATH: `${bin}:${process.env.PATH}`,
    });
    expect(result.status, result.stderr).toBe(0);
    expect(result.chosen).toEqual({ skip: "false", commit: tip });
    expect(result.stdout.match(/DEPLOY_FETCH_RETRY /gu)).toHaveLength(1);
  });
});

describe("新版本已经在服务，就把它的路径从 Cloudflare 门禁放行（I-261224-728s）", () => {
  const steps = workflow.jobs.deploy.steps;
  const deploy = steps.find((step) => step.id === "deploy");
  const release = steps.find((step) => step.run?.includes("sync-cloudflare-public-paths.mjs"));
  const COMMIT = "a".repeat(40);

  function deployed({ said, status, sha256 = "" }) {
    const directory = mkdtempSync(path.join(os.tmpdir(), "deploy-serving-"));
    directories.push(directory);
    const bin = path.join(directory, "bin");
    mkdirSync(bin);
    writeFileSync(path.join(directory, "said"), said);
    writeFileSync(
      path.join(bin, "ssh"),
      `#!/bin/bash\ncat > ${JSON.stringify(path.join(directory, "sent"))}\ncat ${JSON.stringify(path.join(directory, "said"))}\nexit ${status}\n`,
      { mode: 0o755 },
    );
    const output = path.join(directory, "output");
    writeFileSync(output, "");
    const child = spawnSync("bash", ["-e", "-o", "pipefail", "-c", deploy.run], {
      cwd: directory,
      encoding: "utf8",
      env: {
        PATH: `${bin}:${process.env.PATH}`,
        RUNNER_TEMP: fetched(directory),
        PACKAGE_SHA256: sha256,
        GITHUB_OUTPUT: output,
        PROD_HOST: "host",
        COMMIT,
      },
    });
    expect(readFileSync(path.join(directory, "sent"), "utf8")).toBe("the fetched package");
    return { status: child.status, serving: readFileSync(output, "utf8") === "serving=true\n" };
  }

  it("[ADR-0436] 服务器说装上的就是取来的那份安装包才算过，装的是别的就报红", () => {
    const said = (sha256) =>
      `RELEASE_PACKAGE {"commit": "x", "sha256": "${sha256}"}\nPACKET_READY {}\nCI_DEPLOY_READY ${COMMIT}\n`;
    const [mine, other] = ["1".repeat(64), "2".repeat(64)];
    expect(deployed({ said: said(mine), status: 0, sha256: mine }).status).toBe(0);
    expect(deployed({ said: said(other), status: 0, sha256: mine })).toEqual({
      status: 1,
      serving: true,
    });
  });

  it("[ADR-0436] 取安装包在刹车之后、上线之前，上线用的就是取来的那一份", () => {
    const brake = steps.findIndex((step) => step.id === "brake");
    const fetching = steps.findIndex((step) => step.id === "package");
    expect(fetching).toBeGreaterThan(brake);
    expect(steps.indexOf(deploy)).toBeGreaterThan(fetching);
    expect(steps[fetching].if).toBe(deploy.if);
    expect(steps[fetching].run).toContain('fetch-package.mjs deploy "$COMMIT"');
    expect(deploy.env.PACKAGE_SHA256).toContain("steps.package.outputs.sha256");
    expect(deploy["continue-on-error"]).toBeUndefined();
  });

  it("放行只看新版本有没有在服务，前面的步骤红了也照样放行", () => {
    expect(steps.indexOf(release)).toBeGreaterThan(steps.indexOf(deploy));
    expect(release.if.slice(4, -3)).toBe(
      "!cancelled() && steps.brake.outputs.braked != 'true' && steps.deploy.outputs.serving == 'true'",
    );
  });

  it("上线全过，或没有要上线的东西：放行", () => {
    expect(deployed({ said: `CI_DEPLOY_READY ${COMMIT}\n`, status: 0 })).toEqual({
      status: 0,
      serving: true,
    });
    expect(deployed({ said: "", status: 0 })).toEqual({ status: 0, serving: true });
  });

  it("新版本在服务、只是浏览器走查没过：作业照样红，路径照样放行", () => {
    const said = `CI_DEPLOY_READY ${COMMIT}\nCI_DEPLOY_REFUSED BROWSER_BROKEN: the release runs with the same browser as before\n`;
    expect(deployed({ said, status: 10 })).toEqual({ status: 10, serving: true });
  });

  it("新版本没有在服务，或说的是别的提交：不放行", () => {
    expect(deployed({ said: "CI_DEPLOY_REFUSED PREPARE_FAILED: x\n", status: 3 })).toEqual({
      status: 3,
      serving: false,
    });
    expect(
      deployed({ said: `CI_DEPLOY_READY ${"b".repeat(40)}\nCI_DEPLOY_NOT_READY\n`, status: 5 }),
    ).toEqual({ status: 5, serving: false });
  });
});
