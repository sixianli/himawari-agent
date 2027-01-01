import { execFileSync, spawn } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { INCIDENT_DIRECTORY, INCIDENT_LIST } from "../../scripts/check-incident-gates.mjs";
import {
  RETRY_DELAYS_MS,
  RUN_RULE_FILE,
  readRunClaims,
  withMainCounts,
} from "../../scripts/check-incident-runs.mjs";

const roots = [];
const servers = [];
afterEach(async () => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  for (const server of servers.splice(0)) await new Promise((done) => server.close(done));
});

const header = `| 编号 | 日期 | 现象 | 根因 | 次数 | 门槛（文件或命令） | 状态 |
| --- | --- | --- | --- | --- | --- | --- |`;
const row = (count) =>
  `| I-01 | 2026-11-27 | 现象 | 根因 | ${count} | 无 | ${Number(count) >= 2 ? "等 Andy" : "缺门槛"} |`;
const identity = ["-c", "user.name=test", "-c", "user.email=test@example.invalid"];

function setCount(root, count) {
  mkdirSync(join(root, INCIDENT_DIRECTORY), { recursive: true });
  writeFileSync(join(root, INCIDENT_LIST), "# 清单\n\n规则\n");
  writeFileSync(join(root, INCIDENT_DIRECTORY, "I-01.md"), `${header}\n${row(count)}\n`);
}

function commit(root, message) {
  writeFileSync(join(root, "work.txt"), `${message}\n${Math.random()}\n`);
  execFileSync("git", ["add", "-A"], { cwd: root });
  execFileSync("git", [...identity, "commit", "-q", "--no-verify", "-m", message], { cwd: root });
}

function repository(count = "1") {
  const root = mkdtempSync(join(tmpdir(), "incident-runs-"));
  roots.push(root);
  mkdirSync(join(root, "docs"), { recursive: true });
  mkdirSync(join(root, "scripts"), { recursive: true });
  setCount(root, count);
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: root });
  copyFileSync("scripts/check-incident-gates.mjs", join(root, "scripts/check-incident-gates.mjs"));
  copyFileSync("scripts/pull-request-base.mjs", join(root, "scripts/pull-request-base.mjs"));
  copyFileSync("scripts/github-reader.mjs", join(root, "scripts/github-reader.mjs"));
  copyFileSync(RUN_RULE_FILE, join(root, RUN_RULE_FILE));
  commit(root, "add the rule\n\nIncident: none");
  return root;
}

const run = (id, name = "Deploy production", extra = {}) => ({
  id,
  name,
  path: ".github/workflows/deploy.yml",
  event: "workflow_run",
  head_branch: "main",
  conclusion: "failure",
  html_url: `https://example.invalid/runs/${id}`,
  ...extra,
});

async function github(runs, details = {}, { failures = () => 0, pulls = {}, suiteState } = {}) {
  const requests = [];
  const seen = new Map();
  const server = createServer((request, response) => {
    requests.push(request.url);
    const url = new URL(request.url, "http://127.0.0.1");
    response.setHeader("content-type", "application/json");
    const attempt = (seen.get(request.url) ?? 0) + 1;
    seen.set(request.url, attempt);
    if (attempt <= failures(url.pathname)) {
      response.statusCode = 502;
      response.end(JSON.stringify({ message: "Server Error" }));
    } else if (url.pathname === "/repos/owner/name") {
      response.end(JSON.stringify({ default_branch: "main" }));
    } else if (url.pathname === "/repos/owner/name/actions/runs") {
      response.end(JSON.stringify({ workflow_runs: runs }));
    } else if (/^\/repos\/owner\/name\/actions\/runs\/\d+\/jobs$/.test(url.pathname)) {
      const id = url.pathname.split("/").at(-2);
      response.end(
        JSON.stringify({
          jobs: (details[id] ?? [{ id: Number(id), name: "job", conclusion: "failure" }]).map(
            ({ id: jobId, name, conclusion }) => ({ id: jobId, name, conclusion }),
          ),
        }),
      );
    } else if (suiteState && url.pathname === "/repos/owner/name/contents/state.json") {
      const content = Buffer.from(JSON.stringify(suiteState)).toString("base64");
      response.end(JSON.stringify({ content, ref: url.searchParams.get("ref") }));
    } else if (url.pathname === "/repos/owner/name/pulls") {
      response.end(
        JSON.stringify(
          Object.entries(pulls).map(([number, pull]) => ({
            number: Number(number),
            ...(Array.isArray(pull) ? {} : pull),
          })),
        ),
      );
    } else if (/^\/repos\/owner\/name\/pulls\/\d+\/commits$/.test(url.pathname)) {
      const number = url.pathname.split("/").at(-2);
      response.end(
        JSON.stringify(
          [pulls[number].messages ?? pulls[number]]
            .flat()
            .map((message) => ({ commit: { message } })),
        ),
      );
    } else if (/^\/repos\/owner\/name\/check-runs\/\d+\/annotations$/.test(url.pathname)) {
      const jobId = Number(url.pathname.split("/").at(-2));
      const job = Object.values(details)
        .flat()
        .find((candidate) => candidate.id === jobId);
      response.end(JSON.stringify(job?.annotations ?? []));
    } else {
      response.statusCode = 404;
      response.end("{}");
    }
  });
  servers.push(server);
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  return { api: `http://127.0.0.1:${server.address().port}`, requests };
}

function head(root) {
  return execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
}

function pullRequest(root, base, prHead) {
  const event = join(root, "..", `${root.split("/").at(-1)}-event.json`);
  const pull = { base: { sha: base }, ...(prHead ? { head: { sha: prHead } } : {}) };
  writeFileSync(event, JSON.stringify({ pull_request: pull }));
  roots.push(event);
  return event;
}

function deployWorkflow(root) {
  mkdirSync(join(root, ".github/workflows"), { recursive: true });
  mkdirSync(join(root, "scripts/deploy"), { recursive: true });
  writeFileSync(
    join(root, ".github/workflows/deploy.yml"),
    "jobs:\n  deploy:\n    steps:\n      - run: bash scripts/deploy/run.sh\n",
  );
  writeFileSync(join(root, "scripts/deploy/run.sh"), "echo deploy\n");
  commit(root, "add deploy\n\nIncident: none");
}

function check(root, api, { event = "", args = [] } = {}) {
  return new Promise((done) => {
    const child = spawn("node", [join(root, RUN_RULE_FILE), ...args], {
      cwd: root,
      env: {
        ...process.env,
        GITHUB_API_URL: api,
        GITHUB_REPOSITORY: "owner/name",
        GITHUB_EVENT_PATH: event,
        GITHUB_STEP_SUMMARY: "",
        GH_TOKEN: "",
        INCIDENT_RUNS_RETRY_DELAYS_MS: "1,1,1,1",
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
    child.on("close", (status) => done({ status, stdout, stderr }));
  });
}

it("GitHub 连着一分钟回 503 也等得过去，但总共不超过两分钟半，作业还有时间报错", () => {
  const waited = RETRY_DELAYS_MS.reduce((sum, delay) => sum + delay, 0);
  expect(waited).toBeGreaterThanOrEqual(60_000);
  expect(waited).toBeLessThanOrEqual(150_000);
});

describe("failed runs on the default branch are counted without anyone remembering to", () => {
  it("合并后整套 iPhone 测试红了、程序已经处理过的运行不用人认领；程序自己没跑完的仍要认领", async () => {
    const suite = { path: ".github/workflows/main-iphone.yml" };
    const failed = [11, 12, 13].map((id) => run(id, "Main iPhone suite", suite));
    const root = repository();
    const handled = await github(failed, {}, { suiteState: { settledRuns: ["11", "12", "13"] } });
    expect((await check(root, handled.api)).status).toBe(0);
    const partly = await github(failed, {}, { suiteState: { settledRuns: ["11"] } });
    expect((await check(root, partly.api)).stderr).toContain("failures=2 runs=12,13");
    const never = await github(failed);
    expect((await check(root, never.api)).stderr).toContain("failures=3 runs=11,12,13");
    const other = await github(
      [run(11), run(12)],
      {},
      { suiteState: { settledRuns: ["11", "12"] } },
    );
    expect((await check(root, other.api)).status).toBe(1);
  });

  it("refuses two unclaimed failures of one workflow and asks only for runs since the rule", async () => {
    const root = repository();
    const { api, requests } = await github([run(11), run(12)]);
    const result = await check(root, api);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      'INCIDENT_RUNS_UNCLAIMED workflow="Deploy production" failures=2 runs=11,12',
    );
    expect(result.stderr).toContain("INCIDENT_RUNS_HELP");
    const listed = new URL(
      requests.find((url) => url.includes("/actions/runs")),
      api,
    );
    expect(listed.searchParams.get("branch")).toBe("main");
    expect(listed.searchParams.get("status")).toBe("failure");
    expect(listed.searchParams.get("created")).toMatch(/^>=\d{4}-\d{2}-\d{2}T/);
  });

  it("passes one failure, failures on other branches, pull requests and other conclusions", async () => {
    const root = repository();
    const { api } = await github([
      run(11),
      run(13, "Deploy production", { head_branch: "feature" }),
      run(14, "Deploy production", { event: "pull_request" }),
      run(15, "Deploy production", { conclusion: "cancelled" }),
      run(16, "CI"),
    ]);
    const result = await check(root, api);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      'INCIDENT_RUNS_PENDING workflow="Deploy production" failures=1',
    );
  });

  it("passes once a commit claims the runs and the incident counts at least that many", async () => {
    const root = repository("2");
    commit(root, "fix: deploy\n\nIncident: I-01\nIncident-run: 11, 12 I-01");
    const { api } = await github([run(11), run(12), run(13, "CI")]);
    const result = await check(root, api);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("INCIDENT_RUNS passed");
  });

  it("refuses a claim the incident count does not cover", async () => {
    const root = repository("2");
    commit(root, "fix: deploy\n\nIncident: I-01\nIncident-run: 11 12 13 I-01");
    const { api } = await github([run(11), run(12), run(13)]);
    const result = await check(root, api);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("INCIDENT_COUNT_BELOW_RUNS I-01 table=2 claimedRuns=3");
  });

  it("refuses claims naming an incident the list does not have", async () => {
    const root = repository();
    commit(root, "fix: x\n\nIncident: none\nIncident-run: 11 I-77");
    const { api } = await github([run(11)]);
    const result = await check(root, api);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("INCIDENT_RUN_CLAIM_UNKNOWN run=11 I-77");
  });

  it("lets a later commit move a pushed claim that named an incident the list no longer has", async () => {
    const root = repository();
    commit(root, "fix: x\n\nIncident: none\nIncident-run: 11 I-77");
    const wrong = head(root);
    const { api } = await github([run(11)]);
    const before = await check(root, api);
    expect(before.status).toBe(1);
    expect(before.stderr).toContain("INCIDENT_RUN_CLAIM_UNKNOWN run=11 I-77");
    commit(
      root,
      `docs: claim it where it belongs\n\nIncident: none\nIncident-amend: ${wrong.slice(0, 9)} Incident-run: 11 I-01`,
    );
    const after = await check(root, api);
    expect(after.status).toBe(0);
    expect(after.stdout).toContain("INCIDENT_RUNS passed");
  });

  it("does not count runs whose only problem was that GitHub never gave a job a machine", async () => {
    const recorded = JSON.parse(
      readFileSync("test/tooling/fixtures/capacity-runs/runs.json", "utf8"),
    );
    const capacityRuns = [
      "46837866475",
      "46881157906",
      "46947537975",
      "46954261434",
      "46905777121",
      "46913185639",
    ];
    const root = repository();
    const { api } = await github(
      capacityRuns.map((id) => run(Number(id))),
      recorded,
    );
    const result = await check(root, api);
    expect(result.stderr).not.toContain("INCIDENT_RUNS_UNCLAIMED");
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      `INCIDENT_RUNS_CAPACITY_CANCELLED runs=${capacityRuns.join(",")}`,
    );
  });

  it("[I-261230-w2mo] 照额度线没考的不算失败；REVERSE: 同一场里别的作业也红了、或者是考场坏了，照算", async () => {
    const kept = {
      id: 1,
      name: "eval/project-github-exam",
      conclusion: "failure",
      annotations: [
        {
          message:
            "EVAL_QUOTA_KEPT_FOR_PRODUCTION 套餐的每周额度（上限 84%）用到头了，剩下的留给生产，这次不考。",
        },
        { message: "Process completed with exit code 1." },
      ],
    };
    const broken = { ...kept, annotations: [{ message: "Process completed with exit code 1." }] };
    const root = repository();
    const { api } = await github([run(11), run(12), run(13)], {
      11: [kept],
      12: [{ ...kept, id: 2 }],
      13: [{ ...kept, id: 3 }],
    });
    const refused = await check(root, api);
    expect(refused.stderr).not.toContain("INCIDENT_RUNS_UNCLAIMED");
    expect(refused.status).toBe(0);
    expect(refused.stdout).toContain("INCIDENT_RUNS_EXAM_NOT_TAKEN runs=11,12,13");

    const real = await github([run(11), run(12), run(13)], {
      11: [kept],
      12: [
        { ...kept, id: 2 },
        { ...broken, id: 4 },
      ],
      13: [{ ...broken, id: 3 }],
    });
    const counted = await check(repository(), real.api);
    expect(counted.status).toBe(1);
    expect(counted.stderr).toContain("failures=2 runs=12,13");
  });

  it("still counts a run where a test really failed, and one cancelled for another reason", async () => {
    const recorded = JSON.parse(
      readFileSync("test/tooling/fixtures/capacity-runs/runs.json", "utf8"),
    );
    const root = repository();
    const { api } = await github([run(46815887316), run(46954261434)], {
      ...recorded,
      46954261434: recorded["46954261434"].map((job) => ({
        ...job,
        annotations: [{ message: "The run was canceled by a person." }],
      })),
    });
    const result = await check(root, api);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      'INCIDENT_RUNS_UNCLAIMED workflow="Deploy production" failures=2 runs=46815887316,46954261434',
    );
  });

  it("blocks only a PR that touches the failing workflow or the files it runs", async () => {
    const root = repository();
    deployWorkflow(root);
    const base = head(root);
    commit(root, "docs: unrelated\n\nIncident: none");
    const { api } = await github([run(11), run(12), run(13)]);
    const unrelated = await check(root, api, { event: pullRequest(root, base) });
    expect(unrelated.status).toBe(0);
    expect(unrelated.stdout).toContain(
      'INCIDENT_RUNS_UNCLAIMED_ELSEWHERE workflow="Deploy production" failures=3 runs=11,12,13',
    );
    expect(unrelated.stdout).toContain(
      "runs GitHub never gave a machine are not filtered out here",
    );
    writeFileSync(join(root, "scripts/deploy/run.sh"), "echo fixed\n");
    commit(root, "fix: deploy\n\nIncident: none");
    const related = await check(root, api, { event: pullRequest(root, base) });
    expect(related.status).toBe(1);
    expect(related.stderr).toContain(
      'INCIDENT_RUNS_UNCLAIMED workflow="Deploy production" failures=3',
    );
  });

  it("judges a PR by its own changes, not by what main gained after the PR's base", async () => {
    const root = repository();
    deployWorkflow(root);
    const base = head(root);
    execFileSync("git", ["checkout", "-q", "-b", "pr"], { cwd: root });
    writeFileSync(join(root, "docs/notes.md"), "unrelated\n");
    execFileSync("git", ["add", "docs/notes.md"], { cwd: root });
    execFileSync("git", [...identity, "commit", "-q", "--no-verify", "-m", "docs: unrelated"], {
      cwd: root,
    });
    const prHead = head(root);
    execFileSync("git", ["checkout", "-q", "main"], { cwd: root });
    writeFileSync(join(root, "scripts/deploy/run.sh"), "echo changed on main\n");
    commit(root, "fix: deploy on main\n\nIncident: none");
    execFileSync("git", [...identity, "merge", "-q", "--no-ff", "--no-edit", "pr"], { cwd: root });
    const { api } = await github([run(11), run(12)]);
    const result = await check(root, api, { event: pullRequest(root, base, prHead) });
    expect(result.stderr).not.toContain("INCIDENT_RUNS_UNCLAIMED");
    expect(result.status).toBe(0);
  });

  it("counts a claim that is on origin/main even when the checked-out commit predates it", async () => {
    const root = repository("2");
    deployWorkflow(root);
    const stale = head(root);
    commit(root, "docs: claim\n\nIncident-run: 11 12 I-01\nIncident: I-01");
    execFileSync("git", ["update-ref", "refs/remotes/origin/main", head(root)], { cwd: root });
    execFileSync("git", ["checkout", "-q", "--detach", stale], { cwd: root });
    const { api } = await github([run(11), run(12), run(13)]);
    const result = await check(root, api);
    expect(result.stderr).not.toContain("INCIDENT_RUNS_UNCLAIMED");
    expect(result.status).toBe(0);
  });

  it("reads incident counts from origin/main too, so a PR behind main is not failed by main's own claim (PR 981 run 47254094646)", async () => {
    const root = repository("1");
    deployWorkflow(root);
    const stale = head(root);
    setCount(root, "2");
    commit(root, "docs: claim\n\nIncident-run: 11 12 I-01\nIncident: I-01");
    execFileSync("git", ["update-ref", "refs/remotes/origin/main", head(root)], { cwd: root });
    execFileSync("git", ["checkout", "-q", "--detach", stale], { cwd: root });
    const { api } = await github([run(11), run(12)]);
    const result = await check(root, api);
    expect(result.stderr).not.toContain("INCIDENT_COUNT_BELOW_RUNS");
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("INCIDENT_RUNS passed");
  });

  it("lists unclaimed failures in report mode without failing", async () => {
    const root = repository("2");
    deployWorkflow(root);
    const { api } = await github([run(11), run(12), run(13)]);
    const result = await check(root, api, { args: ["--report"] });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      'INCIDENT_RUNS_UNCLAIMED_ELSEWHERE workflow="Deploy production"',
    );
  });

  it("rides out GitHub answering 502 Server Error a few times on every route, as on PR 981", async () => {
    const root = repository();
    const { api, requests } = await github([run(11), run(12)], {}, { failures: () => 2 });
    const result = await check(root, api);
    expect(result.status).toBe(1);
    expect(result.stderr).not.toContain("INCIDENT_RUNS_UNAVAILABLE");
    expect(result.stderr).toContain(
      'INCIDENT_RUNS_UNCLAIMED workflow="Deploy production" failures=2 runs=11,12',
    );
    expect(requests.filter((url) => url === "/repos/owner/name/actions/runs/11/jobs")).toHaveLength(
      3,
    );
  });

  it("still fails closed when GitHub keeps answering 502, and does not retry a 404", async () => {
    const root = repository();
    const { api, requests } = await github(
      [run(11), run(12)],
      {},
      {
        failures: (route) => (route.endsWith("/jobs") ? 99 : 0),
      },
    );
    const result = await check(root, api);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "INCIDENT_RUNS_UNAVAILABLE /repos/owner/name/actions/runs/11/jobs status=502 attempts=5",
    );
    expect(requests.filter((url) => url.endsWith("/jobs"))).toHaveLength(5);
    const missing = await github([]);
    const gone = await check(root, missing.api.replace(/$/, "/nowhere"));
    expect(gone.status).toBe(1);
    expect(gone.stderr).toContain("status=404 attempts=1");
    expect(missing.requests).toHaveLength(1);
  });

  it("asks GitHub about jobs only for workflows that could block this PR", async () => {
    const root = repository();
    deployWorkflow(root);
    const base = head(root);
    commit(root, "docs: unrelated\n\nIncident: none");
    const failing = [
      run(11),
      run(12),
      run(13),
      run(14, "CI", { path: ".github/workflows/ci.yml" }),
    ];
    const { api, requests } = await github(failing);
    const unrelated = await check(root, api, { event: pullRequest(root, base) });
    expect(unrelated.status).toBe(0);
    expect(requests.filter((url) => url.includes("/jobs"))).toEqual([]);
    writeFileSync(join(root, "scripts/deploy/run.sh"), "echo fixed\n");
    commit(root, "fix: deploy\n\nIncident: none");
    const touched = await github(failing);
    const related = await check(root, touched.api, { event: pullRequest(root, base) });
    expect(related.status).toBe(1);
    expect(touched.requests.filter((url) => url.includes("/jobs")).sort()).toEqual([
      "/repos/owner/name/actions/runs/11/jobs",
      "/repos/owner/name/actions/runs/12/jobs",
      "/repos/owner/name/actions/runs/13/jobs",
    ]);
  });

  it("counts a claim pushed in an open pull request, so one stuck claim no longer blocks every other PR (PR 1017 waited on 1014 and 1015)", async () => {
    const root = repository();
    const { api, requests } = await github(
      [run(11), run(12)],
      {},
      {
        pulls: {
          1015: [
            "fix: x\n\nIncident: none",
            "docs: claim\n\nIncident: I-01\nIncident-run: 11 12 I-01",
          ],
          1020: ["feat: other\n\nIncident: none"],
        },
      },
    );
    const result = await check(root, api);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("INCIDENT_RUNS_CLAIMED_IN_OPEN_PR run=11");
    expect(result.stdout).toContain("pr=1015 I-01");
    expect(requests.some((url) => url.startsWith("/repos/owner/name/pulls/1015/commits"))).toBe(
      true,
    );
  });

  it("[I-261223-zero] 开着几十个 PR 时从本地 git 读它们的提交说明，不一个一个问 GitHub", async () => {
    const root = repository();
    const main = head(root);
    execFileSync("git", ["update-ref", "refs/remotes/origin/main", main], { cwd: root });
    commit(root, "docs: claim\n\nIncident: I-01\nIncident-run: 11 12 I-01");
    const claiming = head(root);
    execFileSync("git", ["reset", "--hard", "--quiet", main], { cwd: root });
    const base = { ref: "main" };
    const others = Object.fromEntries(
      Array.from({ length: 40 }, (_, index) => [index + 1, { head: { sha: main }, base }]),
    );
    const { api, requests } = await github(
      [run(11), run(12)],
      {},
      { pulls: { ...others, 1015: { head: { sha: claiming }, base } } },
    );
    const result = await check(root, api);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("pr=1015 I-01");
    expect(requests.filter((url) => url.includes("/commits"))).toEqual([]);
    expect(requests.length).toBeLessThan(10);
  });

  it("本地没有的 PR 提交仍去问 GitHub，不当成没人认领", async () => {
    const root = repository();
    execFileSync("git", ["update-ref", "refs/remotes/origin/main", head(root)], { cwd: root });
    const { api, requests } = await github(
      [run(11), run(12)],
      {},
      {
        pulls: {
          1015: {
            head: { sha: "d".repeat(40) },
            base: { ref: "main" },
            messages: ["docs: claim\n\nIncident: I-01\nIncident-run: 11 12 I-01"],
          },
        },
      },
    );
    const result = await check(root, api);
    expect(result.status, result.stderr).toBe(0);
    expect(requests.some((url) => url.startsWith("/repos/owner/name/pulls/1015/commits"))).toBe(
      true,
    );
  });

  it("still blocks when open pull requests claim only part of the failures", async () => {
    const root = repository();
    const { api } = await github(
      [run(11), run(12), run(13)],
      {},
      {
        pulls: { 1015: ["docs: claim\n\nIncident: I-01\nIncident-run: 11 I-01"] },
      },
    );
    const result = await check(root, api);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      'INCIDENT_RUNS_UNCLAIMED workflow="Deploy production" failures=2 runs=12,13',
    );
  });

  it("asks GitHub about open pull requests only when something would block", async () => {
    const root = repository();
    const { api, requests } = await github([run(11)]);
    const result = await check(root, api);
    expect(result.status).toBe(0);
    expect(requests.some((url) => url.startsWith("/repos/owner/name/pulls"))).toBe(false);
  });

  it("fails closed when the open pull requests cannot be read", async () => {
    const root = repository();
    const { api } = await github(
      [run(11), run(12)],
      {},
      {
        failures: (pathname) => (pathname === "/repos/owner/name/pulls" ? 99 : 0),
      },
    );
    const result = await check(root, api);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("INCIDENT_RUNS_UNAVAILABLE /repos/owner/name/pulls");
  });

  it("fails closed when GitHub cannot be read", async () => {
    const root = repository();
    const result = await check(root, "http://127.0.0.1:9");
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("INCIDENT_RUNS failed");
  });

  it("reads claim lines strictly", () => {
    expect(readRunClaims("Incident-run: 11 12 I-01\n")).toEqual({
      claims: [
        { run: "11", incident: "I-01" },
        { run: "12", incident: "I-01" },
      ],
      invalid: [],
    });
    expect(readRunClaims("Incident-run: I-01\nIncident-run: 1x I-01\n").invalid).toEqual([
      "I-01",
      "1x I-01",
    ]);
  });

  it("CI runs this check in ci/required on pull requests with read access to Actions and pull requests", () => {
    const workflow = readFileSync(".github/workflows/ci.yml", "utf8");
    expect(workflow).toContain(
      'run: if [ "$GITHUB_EVENT_NAME" = pull_request ]; then node scripts/check-incident-runs.mjs; fi',
    );
    expect(workflow).toMatch(/name: ci\/required\n[\s\S]*?permissions:[\s\S]*?actions: read/);
    expect(workflow).toMatch(/name: ci\/required\n[\s\S]*?permissions:[\s\S]*?pull-requests: read/);
    const report = readFileSync(".github/workflows/incident-runs-report.yml", "utf8");
    expect(report).toMatch(/schedule:\n\s+- cron:/);
    expect(report).toContain("run: node scripts/check-incident-runs.mjs --report");
    expect(report).toMatch(/permissions:[\s\S]*?actions: read/);
    expect(report).toMatch(/permissions:[\s\S]*?pull-requests: read/);
    const paperwork = readFileSync(".github/workflows/pr-paperwork.yml", "utf8");
    expect(paperwork).toMatch(/permissions:[\s\S]*?pull-requests: read/);
  });
});

describe("事故清单：main 上一事故一文件的事故也计入次数", () => {
  it("把 origin/main 上文件里的事故和更大的次数并进分支自己读到的清单", () => {
    const root = repository("1");
    mkdirSync(join(root, INCIDENT_DIRECTORY), { recursive: true });
    writeFileSync(
      join(root, INCIDENT_DIRECTORY, "I-261207-abcd.md"),
      `${header}\n| I-261207-abcd | 2026-12-07 | 现象 | 根因 | 3 | 无 | 等 Andy |\n`,
    );
    commit(root, "main gets a file incident\n\nIncident: none");
    execFileSync("git", ["update-ref", "refs/remotes/origin/main", "HEAD"], { cwd: root });
    const own = [{ id: "I-01", count: "1" }];
    const merged = withMainCounts(root, own);
    expect(merged.map(({ id, count }) => [id, count])).toEqual([
      ["I-01", "1"],
      ["I-261207-abcd", "3"],
    ]);
  });
});
