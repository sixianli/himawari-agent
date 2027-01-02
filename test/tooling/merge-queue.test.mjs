import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { REQUIRED_NAME } from "../../scripts/ci/check-policy.mjs";
import { repositoryRoot } from "../../scripts/ci/contracts.mjs";
import { generatedFilesMarker } from "../../scripts/ci/generated-files.mjs";
import { isRetriedCheckout } from "../../scripts/ci/job-budgets.mjs";
import {
  blockedMarker,
  candidateTimeoutMs,
  createGithub,
  createRepo,
  describeRefusal,
  emptyState,
  failedLabel,
  holdLabel,
  neverRanMarker,
  nudgeMarker,
  processQueue,
  queueLabel,
  regenerationLimit,
  requiredContexts,
  runGraceMs,
  splitGroups,
  touchesGateFiles,
  validateState,
} from "../../scripts/ci/merge-queue.mjs";

const repository = "sixianli/himawari-agent";
const expression = (body) => ["$", "{{ ", body, " }}"].join("");
const identity = {
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@example.com",
};
const temporaries = [];
afterEach(() => {
  for (const dir of temporaries.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const git = (cwd, args, env = {}) =>
  execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, ...identity, ...env },
  }).trim();

function write(dir, files) {
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), text);
  }
}

function setup({ mode = "fast" } = {}) {
  const root = mkdtempSync(path.join(tmpdir(), "mq-test-"));
  temporaries.push(root);
  const origin = path.join(root, "origin.git");
  git(root, ["init", "--quiet", "--bare", "-b", "main", origin]);
  const scratch = path.join(root, "scratch");
  git(root, ["clone", "--quiet", origin, scratch]);
  git(scratch, ["config", "diff.renames", "true"]);
  git(scratch, ["checkout", "--quiet", "-B", "main"]);
  write(scratch, {
    DELIVERY_MODE: `${mode}\n`,
    "a.txt": "a\n",
    "b.txt": "b\n",
    "ci/policy.json": "{}\n",
    "ci/deploy-rehearsal-paths.json": JSON.stringify({
      rehearse: ["scripts/delivery-mode/**"],
      replay: ["ci/deploy-rehearsal-paths.json"],
      erase: ["scripts/operations/account/**"],
    }),
  });
  git(scratch, ["add", "-A"]);
  git(scratch, ["commit", "--quiet", "-m", "seed"]);
  git(scratch, ["push", "--quiet", "origin", "main"]);
  const runner = path.join(root, "runner");
  git(root, ["clone", "--quiet", origin, runner]);
  const fake = new FakeGithub({ origin, scratch });
  return { root, origin, scratch, runner, fake, repo: createRepo({ cwd: runner }) };
}

function mainSha(origin) {
  return git(origin, ["rev-parse", "refs/heads/main"]);
}

class FakeGithub {
  constructor({ origin, scratch }) {
    this.repository = repository;
    this.origin = origin;
    this.scratch = scratch;
    this.prs = new Map();
    this.checks = new Map();
    this.others = new Map();
    this.runs = [];
    this.calls = [];
    this.nextRun = 1000;
    this.clock = 0;
    this.mergeTamper = null;
  }
  addPr(
    number,
    files,
    {
      check = "success",
      apple = "success",
      evaluation = "success",
      label = true,
      from = "main",
      moves = [],
    } = {},
  ) {
    git(this.scratch, ["fetch", "--quiet", "origin", "main"]);
    git(this.scratch, [
      "checkout",
      "--quiet",
      "-B",
      `pr-${number}`,
      from === "main" ? "origin/main" : from,
    ]);
    write(this.scratch, files);
    for (const [from, to] of moves) {
      mkdirSync(path.dirname(path.join(this.scratch, to)), { recursive: true });
      git(this.scratch, ["mv", from, to]);
    }
    git(this.scratch, ["add", "-A"]);
    git(this.scratch, ["commit", "--quiet", "-m", `pr ${number}`]);
    const head = git(this.scratch, ["rev-parse", "HEAD"]);
    git(this.scratch, ["push", "--quiet", "--force", "origin", `${head}:refs/pull/${number}/head`]);
    this.clock += 1;
    this.prs.set(number, {
      number,
      state: "open",
      draft: false,
      base: { ref: "main", repo: { full_name: repository } },
      head: { sha: head, ref: `pr-${number}`, repo: { full_name: repository } },
      labels: label ? [{ name: queueLabel }] : [],
      labeledAt: `2026-11-14T00:00:${String(this.clock).padStart(2, "0")}Z`,
    });
    this.checks.set(head, check);
    this.others.set(head, { apple, evaluation });
    return head;
  }
  async listQueued() {
    this.calls.push(["listQueued"]);
    return [...this.prs.values()]
      .filter((pr) => pr.state === "open" && pr.labels.some((l) => l.name === queueLabel))
      .map((pr) => pr.number);
  }
  async pull(number) {
    return structuredClone(this.prs.get(number));
  }
  async labeledAt(number) {
    return this.prs.get(number).labeledAt;
  }
  async requiredStates(sha) {
    const others = this.others.get(sha) ?? { apple: "missing", evaluation: "missing" };
    const states = [
      this.checks.get(sha) ?? "missing",
      others.apple,
      others.evaluation,
      others.rehearsal ?? "success",
      others.words ?? "success",
      others.realPhone ?? "success",
      others.phoneHand ?? "success",
    ];
    return requiredContexts.map((entry, index) => ({
      name: entry.name,
      state: states[index],
      url: `check-${sha.slice(0, 7)}`,
    }));
  }
  async listOpenPulls() {
    return [...this.prs.values()]
      .filter((pr) => pr.state === "open")
      .map((pr) => structuredClone(pr));
  }
  async hasComment(number, marker) {
    return this.calls.some((c) => c[0] === "comment" && c[1] === number && c[2].includes(marker));
  }
  async dispatch(branch, workflow, inputs) {
    this.calls.push(["dispatch", branch, workflow, inputs]);
    const sha = git(this.origin, ["rev-parse", `refs/heads/${branch}`]);
    this.nextRun += 1;
    const madeAlready = workflow === "release-package.yml";
    this.runs.push({
      id: this.nextRun,
      attempt: 1,
      branch,
      workflow,
      sha,
      status: madeAlready ? "completed" : "queued",
      conclusion: madeAlready ? "success" : null,
      required: madeAlready ? "success" : null,
      url: `run-${this.nextRun}`,
    });
  }
  async findRun(branch, sha, workflow) {
    const run = this.runs
      .filter((r) => r.branch === branch && r.sha === sha && r.workflow === workflow)
      .at(-1);
    return run ? { ...run } : null;
  }
  async jobConclusion(run, name) {
    const { workflow, required } = this.runs.find((r) => r.id === run.id);
    const judges = {
      "ci.yml": "ci/required",
      "deploy-rehearsal.yml": "deploy-rehearsal/old-to-new",
      "release-package.yml": "release-package",
    };
    expect(name).toBe(judges[workflow]);
    return required;
  }
  async failedJobs(run) {
    return this.runs.find((r) => r.id === run.id).failedJobs ?? [];
  }
  async failedLogs(run) {
    return this.runs.find((r) => r.id === run.id).failedLogs ?? [];
  }
  async cancel(runId) {
    this.calls.push(["cancel", runId]);
    const run = this.runs.find((r) => r.id === runId);
    run.status = "completed";
    run.conclusion = "cancelled";
  }
  async merge(number, sha) {
    this.calls.push(["merge", number, sha]);
    const pr = this.prs.get(number);
    if (pr.head.sha !== sha)
      return { merged: false, status: 409, message: "Head branch was modified." };
    const refused = this.refusals?.get(number);
    if (refused) return { merged: false, ...refused };
    git(this.scratch, ["fetch", "--quiet", "origin", "main", `refs/pull/${number}/head`]);
    const main = git(this.scratch, ["rev-parse", "origin/main"]);
    const base = git(this.scratch, ["merge-base", main, sha]);
    const merged = spawnSync(
      "git",
      ["merge-tree", "--write-tree", "--name-only", `--merge-base=${base}`, main, sha],
      { cwd: this.scratch, encoding: "utf8" },
    );
    if (merged.status !== 0)
      return { merged: false, status: 405, message: "Pull Request has merge conflicts" };
    const commit = git(this.scratch, [
      "commit-tree",
      merged.stdout.split("\n")[0],
      "-p",
      main,
      "-p",
      sha,
      "-m",
      `Merge pull request #${number}`,
    ]);
    git(this.scratch, ["checkout", "--quiet", "-B", "merge-work", commit]);
    if (this.mergeTamper === number) {
      write(this.scratch, { "tamper.txt": "x\n" });
      git(this.scratch, ["add", "-A"]);
      git(this.scratch, ["commit", "--quiet", "--amend", "--no-edit"]);
    }
    git(this.scratch, ["push", "--quiet", "origin", "HEAD:main"]);
    pr.state = "closed";
    return { merged: true };
  }
  async updateBranch(number, head) {
    this.calls.push(["updateBranch", number, head]);
    if (this.updateRefused) return { updated: false, message: this.updateRefused };
    git(this.scratch, ["fetch", "--quiet", "origin", "main"]);
    git(this.scratch, ["checkout", "--quiet", "-B", "update-work", head]);
    git(this.scratch, ["merge", "--quiet", "--no-ff", "-m", "update", "origin/main"]);
    const sha = git(this.scratch, ["rev-parse", "HEAD"]);
    git(this.scratch, ["push", "--quiet", "origin", `${sha}:refs/pull/${number}/head`]);
    this.prs.get(number).head.sha = sha;
    return { updated: true, message: "" };
  }
  async refusalEvidence(number, head) {
    this.calls.push(["refusalEvidence", number, head]);
    return {
      mergeableState: "blocked",
      mergeable: true,
      runs: [
        { name: "ci/required", id: 20, status: "completed", conclusion: "success", suite: 2 },
        { name: "ci/required", id: 10, status: "completed", conclusion: "failure", suite: 1 },
      ],
      statuses: [{ context: "eval-integrity", state: "success" }],
    };
  }
  async removeLabel(number, label) {
    this.calls.push(["removeLabel", number, label]);
    const pr = this.prs.get(number);
    pr.labels = pr.labels.filter((l) => l.name !== label);
  }
  async addLabel(number, label) {
    this.calls.push(["addLabel", number, label]);
    this.prs.get(number).labels.push({ name: label });
  }
  async comment(number, body) {
    this.calls.push(["comment", number, body]);
  }
  lastRun(workflow = "ci.yml") {
    return this.runs.filter((r) => r.workflow === workflow).at(-1);
  }
  finish(conclusion, required = conclusion, workflow = "ci.yml") {
    const run = this.lastRun(workflow);
    run.status = "completed";
    run.conclusion = conclusion;
    run.required = required;
  }
}

let tag = 0;
const nextTag = () => {
  tag += 1;
  return `run-${tag}`;
};
const step = (env, overrides = {}) =>
  processQueue({
    github: env.fake,
    repo: env.repo,
    runTag: nextTag(),
    now: () => Date.parse("2026-11-14T01:00:00Z"),
    ...overrides,
  });
const remoteBranches = (origin) =>
  git(origin, ["for-each-ref", "--format=%(refname)", "refs/heads/"]).split("\n");
const remoteState = (origin) =>
  JSON.parse(git(origin, ["show", "refs/heads/merge-queue-state:state.json"]));
const commentsFor = (fake, number) =>
  fake.calls.filter((c) => c[0] === "comment" && c[1] === number).map((c) => c[2]);

describe("合并队列 [ADR-0268]", () => {
  it("把就绪的 PR 按加标签顺序合成候选，推到唯一的 mq 分支并以当前 main 为基线触发 CI", async () => {
    const env = setup();
    const head2 = env.fake.addPr(2, { "c.txt": "c\n" });
    const head1 = env.fake.addPr(1, { "d.txt": "d\n" });
    const main = mainSha(env.origin);
    const state = await step(env);
    expect(state.candidate.prs.map((pr) => pr.number)).toEqual([2, 1]);
    expect(state.candidate.prs.map((pr) => pr.head)).toEqual([head2, head1]);
    expect(state.candidate.base).toBe(main);
    const dispatch = env.fake.calls.find((c) => c[0] === "dispatch");
    expect(dispatch[1]).toMatch(/^mq\/run-\d+$/);
    expect(dispatch.slice(2)).toEqual(["ci.yml", { base_sha: main }]);
    expect(remoteBranches(env.origin)).toContain(`refs/heads/${state.candidate.branch}`);
    expect(remoteState(env.origin)).toEqual(state);
    expect(git(env.origin, ["show", `${state.candidate.sha}:c.txt`])).toBe("c");
  });

  it("候选的 CI 通过后逐个合并，每次合并后核对 main 的树和候选一致，去掉标签并删掉候选分支", async () => {
    const env = setup();
    env.fake.addPr(1, { "c.txt": "c\n" });
    env.fake.addPr(2, { "d.txt": "d\n" });
    const first = await step(env);
    env.fake.finish("success");
    const state = await step(env);
    expect(state.candidate).toBeNull();
    expect(state.stopped).toBeNull();
    expect(env.fake.calls.filter((c) => c[0] === "merge").map((c) => c[1])).toEqual([1, 2]);
    expect(git(env.origin, ["rev-parse", "main^{tree}"])).toBe(
      git(env.origin, ["rev-parse", `${first.candidate.sha}^{tree}`]),
    );
    expect(remoteBranches(env.origin)).not.toContain(`refs/heads/${first.candidate.branch}`);
    expect(env.fake.prs.get(1).labels).toEqual([]);
    expect(commentsFor(env.fake, 2)[0]).toContain("合并队列已合入 main");
  });

  it("多个 PR 的候选失败后拆成两半分别测；单个 PR 的候选失败才移出队列", async () => {
    const env = setup();
    env.fake.addPr(1, { "c.txt": "c\n" });
    env.fake.addPr(2, { "d.txt": "d\n" });
    env.fake.addPr(3, { "e.txt": "e\n" });
    await step(env);
    env.fake.finish("failure");
    let state = await step(env);
    expect(state.groups).toEqual([[1, 2], [3]]);
    expect(state.candidate.prs.map((pr) => pr.number)).toEqual([1, 2]);
    expect(state.candidate.fromGroup).toBe(true);
    expect(env.fake.calls.some((c) => c[0] === "addLabel")).toBe(false);

    env.fake.finish("failure");
    state = await step(env);
    expect(state.groups).toEqual([[1], [2], [3]]);
    expect(state.candidate.prs.map((pr) => pr.number)).toEqual([1]);

    env.fake.finish("failure");
    state = await step(env);
    expect(env.fake.prs.get(1).labels.map((l) => l.name)).toEqual([failedLabel]);
    expect(commentsFor(env.fake, 1)[0]).toContain("CI 没过");
    expect(state.groups).toEqual([[2], [3]]);
    expect(state.candidate.prs.map((pr) => pr.number)).toEqual([2]);

    env.fake.finish("success");
    state = await step(env);
    expect(state.groups).toEqual([[3]]);
    expect(state.candidate.prs.map((pr) => pr.number)).toEqual([3]);
    env.fake.finish("success");
    state = await step(env);
    expect(state).toMatchObject({ candidate: null, groups: [] });
    expect(env.fake.calls.filter((c) => c[0] === "merge").map((c) => c[1])).toEqual([2, 3]);
  });

  describe("[ADR-0373] 几个 PR 的候选有一个作业没过就马上拆开，不等其余作业跑完", () => {
    const failedShard = [
      { name: "tests / integration-2", url: "https://github.com/x/actions/runs/9/job/2" },
    ];

    it("真实那次（候选 51184045316，12-23 07:38 JST integration-2 没过，08:08 才拆）：运行还没结束就停掉它自己的这一轮，拆成两半，当场测前一半", async () => {
      const env = setup();
      for (const [number, file] of [
        [1, "c.txt"],
        [2, "d.txt"],
        [3, "e.txt"],
        [4, "f.txt"],
      ])
        env.fake.addPr(number, { [file]: `${number}\n` });
      const first = (await step(env)).candidate;
      const run = env.fake.lastRun();
      run.status = "in_progress";
      run.failedJobs = failedShard;
      const state = await step(env);
      expect(env.fake.calls.filter(([name]) => name === "cancel")).toEqual([["cancel", run.id]]);
      expect(remoteBranches(env.origin)).not.toContain(`refs/heads/${first.branch}`);
      expect(state.groups).toEqual([
        [1, 2],
        [3, 4],
      ]);
      expect(state.candidate.prs.map((pr) => pr.number)).toEqual([1, 2]);
      expect(state.undecided).toBe(0);
      expect(env.fake.calls.some(([name]) => name === "addLabel")).toBe(false);
      expect(mainSha(env.origin)).toBe(first.base);
    });

    it("反向：还没有作业没过时照常等，不停、不拆", async () => {
      const env = setup();
      env.fake.addPr(1, { "c.txt": "c\n" });
      env.fake.addPr(2, { "d.txt": "d\n" });
      const first = (await step(env)).candidate;
      env.fake.lastRun().status = "in_progress";
      const state = await step(env);
      expect(state.candidate.branch).toBe(first.branch);
      expect(state.groups).toEqual([]);
      expect(env.fake.calls.some(([name]) => name === "cancel")).toBe(false);
    });

    it("反向：候选里只有一个 PR 时等全部作业跑完，留言一次把没过的作业说全", async () => {
      const env = setup();
      env.fake.addPr(1, { "c.txt": "c\n" });
      const first = (await step(env)).candidate;
      const run = env.fake.lastRun();
      run.status = "in_progress";
      run.failedJobs = failedShard;
      expect((await step(env)).candidate.branch).toBe(first.branch);
      expect(env.fake.calls.some(([name]) => name === "cancel" || name === "addLabel")).toBe(false);
      env.fake.finish("failure");
      run.failedJobs = [
        ...failedShard,
        { name: "static", url: "https://github.com/x/actions/runs/9/job/3" },
      ];
      await step(env);
      const [comment] = commentsFor(env.fake, 1);
      expect(comment).toContain("tests / integration-2");
      expect(comment).toContain("static");
    });
  });

  it("[ADR-0353] 单个 PR 因集成测试没过被移出队列时，留言点名没过的作业和日志，并说明集成测试只在候选上跑", async () => {
    const env = setup();
    env.fake.addPr(1, { "c.txt": "c\n" });
    await step(env);
    env.fake.finish("failure");
    env.fake.lastRun().failedJobs = [
      { name: "tests / integration-2", url: "https://github.com/x/actions/runs/9/job/2" },
    ];
    await step(env);
    const [comment] = commentsFor(env.fake, 1);
    expect(comment).toContain("CI 没过");
    expect(comment).toContain(
      "没过的作业：`tests / integration-2`（https://github.com/x/actions/runs/9/job/2）",
    );
    expect(comment).toContain("集成测试只在合并队列候选上跑、PR 推送不跑（ADR 0353）");
    expect(comment).toContain("按需跑集成测试");
  });

  it("[ADR-0353] 反向：没过的不是集成测试时，留言只点名作业，不提集成测试", async () => {
    const env = setup();
    env.fake.addPr(1, { "c.txt": "c\n" });
    await step(env);
    env.fake.finish("failure");
    env.fake.lastRun().failedJobs = [{ name: "static", url: "https://github.com/x/job/1" }];
    await step(env);
    const [comment] = commentsFor(env.fake, 1);
    expect(comment).toContain("没过的作业：`static`（https://github.com/x/job/1）");
    expect(comment).not.toContain("ADR 0353");
  });

  it("[ADR-0353] 取没过的作业只要结论是失败的、不含 ci/required", async () => {
    const request = async () => ({
      ok: true,
      status: 200,
      text: async () =>
        JSON.stringify({
          jobs: [
            { name: "ci/required", conclusion: "failure", html_url: "r" },
            { name: "tests / integration-1", conclusion: "failure", html_url: "u1" },
            { name: "tests / others", conclusion: "success", html_url: "u2" },
            { name: "static", conclusion: "cancelled", html_url: "u3" },
          ],
        }),
    });
    const github = createGithub({ token: "t", repository, request, sleep: async () => {} });
    expect(await github.failedJobs({ id: 9, attempt: 1 })).toEqual([
      { name: "tests / integration-1", url: "u1" },
    ]);
  });

  it("两半各自都过、合在一起才失败时，先合入的一半成为新 main，后一半在它上面重测并继续拆，直到找出单个 PR", async () => {
    const env = setup();
    env.fake.addPr(1, { "c.txt": "c\n" });
    env.fake.addPr(2, { "d.txt": "d\n" });
    await step(env);
    env.fake.finish("failure");
    let state = await step(env);
    expect(state.candidate.prs.map((pr) => pr.number)).toEqual([1]);
    env.fake.finish("success");
    state = await step(env);
    expect(state.candidate.prs.map((pr) => pr.number)).toEqual([2]);
    expect(state.candidate.base).toBe(mainSha(env.origin));
    env.fake.finish("failure");
    state = await step(env);
    expect(state.candidate).toBeNull();
    expect(state.groups).toEqual([]);
    expect(env.fake.prs.get(2).labels.map((l) => l.name)).toEqual([failedLabel]);
  });

  it("改了合并队列脚本、策略和必需检查的定义的 PR 照常排队，但单独成一个候选：排在它前面的先成批，它自己一个候选，后面的再成批；改交付模式的 PR 和普通 PR 一样可以成批", async () => {
    const env = setup();
    env.fake.addPr(1, { "c.txt": "c\n" });
    env.fake.addPr(2, { "ci/policy.json": '{"x":1}\n' });
    env.fake.addPr(3, { DELIVERY_MODE: "full\n" });
    env.fake.addPr(4, { "d.txt": "d\n" });
    env.fake.addPr(5, { "scripts/ci/required.mjs": "x\n" });
    let state = await step(env);
    expect(state.candidate.prs.map((pr) => pr.number)).toEqual([1]);
    env.fake.finish("success");
    state = await step(env);
    expect(state.candidate.prs.map((pr) => pr.number)).toEqual([2]);
    env.fake.finish("success");
    state = await step(env);
    expect(state.candidate.prs.map((pr) => pr.number)).toEqual([3, 4]);
    env.fake.finish("success");
    state = await step(env);
    expect(state.candidate.prs.map((pr) => pr.number)).toEqual([5]);
    for (const number of [1, 2, 3, 4]) expect(env.fake.prs.get(number).state).toBe("closed");
    expect(commentsFor(env.fake, 5)).toEqual([]);
    expect(env.fake.prs.get(5).labels.map((l) => l.name)).toEqual([queueLabel]);
  });

  it("GitHub 拒绝推带工作流改动的候选分支（App 没有 workflows 权限）时，只踢出改了工作流的那个 PR 并留评论，队列运行不退出，别的 PR 下一轮照常进候选", async () => {
    const env = setup();
    const hook = path.join(env.origin, "hooks", "pre-receive");
    mkdirSync(path.dirname(hook), { recursive: true });
    writeFileSync(
      hook,
      '#!/bin/sh\nwhile read old new ref; do\n  case "$ref" in refs/heads/mq/*)\n    if git ls-tree -r --name-only "$new" | grep -q "^.github/workflows/"; then\n      echo "refusing to allow a GitHub App to create or update workflow \\`.github/workflows/apple.yml\\` without \\`workflows\\` permission" >&2\n      exit 1\n    fi;;\n  esac\ndone\n',
    );
    chmodSync(hook, 0o755);
    env.fake.addPr(1, { ".github/workflows/apple.yml": "x\n" });
    env.fake.addPr(2, { "c.txt": "c\n" });
    let state = await step(env);
    expect(state.candidate).toBeNull();
    expect(commentsFor(env.fake, 1)[0]).toContain(".github/workflows/apple.yml");
    expect(commentsFor(env.fake, 1)[0]).toContain("workflows");
    expect(env.fake.prs.get(1).labels.map((l) => l.name)).toEqual([failedLabel]);
    expect(env.fake.prs.get(2).labels.map((l) => l.name)).toEqual([queueLabel]);
    state = await step(env);
    expect(state.candidate.prs.map((pr) => pr.number)).toEqual([2]);
  });

  it("推候选分支被拒绝但不是工作流权限的原因，或者候选里没有改工作流的 PR 时，照旧让运行失败", async () => {
    const env = setup();
    const hook = path.join(env.origin, "hooks", "pre-receive");
    mkdirSync(path.dirname(hook), { recursive: true });
    writeFileSync(
      hook,
      '#!/bin/sh\nwhile read old new ref; do\n  case "$ref" in refs/heads/mq/*)\n    echo "refusing to allow a GitHub App to create or update workflow x" >&2\n    exit 1;;\n  esac\ndone\n',
    );
    chmodSync(hook, 0o755);
    env.fake.addPr(1, { "c.txt": "c\n" });
    await expect(step(env)).rejects.toThrow("MQ_GIT_FAILED");
  });

  it("改了工作流文件的 PR 和普通 PR 一样排队成批；改了合并队列自己的工作流文件的 PR 单独成候选", async () => {
    const env = setup();
    env.fake.addPr(1, { ".github/workflows/apple.yml": "x\n" });
    env.fake.addPr(2, { "c.txt": "c\n", ".github/workflows/new.yml": "y\n" });
    env.fake.addPr(3, { ".github/workflows/merge-queue.yml": "x\n" });
    env.fake.addPr(4, { "d.txt": "d\n" });
    let state = await step(env);
    expect(state.candidate.prs.map((pr) => pr.number)).toEqual([1, 2]);
    env.fake.finish("success");
    state = await step(env);
    expect(state.candidate.prs.map((pr) => pr.number)).toEqual([3]);
    env.fake.finish("success");
    state = await step(env);
    expect(state.candidate.prs.map((pr) => pr.number)).toEqual([4]);
    for (const number of [1, 2, 3]) {
      expect(env.fake.prs.get(number).state).toBe("closed");
      expect(commentsFor(env.fake, number).some((c) => c.includes("工作流"))).toBe(false);
    }
  });

  describe("[ADR-0373] 自动生成的文件由队列重新生成", () => {
    const generators = [{ paths: ["docs/prompts/"] }];
    const logOf = (files) =>
      `2026-12-22T00:00:00Z ${generatedFilesMarker}${gzipSync(JSON.stringify(files)).toString("base64")}\n`;
    const failed = (env, ...logs) => {
      env.fake.finish("failure");
      env.fake.lastRun().failedLogs = logs;
    };
    const onePullRequest = () => {
      const env = setup();
      const head = env.fake.addPr(1, {
        "docs/prompts/a.txt": "PR 里的旧内容\n",
        "docs/prompts/gone.txt": "多\n",
      });
      git(env.scratch, ["push", "--quiet", "origin", `${head}:refs/heads/pr-1`]);
      return { env, head };
    };
    const adoptPush = (env, number, ref) => {
      const sha = git(env.origin, ["rev-parse", `refs/heads/${ref}`]);
      git(env.origin, ["update-ref", `refs/pull/${number}/head`, sha]);
      env.fake.prs.get(number).head.sha = sha;
      return sha;
    };
    const greenAgain = (env, sha) => {
      env.fake.checks.set(sha, "success");
      env.fake.others.set(sha, { apple: "success", evaluation: "success" });
    };
    const fresh = [
      logOf([{ file: "docs/prompts/a.txt", content: "合在一起后的内容\n" }]),
      logOf([{ file: "docs/prompts/gone.txt", content: null }]),
    ];

    it("文件过期的 PR 不踢：把最新 main 和重新生成的内容推回它的分支，检查过了自动再排，合入后 main 上就是新内容", async () => {
      const { env, head } = onePullRequest();
      const first = (await step(env, { generators })).candidate;
      failed(env, ...fresh);
      const waiting = await step(env, { generators });
      expect(waiting.candidate).toBeNull();
      expect(remoteBranches(env.origin)).not.toContain(`refs/heads/${first.branch}`);
      expect(mainSha(env.origin)).toBe(first.base);
      const pushed = adoptPush(env, 1, "pr-1");
      expect(git(env.origin, ["show", "-s", "--format=%P", pushed])).toBe(`${head} ${first.base}`);
      expect(git(env.origin, ["diff", "--name-status", first.sha, pushed])).toBe(
        "M\tdocs/prompts/a.txt\nD\tdocs/prompts/gone.txt",
      );
      expect(env.fake.calls.filter(([name]) => name === "removeLabel")).toEqual([]);
      expect(env.fake.calls.find(([name]) => name === "comment")[2]).toContain(
        "docs/prompts/gone.txt",
      );

      expect((await step(env, { generators })).candidate).toBeNull();
      greenAgain(env, pushed);
      expect((await step(env, { generators })).candidate.prs.map((pr) => pr.head)).toEqual([
        pushed,
      ]);
      env.fake.finish("success");
      await step(env, { generators });
      expect(env.fake.prs.get(1).state).toBe("closed");
      expect(git(env.origin, ["show", "main:docs/prompts/a.txt"])).toBe("合在一起后的内容");
      expect(git(env.origin, ["log", "--first-parent", "--format=%s", "-1", "main"])).toBe(
        "Merge pull request #1",
      );
    });

    it("几个 PR 一起时先照旧拆开，单独那个还过期才换它的文件", async () => {
      const { env } = onePullRequest();
      env.fake.addPr(2, { "b.txt": "2\n" });
      await step(env, { generators });
      failed(env, ...fresh);
      const state = await step(env, { generators });
      expect(state.groups).toEqual([[1], [2]]);
      expect(state.candidate.prs.map((pr) => pr.number)).toEqual([1]);
      failed(env, ...fresh);
      expect((await step(env, { generators })).candidate.prs.map((pr) => pr.number)).toEqual([2]);
      expect(env.fake.calls.filter(([name]) => name === "addLabel")).toEqual([]);
    });

    it(`同一个 PR 换过 ${regenerationLimit} 次还过期就照平常的失败处理，不会一直换`, async () => {
      const { env } = onePullRequest();
      for (let round = 1; round <= regenerationLimit; round += 1) {
        await step(env, { generators });
        failed(env, logOf([{ file: "docs/prompts/a.txt", content: `第 ${round} 次\n` }]));
        await step(env, { generators });
        greenAgain(env, adoptPush(env, 1, "pr-1"));
      }
      expect(env.fake.calls.filter(([name]) => name === "addLabel")).toEqual([]);
      await step(env, { generators });
      failed(env, logOf([{ file: "docs/prompts/a.txt", content: "又变\n" }]));
      await step(env, { generators });
      expect(env.fake.calls.filter(([name]) => name === "addLabel")).toEqual([
        ["addLabel", 1, failedLabel],
      ]);
    });

    it("反向：想改登记范围外的文件、内容读不出来、作者刚推了新提交，都不推，照平常的失败处理，队列不停", async () => {
      const marker = generatedFilesMarker;
      for (const log of [
        logOf([{ file: "scripts/ci/merge-queue.mjs", content: "坏\n" }]),
        logOf([{ file: "docs/prompts/../../a.txt", content: "坏\n" }]),
        `${marker}不是压缩过的内容\n`,
      ]) {
        const { env, head } = onePullRequest();
        await step(env, { generators });
        failed(env, log);
        await step(env, { generators });
        expect(git(env.origin, ["rev-parse", "refs/heads/pr-1"])).toBe(head);
        expect(env.fake.calls.filter(([name]) => name === "addLabel")).toEqual([
          ["addLabel", 1, failedLabel],
        ]);
      }
      const { env } = onePullRequest();
      await step(env, { generators });
      git(env.scratch, ["commit", "--quiet", "--allow-empty", "-m", "作者的新提交"]);
      git(env.scratch, ["push", "--quiet", "origin", "HEAD:refs/heads/pr-1"]);
      const newer = git(env.origin, ["rev-parse", "refs/heads/pr-1"]);
      failed(env, ...fresh);
      await step(env, { generators });
      expect(git(env.origin, ["rev-parse", "refs/heads/pr-1"])).toBe(newer);
    });

    it("反向：别的原因没过、日志里没有要补的内容，照旧移出队列", async () => {
      const { env, head } = onePullRequest();
      await step(env, { generators });
      failed(env, "只是测试没过\n");
      await step(env, { generators });
      expect(git(env.origin, ["rev-parse", "refs/heads/pr-1"])).toBe(head);
      expect(env.fake.calls.filter(([name]) => name === "addLabel")).toHaveLength(1);
    });

    it("GitHub 接口：只取没过的作业的日志，不取 ci/required 的", async () => {
      const asked = [];
      const github = createGithub({
        token: "t",
        repository,
        request: async (url) => {
          asked.push(url.split(repository)[1]);
          return url.includes("/logs")
            ? new Response("日志")
            : Response.json({
                jobs: [
                  { id: 1, name: "static", conclusion: "failure" },
                  { id: 2, name: "tooling", conclusion: "success" },
                  { id: 3, name: "ci/required", conclusion: "failure" },
                ],
              });
        },
      });
      expect(await github.failedLogs({ id: 9, attempt: 1 })).toEqual(["日志"]);
      expect(asked.slice(1)).toEqual(["/actions/jobs/1/logs"]);
    });
  });

  it("只改别的 CI 脚本和配置的 PR 照常进候选，由候选的 CI 在最新 main 上测", async () => {
    const env = setup();
    env.fake.addPr(1, { "scripts/ci/run.mjs": "x\n" });
    env.fake.addPr(2, { "ci/other.json": "{}\n", "scripts/ci/more.mjs": "y\n" });
    env.fake.addPr(3, { "c.txt": "c\n" });
    const state = await step(env);
    expect(state.candidate.prs.map((pr) => pr.number)).toEqual([1, 2, 3]);
    for (const number of [1, 2, 3]) expect(commentsFor(env.fake, number)).toEqual([]);
    expect(env.fake.prs.get(1).labels.map((l) => l.name)).toEqual([queueLabel]);
  });

  it("把策略文件改名移出 ci 目录的 PR 同样算改了策略：单独成候选，后面的 PR 下一轮再上", async () => {
    const env = setup();
    env.fake.addPr(1, {}, { moves: [["ci/policy.json", "docs/policy.json"]] });
    env.fake.addPr(2, { "c.txt": "c\n" });
    const state = await step(env);
    expect(state.candidate.prs.map((pr) => pr.number)).toEqual([1]);
    expect(commentsFor(env.fake, 1)).toEqual([]);
    expect(env.fake.prs.get(2).labels.map((l) => l.name)).toEqual([queueLabel]);
  });

  it("PR 上三项必需检查（ci/required、apple/iphone、eval-integrity）没全过时不进候选，也不摘标签，失败的也一样；之后过了才进候选", async () => {
    const env = setup();
    env.fake.addPr(1, { "c.txt": "c\n" }, { check: "pending" });
    env.fake.addPr(2, { "d.txt": "d\n" }, { check: "missing" });
    env.fake.addPr(3, { "e.txt": "e\n" }, { check: "failure" });
    env.fake.addPr(4, { "f.txt": "f\n" }, { apple: "pending" });
    env.fake.addPr(5, { "g.txt": "g\n" }, { apple: "missing" });
    env.fake.addPr(6, { "h.txt": "h\n" }, { apple: "failure" });
    env.fake.addPr(7, { "i.txt": "i\n" }, { evaluation: "pending" });
    env.fake.addPr(8, { "j.txt": "j\n" }, { evaluation: "failure" });
    const state = await step(env);
    expect(state.candidate).toBeNull();
    for (let number = 1; number <= 8; number += 1) {
      expect(env.fake.prs.get(number).labels.map((l) => l.name)).toEqual([queueLabel]);
      expect(commentsFor(env.fake, number)).toHaveLength([3, 6, 8].includes(number) ? 1 : 0);
    }
    expect(env.fake.calls.some((c) => c[0] === "dispatch")).toBe(false);
    const head = env.fake.prs.get(4).head.sha;
    env.fake.others.set(head, { apple: "success", evaluation: "success" });
    const next = await step(env);
    expect(next.candidate.prs.map((pr) => pr.number)).toEqual([4]);
  });

  it("早贴标签：apple/iphone 几小时后才变绿，期间队列不建候选、不跑 CI（2026-12-07 PR 1065 绿了 3 小时 51 分才有人贴标签）", async () => {
    const env = setup();
    const head = env.fake.addPr(1, { "c.txt": "c\n" }, { apple: "pending" });
    for (let round = 0; round < 3; round += 1) {
      const state = await step(env);
      expect(state.candidate).toBeNull();
    }
    expect(env.fake.calls.some((c) => c[0] === "dispatch")).toBe(false);
    env.fake.others.set(head, { apple: "success", evaluation: "success" });
    const state = await step(env);
    expect(state.candidate.prs.map((pr) => pr.number)).toEqual([1]);
  });

  it("候选建好后、合并前 apple/iphone 又变成没过：不合并，丢掉候选，标签保留", async () => {
    const env = setup();
    const head = env.fake.addPr(1, { "c.txt": "c\n" });
    await step(env);
    env.fake.finish("success");
    env.fake.others.set(head, { apple: "pending", evaluation: "success" });
    await step(env);
    expect(env.fake.calls.some((c) => c[0] === "merge")).toBe(false);
    expect(env.fake.prs.get(1).labels.map((l) => l.name)).toEqual([queueLabel]);
  });

  it("绿了却没声明进队列的 PR 只提醒一次；已声明、要等人看、没全绿、草稿的都不提醒；改队列/策略/必需检查/工作流/别的 CI 文件的照常提醒", async () => {
    const env = setup();
    env.fake.addPr(1, { "c.txt": "c\n" }, { label: false });
    env.fake.addPr(2, { "d.txt": "d\n" }, { label: false });
    env.fake.prs.get(2).labels.push({ name: holdLabel });
    env.fake.addPr(3, { "e.txt": "e\n" }, { label: false, apple: "pending" });
    env.fake.addPr(4, { "f.txt": "f\n" }, { label: false });
    env.fake.prs.get(4).draft = true;
    env.fake.addPr(5, { "scripts/ci/check-policy.mjs": "x\n" }, { label: false });
    env.fake.addPr(6, { "g.txt": "g\n" });
    env.fake.addPr(7, { "scripts/ci/other.mjs": "x\n" }, { label: false });
    env.fake.addPr(8, { ".github/workflows/x.yml": "x\n" }, { label: false });
    await step(env);
    expect(commentsFor(env.fake, 1)).toHaveLength(1);
    expect(commentsFor(env.fake, 1)[0]).toContain(nudgeMarker);
    expect(commentsFor(env.fake, 1)[0]).toContain(queueLabel);
    expect(commentsFor(env.fake, 1)[0]).toContain(holdLabel);
    for (const number of [2, 3, 4, 6]) expect(commentsFor(env.fake, number)).toEqual([]);
    for (const number of [5, 7, 8]) expect(commentsFor(env.fake, number)[0]).toContain(nudgeMarker);
    await step(env);
    expect(commentsFor(env.fake, 1)).toHaveLength(1);
  });

  it("已进队列的 PR 因为必需检查是失败而一直等：每个提交只在 PR 上说一次，等的是进行中的不说", async () => {
    const env = setup();
    const head = env.fake.addPr(1, { "c.txt": "c\n" }, { apple: "failure" });
    env.fake.addPr(2, { "d.txt": "d\n" }, { apple: "pending" });
    await step(env);
    expect(commentsFor(env.fake, 1)).toHaveLength(1);
    expect(commentsFor(env.fake, 1)[0]).toContain(blockedMarker(head));
    expect(commentsFor(env.fake, 1)[0]).toContain("apple/iphone");
    expect(commentsFor(env.fake, 1)[0]).toContain("自动重跑");
    expect(commentsFor(env.fake, 2)).toEqual([]);
    await step(env);
    expect(commentsFor(env.fake, 1)).toHaveLength(1);
  });

  describe("[I-261230-oetz] 必需检查在最新提交上从没跑过", () => {
    const real = JSON.parse(
      readFileSync(
        path.join(repositoryRoot, "test/tooling/fixtures/merge-queue-never-ran-1779.json"),
        "utf8",
      ),
    );
    const githubWith = (data) =>
      createGithub({
        token: "t",
        repository,
        sleep: async () => {},
        request: async (url) =>
          new Response(
            JSON.stringify(
              url.includes("/check-runs")
                ? { check_runs: data.check_runs }
                : url.includes("/actions/runs")
                  ? { workflow_runs: data.workflow_runs }
                  : { statuses: data.statuses },
            ),
          ),
      });
    const statesOf = (data) => githubWith(data).requiredStates(data.head);
    const waitingPr = async ({ data = real, minutes = 16, mainMoved = true } = {}) => {
      const env = setup();
      const head = env.fake.addPr(1779, { "c.txt": "c\n" });
      if (mainMoved) {
        git(env.scratch, ["checkout", "--quiet", "-B", "m", "origin/main"]);
        write(env.scratch, { "z.txt": "z\n" });
        git(env.scratch, ["add", "-A"]);
        git(env.scratch, ["commit", "--quiet", "-m", "main moves"]);
        git(env.scratch, ["push", "--quiet", "origin", "HEAD:main"]);
      }
      const now = Date.parse("2026-12-29T15:00:00Z");
      env.fake.prs.get(1779).updated_at = new Date(now - minutes * 60_000).toISOString();
      env.fake.requiredStates = () => statesOf(data);
      env.fake.neverRan = (_, waiting) => githubWith(data).neverRan(data.head, waiting);
      return { ...env, head, now: () => now };
    };
    const updates = (env) => env.fake.calls.filter(([name]) => name === "updateBranch");

    it("PR 1779 的真实记录：CI 整轮按草稿跳过，队列白等 6 小时；现在合进最新 main 换一个提交，并在 PR 上说清楚", async () => {
      const waiting = (await statesOf(real)).filter((entry) => entry.state !== "success");
      expect(waiting.map((entry) => entry.name)).toContain("ci/required");
      expect(await githubWith(real).neverRan(real.head, waiting)).toEqual(
        waiting.map((entry) => entry.name),
      );
      const env = await waitingPr();
      await step(env, { now: env.now });
      expect(updates(env)).toEqual([["updateBranch", 1779, env.head]]);
      const [said, ...more] = commentsFor(env.fake, 1779);
      expect(more).toEqual([]);
      expect(said).toContain(neverRanMarker(env.head));
      expect(said).toContain("ci/required");
      expect(said).toContain("不用做什么");
      expect(env.fake.prs.get(1779).labels.map((label) => label.name)).toEqual([queueLabel]);
    });

    it("换过一次提交还是没跑：不再一直换，只说一次要人处理", async () => {
      const env = await waitingPr();
      await step(env, { now: env.now });
      await step(env, { now: env.now });
      await step(env, { now: env.now });
      expect(updates(env)).toHaveLength(1);
      const said = commentsFor(env.fake, 1779);
      expect(said).toHaveLength(2);
      expect(said[1]).toContain("要有人处理");
    });

    it("GitHub 不肯更新分支时在 PR 上说清楚，每个提交只说一次", async () => {
      const env = await waitingPr();
      env.fake.updateRefused = "There are no new commits on the base branch.";
      await step(env, { now: env.now });
      await step(env, { now: env.now });
      const said = commentsFor(env.fake, 1779);
      expect(said).toHaveLength(1);
      expect(said[0]).toContain("There are no new commits on the base branch.");
      expect(said[0]).toContain("要有人处理");
    });

    it("反向：刚推送不久、真正的一轮正在跑或在排队，都不动分支也不留言", async () => {
      const fresh = await waitingPr({ minutes: 5 });
      await step(fresh, { now: fresh.now });
      const running = {
        ...real,
        workflow_runs: [
          ...real.workflow_runs,
          ...requiredContexts
            .filter(({ workflow }) => workflow)
            .map(({ workflow }, index) => ({
              id: 60_000_000_000 + index,
              path: `.github/workflows/${workflow}`,
              status: index === 0 ? "in_progress" : "queued",
              conclusion: null,
              head_sha: real.head,
            })),
        ],
      };
      const busy = await waitingPr({ data: running, minutes: 300 });
      await step(busy, { now: busy.now });
      for (const env of [fresh, busy]) {
        expect(updates(env)).toEqual([]);
        expect(commentsFor(env.fake, 1779)).toEqual([]);
      }
    });

    it("GitHub 接口：更新分支只认这个提交，被拒时带回原话", async () => {
      const asked = [];
      const github = (status, body) =>
        createGithub({
          token: "t",
          repository,
          sleep: async () => {},
          request: async (url, options) => {
            asked.push([options.method, url, JSON.parse(options.body)]);
            return new Response(JSON.stringify(body), { status });
          },
        });
      expect(await github(202, { message: "Updating" }).updateBranch(7, "a")).toMatchObject({
        updated: true,
      });
      expect(await github(422, { message: "no" }).updateBranch(7, "a")).toEqual({
        updated: false,
        message: "no",
      });
      expect(asked[0]).toEqual([
        "PUT",
        `https://api.github.com/repos/${repository}/pulls/7/update-branch`,
        { expected_head_sha: "a" },
      ]);
    });
  });

  it("[I-261222-yuqu] 提醒评论不含会触发评测保护的口令：12-21 队列一次发 12 条提醒，每条都多排了一个 eval-integrity 作业", async () => {
    const workflow = parse(
      readFileSync(path.join(repositoryRoot, ".github/workflows/eval-integrity.yml"), "utf8"),
    );
    const trigger = /contains\(github\.event\.comment\.body, '([^']+)'\)/u.exec(
      workflow.jobs.check.if,
    )[1];
    const env = setup();
    env.fake.addPr(1, { "c.txt": "c\n" }, { apple: "failure" });
    env.fake.addPr(2, { "test/a.txt": "a\n" }, { label: false });
    await step(env);
    const comments = [1, 2].flatMap((number) => commentsFor(env.fake, number));
    expect(comments.length).toBeGreaterThan(0);
    for (const comment of comments) expect(comment).not.toContain(trigger);
  });

  describe("[I-261205-2tn3] 草稿那一轮的结果不算数：同一提交上有更新的一轮还没跑完时，队列只等，不说失败，也不合并", () => {
    const [draftRound, readyRound] = [50911633054, 50911714627];
    const records = (sha, { ready, checks = [], apple = "completed" }) => ({
      runs: [
        { id: draftRound, path: ".github/workflows/ci.yml", status: "completed" },
        { id: readyRound, path: ".github/workflows/ci.yml", status: ready },
        { id: 50911633146, path: ".github/workflows/apple.yml", status: "completed" },
        { id: 50911714718, path: ".github/workflows/apple.yml", status: apple },
        { id: 50911714597, path: ".github/workflows/deploy-rehearsal.yml", status: "completed" },
      ].map((run) => ({
        ...run,
        head_sha: sha,
        check_suite_id: run.id,
        run_started_at: run.id > 50911700000 ? "2026-12-21T22:12:51Z" : "2026-12-21T22:12:26Z",
        html_url: `https://github.com/sixianli/himawari-agent/actions/runs/${run.id}`,
      })),
      checks: [
        [157157538849, "ci/required", draftRound, "failure", "2026-12-21T22:18:37Z"],
        [157157540889, "apple/iphone", 50911633146, "skipped", "2026-12-21T22:12:26Z"],
        [157157822856, "deploy-rehearsal/scope", 50911714597, "success", "2026-12-21T22:17:47Z"],
        [
          157160980568,
          "deploy-rehearsal/old-to-new",
          50911714597,
          "skipped",
          "2026-12-21T22:17:48Z",
        ],
        ...checks,
      ].map(([id, name, run, conclusion, completed_at]) => ({
        id,
        name,
        status: "completed",
        conclusion,
        completed_at,
        head_sha: sha,
        details_url: `https://github.com/sixianli/himawari-agent/actions/runs/${run}/job/${id}`,
        html_url: `https://github.com/sixianli/himawari-agent/actions/runs/${run}/job/${id}`,
      })),
    });
    const real = (env, describeRecords) => {
      const asked = [];
      const github = createGithub({
        token: "t",
        repository,
        sleep: async () => {},
        request: async (url) => {
          asked.push(url);
          const { runs, checks } = describeRecords(env.prs.get(1).head.sha);
          const body = url.includes("/check-runs")
            ? { check_runs: checks }
            : url.includes("/actions/runs?")
              ? { workflow_runs: runs }
              : { statuses: [{ context: "eval-integrity", state: "success" }] };
          return { ok: true, status: 200, text: async () => JSON.stringify(body) };
        },
      });
      env.requiredStates = (sha) => github.requiredStates(sha);
      return asked;
    };
    const comments = (env) => env.fake.calls.filter((call) => call[0] === "comment");
    const dispatches = (env) =>
      env.fake.calls.filter((call) => call[0] === "dispatch" && call[2] === "ci.yml");
    const appleReady = [
      157165921048,
      "apple/iphone",
      50911714718,
      "skipped",
      "2026-12-21T22:25:31Z",
    ];

    it("真实那次（提交 90b919c44，12-22 07:47 JST 误报）：完整那一轮还在跑，不留言；跑绿以后照常进候选", async () => {
      const env = setup();
      env.fake.addPr(1, { "one.txt": "1\n" });
      real(env.fake, (sha) => records(sha, { ready: "in_progress", checks: [appleReady] }));
      const logs = [];
      await step(env, { log: (line) => logs.push(line) });
      expect(comments(env)).toEqual([]);
      expect(dispatches(env)).toEqual([]);
      expect(logs).toContain("MQ_WAIT_CHECKS #1 ci/required=pending");
      real(env.fake, (sha) =>
        records(sha, {
          ready: "completed",
          checks: [
            appleReady,
            [157193994402, "ci/required", readyRound, "success", "2026-12-21T23:20:01Z"],
          ],
        }),
      );
      await step(env);
      expect(comments(env)).toEqual([]);
      expect(dispatches(env)).toHaveLength(1);
    });

    it("反向：完整那一轮真的没过，照样留言，点名的是那一轮的结果", async () => {
      const env = setup();
      env.fake.addPr(1, { "one.txt": "1\n" });
      real(env.fake, (sha) =>
        records(sha, {
          ready: "in_progress",
          checks: [
            appleReady,
            [157193994402, "ci/required", readyRound, "failure", "2026-12-21T23:20:01Z"],
          ],
        }),
      );
      await step(env);
      expect(comments(env)).toHaveLength(1);
      expect(comments(env)[0][2]).toContain(`runs/${readyRound}/job/157193994402`);
    });

    it("草稿那轮跳过的 apple/iphone 不当成通过：正式那轮的 Mac 检查还没跑完就只等，不进候选", async () => {
      const env = setup();
      env.fake.addPr(1, { "one.txt": "1\n" });
      const green = [157193994402, "ci/required", readyRound, "success", "2026-12-21T23:20:01Z"];
      real(env.fake, (sha) =>
        records(sha, { ready: "completed", apple: "queued", checks: [green] }),
      );
      const logs = [];
      await step(env, { log: (line) => logs.push(line) });
      expect(dispatches(env)).toEqual([]);
      expect(logs).toContain("MQ_WAIT_CHECKS #1 apple/iphone=pending");
    });

    describe("草稿那一轮后到：推送后几秒就标成准备合并（PR 1516 的提交 bac0f7481）", () => {
      const [ready, draft] = [50931811109, 50931813952];
      const [readyCi, draftCi] = [50931811035, 50931813895];
      const at = "2026-12-22T00:07:13Z";
      const lateDraft = ({ iphone = [], changes = "success", ci = [] }) => ({
        runs: [
          [readyCi, "ci.yml", ci.length > 0 ? "completed" : "queued"],
          [draftCi, "ci.yml", "completed"],
          [ready, "apple.yml", iphone.length > 0 ? "completed" : "in_progress"],
          [draft, "apple.yml", "completed"],
        ],
        checks: [
          [157225804157, "security", draftCi, "skipped", at],
          [157225803997, "ci/required", draftCi, "skipped", at],
          [157225817692, "apple/changes", draft, "skipped", at],
          [157225817990, "apple/iphone", draft, "skipped", at],
          [157225791741, "apple/changes", ready, changes, at],
          ...iphone,
          ...ci,
        ],
      });
      const answer = (describeRound) => (sha) => {
        const { runs, checks } = describeRound;
        const page = (run) => `https://github.com/sixianli/himawari-agent/actions/runs/${run}`;
        return {
          runs: runs.map(([id, file, status]) => ({
            id,
            path: `.github/workflows/${file}`,
            status,
            head_sha: sha,
            check_suite_id: id,
            run_started_at: "2026-12-22T00:07:10Z",
            html_url: page(id),
          })),
          checks: checks.map(([id, name, run, conclusion, completed_at]) => ({
            id,
            name,
            status: "completed",
            conclusion,
            completed_at,
            head_sha: sha,
            check_suite: { id: run },
            details_url: `${page(run)}/job/${id}`,
            html_url: `${page(run)}/job/${id}`,
          })),
        };
      };
      const green = [157300000001, "ci/required", readyCi, "success", "2026-12-22T01:00:00Z"];
      const iphone = (conclusion, id = 157300000002) => [
        [id, "apple/iphone", ready, conclusion, "2026-12-22T03:00:00Z"],
      ];
      const decideOn = async (round) => {
        const env = setup();
        env.fake.addPr(1, { "one.txt": "1\n" });
        real(env.fake, answer(lateDraft(round)));
        await step(env);
        return { comments: comments(env).length, candidates: dispatches(env).length };
      };

      it("真正那一轮还在跑：不把草稿那轮的失败说成没过，也不把它跳过的 iPhone 检查当成通过", async () => {
        expect(await decideOn({})).toEqual({ comments: 0, candidates: 0 });
        expect(await decideOn({ ci: [green] })).toEqual({ comments: 0, candidates: 0 });
      });

      it("真正那一轮被顶掉、只剩草稿那轮跳过的：不进候选", async () => {
        expect(
          await decideOn({
            ci: [green],
            changes: "cancelled",
            iphone: iphone("cancelled", 157225808642),
          }),
        ).toMatchObject({ candidates: 0 });
      });

      describe("GitHub 只认同一个提交上最晚建的那一轮（I-261211-8fk6）", () => {
        const page = "https://github.com/sixianli/himawari-agent/actions/runs";
        const unnamed = "github.event.pull_request.draft == true && 'ci/draft' || 'ci/required'";
        const commit = (rounds) => (sha) => {
          const about = (id) => ({ head_sha: sha, status: "completed", html_url: `${page}/${id}` });
          return {
            runs: rounds
              .filter(({ event = "pull_request" }) => event === "pull_request")
              .map(({ id, file, suite }) => ({
                ...about(id),
                id,
                path: `.github/workflows/${file}`,
                check_suite_id: suite,
                run_started_at: "2026-12-23T15:17:52Z",
              })),
            checks: rounds.flatMap(({ id: run, suite, checks }) =>
              Object.entries(checks).map(([name, [id, conclusion]]) => ({
                ...about(`${run}/job/${id}`),
                id,
                name,
                conclusion,
                completed_at: "2026-12-23T17:05:53Z",
                check_suite: { id: suite },
                details_url: `${page}/${run}/job/${id}`,
              })),
            ),
          };
        };
        const pr1533 = (draftName) => [
          {
            id: 50926029091,
            file: "ci.yml",
            suite: 137591290315,
            checks: { "ci/required": [157276114720, "success"] },
          },
          {
            id: 50926029649,
            file: "ci.yml",
            suite: 137591291862,
            checks: {
              [draftName]: [157208953572, "failure"],
              security: [157208953001, "skipped"],
            },
          },
          {
            id: 50926029700,
            file: "apple.yml",
            suite: 137591292020,
            checks: {
              "apple/changes": [157206303001, "success"],
              "apple/iphone": [157206303008, "skipped"],
            },
          },
        ];
        const pr1681 = ({ draftName = unnamed, ready = "success" } = {}) => [
          {
            id: 51366725962,
            file: "ci.yml",
            suite: 138790197985,
            checks: {
              "ci/required": [158716729198, ready],
              security: [158702732600, "success"],
            },
          },
          {
            id: 51366726838,
            file: "ci.yml",
            suite: 138790200369,
            checks: {
              [draftName]: [158700741212, "skipped"],
              security: [158700739614, "skipped"],
            },
          },
          {
            id: 51366725732,
            file: "apple.yml",
            suite: 138790197607,
            checks: {
              "apple/changes": [158768165256, "success"],
              "apple/iphone": [158768085224, "success"],
            },
          },
          {
            id: 51366727011,
            file: "apple.yml",
            suite: 138790200919,
            checks: {
              "apple/changes": [158700739334, "skipped"],
              "apple/iphone": [158700841807, "skipped"],
            },
          },
        ];
        const startedByHand = {
          id: 51398471275,
          file: "ci.yml",
          suite: 138878442291,
          event: "workflow_dispatch",
          checks: {
            "ci/required": [158826942518, "success"],
            security: [158811243630, "skipped"],
          },
        };
        const queueSees = async (rounds) => {
          const env = setup();
          env.fake.addPr(1, { "one.txt": "1\n" });
          real(env.fake, commit(rounds));
          const logs = [];
          await step(env, { log: (line) => logs.push(line) });
          await step(env);
          return {
            candidates: dispatches(env).length,
            comments: comments(env).map((call) => call.join(" ")),
            logs: logs.join("\n"),
          };
        };

        it.each([
          ["红在 ci/required 上（PR 1533）", pr1533("ci/required"), 50926029649],
          ["红在另一个名字上，里面没有 ci/required", pr1533("ci/draft"), 50926029649],
          ["整个跳过，名字没算出来（PR 1681 第一次被拒）", pr1681(), 51366726838],
          [
            "同样的情况，又手动触发跑绿了一轮（PR 1681 第二次被拒）",
            [...pr1681(), startedByHand],
            51366726838,
          ],
        ])("最晚那一轮%s：不放进候选，留一条评论说清楚要换提交", async (_, rounds, hidingRun) => {
          const seen = await queueSees(rounds);
          expect(seen.logs).toContain("MQ_WAIT_CHECKS #1 ci/required=failure");
          expect(seen.candidates).toBe(0);
          expect(seen.comments).toHaveLength(1);
          expect(seen.comments[0]).toContain(String(hidingRun));
          expect(seen.comments[0]).toContain("合一次最新 main 再推");
        });

        it("草稿那一轮晚到、跳过的作业就叫 ci/required：真正那一轮过了就进候选，没过照样不进", async () => {
          expect(REQUIRED_NAME).toBe("ci/required");
          const passed = await queueSees(pr1681({ draftName: REQUIRED_NAME }));
          expect(passed.candidates).toBeGreaterThan(0);
          expect(passed.comments).toEqual([]);
          const failed = await queueSees(pr1681({ draftName: REQUIRED_NAME, ready: "failure" }));
          expect(failed.candidates).toBe(0);
          expect(failed.logs).toContain("MQ_WAIT_CHECKS #1 ci/required=failure");
        });

        it("只有草稿那一轮跳过的 ci/required：队列不当成通过", async () => {
          const rounds = pr1681({ draftName: REQUIRED_NAME });
          const seen = await queueSees(rounds.filter(({ id }) => id !== 51366725962));
          expect(seen.candidates).toBe(0);
          expect(seen.logs).toContain("MQ_WAIT_CHECKS #1 ci/required=missing");
        });
      });

      it("真正那一轮有结果了就按它的算：过了或按改动跳过就进候选，没过就留言", async () => {
        expect(await decideOn({ ci: [green], iphone: iphone("success") })).toEqual({
          comments: 0,
          candidates: 1,
        });
        expect(await decideOn({ ci: [green], iphone: iphone("skipped") })).toEqual({
          comments: 0,
          candidates: 1,
        });
        expect(await decideOn({ ci: [green], iphone: iphone("failure") })).toEqual({
          comments: 1,
          candidates: 0,
        });
      });
    });

    it("同一轮重跑还没出结果时，上一次的失败也不算数；没有失败、只是还没全过时不多问 GitHub 一次", async () => {
      const env = setup();
      env.fake.addPr(1, { "one.txt": "1\n" });
      const failedBefore = [
        157193994402,
        "ci/required",
        readyRound,
        "failure",
        "2026-12-21T23:20:01Z",
      ];
      real(env.fake, (sha) => {
        const answer = records(sha, { ready: "queued", checks: [appleReady, failedBefore] });
        answer.runs[1].run_started_at = "2026-12-21T23:30:00Z";
        return answer;
      });
      await step(env);
      expect(comments(env)).toEqual([]);
      const asked = real(env.fake, (sha) => ({
        runs: [],
        checks: records(sha, { ready: "queued" }).checks.slice(1),
      }));
      await step(env);
      expect(asked.some((url) => url.includes("/actions/runs?"))).toBe(false);
    });
  });

  it("和排在前面的 PR 冲突的 PR 移出队列，其余照常进候选", async () => {
    const env = setup();
    env.fake.addPr(1, { "a.txt": "one\n" });
    env.fake.addPr(2, { "a.txt": "two\n" });
    env.fake.addPr(3, { "c.txt": "c\n" });
    const state = await step(env);
    expect(state.candidate.prs.map((pr) => pr.number)).toEqual([1, 3]);
    expect(commentsFor(env.fake, 2)[0]).toContain("冲突");
  });

  describe("[ADR-0373] 候选和 GitHub 用同一种合法：两边有几个共同起点时只从其中一个算", () => {
    const at = (minute) => {
      const date = `2026-11-14T00:${String(minute).padStart(2, "0")}:00Z`;
      return { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date };
    };
    function crissCross() {
      const env = setup();
      const { scratch, fake } = env;
      const commit = (files, message, minute) => {
        write(scratch, files);
        git(scratch, ["add", "-A"]);
        git(scratch, ["commit", "--quiet", "-m", message], at(minute));
        return git(scratch, ["rev-parse", "HEAD"]);
      };
      git(scratch, ["checkout", "--quiet", "-B", "first", "origin/main"]);
      const shared = commit({ "docs/shared.md": "第一版\n" }, "first: shared", 1);
      git(scratch, ["checkout", "--quiet", "-B", "main", "origin/main"]);
      const mainBefore = commit({ "m.txt": "m\n" }, "main", 2);
      git(scratch, ["checkout", "--quiet", "-B", "second", mainBefore]);
      git(scratch, ["merge", "--quiet", "-m", "second takes first", shared], at(3));
      git(scratch, ["checkout", "--quiet", "first"]);
      git(scratch, ["merge", "--quiet", "-m", "first takes main", mainBefore], at(4));
      commit({ "docs/shared.md": "第二版\n" }, "first: revised", 5);
      git(scratch, ["push", "--quiet", "origin", "first:main"]);
      const head = fake.addPr(7, { "seven.txt": "7\n" }, { from: "second" });
      return { ...env, head };
    }

    it("真实那次（PR 1577，1568 合入后）：本机的 git 合得干净、GitHub 说冲突的 PR 当场移出，说清是哪个文件，不白跑一个候选", async () => {
      const { scratch, origin, fake, repo, head } = crissCross();
      git(scratch, ["fetch", "--quiet", "origin", "main"]);
      expect(
        git(scratch, ["merge-base", "--all", "origin/main", head]).split("\n").length,
      ).toBeGreaterThan(1);
      expect(git(scratch, ["merge-tree", "--write-tree", "origin/main", head])).toMatch(
        /^[0-9a-f]{40}$/u,
      );
      const state = await step({ fake, repo, origin });
      expect(state.candidate).toBeNull();
      expect(fake.calls.filter((c) => c[0] === "dispatch")).toEqual([]);
      const [comment] = commentsFor(fake, 7);
      expect(comment).toContain("docs/shared.md");
      expect(comment).toContain("把最新 main 合进来");
    });

    it("反向：它把最新 main 合进来以后只剩一个共同起点，照常进候选并合入，main 和测过的一样", async () => {
      const { scratch, origin, fake, repo, head } = crissCross();
      git(scratch, ["fetch", "--quiet", "origin", "main"]);
      git(scratch, ["checkout", "--quiet", "-B", "second", head]);
      git(scratch, ["merge", "--quiet", "-m", "take main", "origin/main"], at(6));
      fake.addPr(7, { "seven.txt": "7 改\n" }, { from: "second" });
      const state = await step({ fake, repo, origin });
      expect(state.candidate.prs.map((pr) => pr.number)).toEqual([7]);
      fake.finish("success");
      const after = await step({ fake, repo, origin });
      expect(after.stopped).toBeNull();
      expect(git(origin, ["rev-parse", "refs/heads/main^{tree}"])).toBe(
        state.candidate.prs[0].tree,
      );
    });

    it("还在等 Mac 的 PR 一和 main 冲突就说，不等三小时的检查跑完；没冲突的继续等，不打扰", async () => {
      const env = setup();
      env.fake.addPr(1, { "a.txt": "one\n" });
      env.fake.addPr(2, { "a.txt": "two\n" }, { apple: "pending" });
      env.fake.addPr(3, { "c.txt": "c\n" }, { apple: "pending" });
      await step(env);
      env.fake.finish("success");
      await step(env);
      expect(commentsFor(env.fake, 2)[0]).toContain("它和 main 有冲突。和它有冲突的文件：a.txt");
      expect(commentsFor(env.fake, 3)).toEqual([]);
      expect(env.fake.prs.get(3).labels.map((label) => label.name)).toEqual([queueLabel]);
    });
  });

  it("候选还在跑时 main 被别的方式改了：取消候选的 CI、丢掉候选，在新 main 上重建", async () => {
    const env = setup();
    env.fake.addPr(1, { "c.txt": "c\n" });
    const first = await step(env);
    git(env.scratch, ["fetch", "--quiet", "origin"]);
    git(env.scratch, ["checkout", "--quiet", "-B", "side", "origin/main"]);
    write(env.scratch, { "z.txt": "z\n" });
    git(env.scratch, ["add", "-A"]);
    git(env.scratch, ["commit", "--quiet", "-m", "side"]);
    git(env.scratch, ["push", "--quiet", "origin", "HEAD:main"]);
    const state = await step(env);
    expect(env.fake.calls).toContainEqual(["cancel", env.fake.runs[0].id]);
    expect(remoteBranches(env.origin)).not.toContain(`refs/heads/${first.candidate.branch}`);
    expect(state.candidate.base).toBe(mainSha(env.origin));
    expect(state.candidate.branch).not.toBe(first.candidate.branch);
  });

  it.each([
    [
      "有新推送（真实那次：候选 51245854637，12-23 13:19 开，PR 1564 随后推了新提交，剩下四份集成测试还在排机器白跑）",
      (env) => env.fake.addPr(3, { "e.txt": "改过\n" }, { check: "pending" }),
    ],
    ["被去掉标签", (env) => Object.assign(env.fake.prs.get(3), { labels: [] })],
    ["转回草稿", (env) => Object.assign(env.fake.prs.get(3), { draft: true })],
    ["被关掉", (env) => Object.assign(env.fake.prs.get(3), { state: "closed" })],
  ])(
    "候选还在跑时里面有个 PR %s：测完也合不了，马上停掉，用其余的重开，不算谁的错",
    async (_name, change) => {
      const env = setup();
      env.fake.addPr(1, { "c.txt": "c\n" });
      env.fake.addPr(2, { "d.txt": "d\n" });
      env.fake.addPr(3, { "e.txt": "e\n" });
      const first = (await step(env)).candidate;
      const run = env.fake.lastRun();
      run.status = "in_progress";
      change(env);
      const state = await step(env);
      expect(env.fake.calls.filter(([name]) => name === "cancel")).toEqual([["cancel", run.id]]);
      expect(remoteBranches(env.origin)).not.toContain(`refs/heads/${first.branch}`);
      expect(state.candidate.prs.map((pr) => pr.number)).toEqual([1, 2]);
      expect(state.undecided).toBe(0);
      expect(env.fake.calls.some(([name]) => ["addLabel", "removeLabel"].includes(name))).toBe(
        false,
      );
    },
  );

  it("候选通过后、合并前 PR 有新推送或被去掉标签：一个都不合，丢掉候选", async () => {
    const env = setup();
    env.fake.addPr(1, { "c.txt": "c\n" });
    env.fake.addPr(2, { "d.txt": "d\n" });
    await step(env);
    env.fake.finish("success");
    env.fake.prs.get(2).labels = [];
    const state = await step(env);
    expect(env.fake.calls.some((c) => c[0] === "merge")).toBe(false);
    expect(state.candidate.prs.map((pr) => pr.number)).toEqual([1]);
  });

  it("合并后 main 的树和候选里那一步不一致时停下队列，不再合后面的 PR", async () => {
    const env = setup();
    env.fake.addPr(1, { "c.txt": "c\n" });
    env.fake.addPr(2, { "d.txt": "d\n" });
    await step(env);
    env.fake.finish("success");
    env.fake.mergeTamper = 1;
    const state = await step(env);
    expect(state.stopped.reason).toContain("#1");
    expect(remoteBranches(env.origin).filter((b) => b.startsWith("refs/heads/mq/"))).toEqual([]);
    expect(env.fake.calls.filter((c) => c[0] === "merge").map((c) => c[1])).toEqual([1]);
    expect(remoteState(env.origin).stopped).not.toBeNull();
    env.fake.mergeTamper = null;
    env.fake.addPr(3, { "e.txt": "e\n" });
    const after = await step(env);
    expect(after.candidate).toBeNull();
    expect(env.fake.runs.filter((run) => run.workflow === "ci.yml")).toHaveLength(1);
    const resumed = await step(env, { resume: true });
    expect(resumed.stopped).toBeNull();
    expect(resumed.candidate.prs.map((pr) => pr.number)).toContain(3);
  });

  it("候选的 CI 被取消时丢掉候选重建，不移出 PR；超时则取消后重建", async () => {
    const env = setup();
    env.fake.addPr(1, { "c.txt": "c\n" });
    await step(env);
    env.fake.finish("cancelled");
    let state = await step(env);
    expect(state.candidate.prs.map((pr) => pr.number)).toEqual([1]);
    expect(env.fake.calls.some((c) => c[0] === "addLabel")).toBe(false);
    const created = Date.parse(state.candidate.createdAt);
    state = await step(env, { now: () => created + candidateTimeoutMs + 1 });
    expect(state.undecided).toBe(2);
    expect(env.fake.calls.filter((c) => c[0] === "cancel")).toHaveLength(1);
    expect(state.candidate.branch).toMatch(/^mq\//);
  });

  it("触发后迟迟找不到候选的运行时丢掉候选重建", async () => {
    const env = setup();
    env.fake.addPr(1, { "c.txt": "c\n" });
    const first = await step(env);
    env.fake.runs = [];
    const waiting = await step(env);
    expect(waiting.candidate.branch).toBe(first.candidate.branch);
    const created = Date.parse(first.candidate.createdAt);
    const state = await step(env, { now: () => created + runGraceMs + 1 });
    expect(state.candidate.branch).not.toBe(first.candidate.branch);
  });

  it.each([
    ["success", "skipped"],
    ["startup_failure", null],
    ["timed_out", "cancelled"],
    ["failure", null],
  ])(
    "CI 结论 %s、ci/required 为 %s 时不算 PR 的错：不合并、不移出，丢掉候选重建",
    async (conclusion, required) => {
      const env = setup();
      env.fake.addPr(1, { "c.txt": "c\n" });
      const first = await step(env);
      env.fake.finish(conclusion, required);
      const state = await step(env);
      expect(env.fake.calls.some((c) => c[0] === "merge")).toBe(false);
      expect(env.fake.calls.some((c) => c[0] === "addLabel")).toBe(false);
      expect(state.candidate.branch).not.toBe(first.candidate.branch);
      expect(remoteBranches(env.origin)).not.toContain(`refs/heads/${first.candidate.branch}`);
    },
  );

  describe("上线演练在候选上跑一次，不在每个 PR 的每次推送上跑", () => {
    const rehearsal = "deploy-rehearsal.yml";
    const dispatched = (env) =>
      env.fake.calls.filter((c) => c[0] === "dispatch").map((c) => c.slice(2));
    const cancelled = (env) => env.fake.calls.filter((c) => c[0] === "cancel").map((c) => c[1]);
    const runOf = (env, workflow) => env.fake.lastRun(workflow);
    const queued = async (...numbers) => {
      const env = setup();
      for (const number of numbers)
        env.fake.addPr(number, { [`scripts/delivery-mode/${number}.sh`]: "x\n" });
      return { env, first: await step(env) };
    };

    it("候选里有改上线流程的 PR 就从 main 演练到候选，两边都绿才合；只改别的不演练", async () => {
      const { env, first } = await queued(1);
      const main = first.candidate.base;
      expect(first.candidate.rehearse).toBe(true);
      expect(dispatched(env)).toEqual([
        ["ci.yml", { base_sha: main }],
        [rehearsal, { old: main }],
      ]);
      env.fake.finish("success");
      expect((await step(env)).candidate.branch).toBe(first.candidate.branch);
      expect(env.fake.calls.some((c) => c[0] === "merge")).toBe(false);
      env.fake.finish("success", "success", rehearsal);
      expect((await step(env)).candidate).toBeNull();
      expect(env.fake.prs.get(1).state).toBe("closed");

      const other = setup();
      other.fake.addPr(1, { "c.txt": "c\n" });
      expect((await step(other)).candidate.rehearse).toBe(false);
      expect(dispatched(other).map(([workflow]) => workflow)).not.toContain(rehearsal);
    });

    it("[ADR-0436] 不演练的候选也只做一份安装包，做成了才合；要演练的候选由演练自己做，不做两份", async () => {
      const packaging = "release-package.yml";
      const env = setup();
      env.fake.addPr(1, { "c.txt": "c\n" });
      await step(env);
      expect(dispatched(env)[1]).toEqual([packaging, {}]);
      Object.assign(runOf(env, packaging), { status: "in_progress", conclusion: null });
      env.fake.finish("success");
      await step(env);
      expect(env.fake.calls.some((c) => c[0] === "merge")).toBe(false);
      env.fake.finish("success", "success", packaging);
      expect((await step(env)).candidate).toBeNull();
      expect(env.fake.prs.get(1).state).toBe("closed");

      const rehearsed = await queued(1);
      expect(dispatched(rehearsed.env).map(([workflow]) => workflow)).not.toContain(packaging);
    });

    it("[ADR-0436][reverse] 安装包做不出来就不合，移出队列并给出那次运行的链接", async () => {
      const env = setup();
      env.fake.addPr(1, { "c.txt": "c\n" });
      await step(env);
      const failed = runOf(env, "release-package.yml");
      failed.failedJobs = [{ name: "release-package", url: "job-7" }];
      env.fake.finish("failure", "failure", "release-package.yml");
      await step(env);
      expect(env.fake.calls.some((c) => c[0] === "merge")).toBe(false);
      expect(commentsFor(env.fake, 1)[0]).toContain(failed.url);
      expect(env.fake.prs.get(1).labels.map((l) => l.name)).toEqual([failedLabel]);
    });

    it("演练没过：单个 PR 移出队列并给出演练的链接，一批就拆开，还在跑的那一边停掉", async () => {
      const { env } = await queued(1);
      const failed = runOf(env, rehearsal);
      failed.failedJobs = [{ name: "deploy-rehearsal/old-to-new", url: "job-9" }];
      env.fake.finish("failure", "failure", rehearsal);
      await step(env);
      expect(cancelled(env)).toEqual([runOf(env, "ci.yml").id]);
      expect(commentsFor(env.fake, 1)[0]).toContain(failed.url);
      expect(commentsFor(env.fake, 1)[0]).toContain("`deploy-rehearsal/old-to-new`（job-9）");
      expect(env.fake.prs.get(1).labels.map((l) => l.name)).toEqual([failedLabel]);

      const batch = await queued(1, 2);
      batch.env.fake.finish("failure", "failure", rehearsal);
      const state = await step(batch.env);
      expect(state.candidate.prs.map((pr) => pr.number)).toEqual([1]);
      expect(state.groups).toEqual([[1], [2]]);
    });

    it("CI 没过就不等演练，停掉它", async () => {
      const { env } = await queued(1);
      const running = runOf(env, rehearsal).id;
      env.fake.finish("failure");
      await step(env);
      expect(cancelled(env)).toEqual([running]);
      expect(env.fake.prs.get(1).labels.map((l) => l.name)).toEqual([failedLabel]);
    });

    it("演练没分到机器、没给出结论时不算 PR 的错，丢掉候选重建；main 变了两边都停", async () => {
      const { env, first } = await queued(1);
      env.fake.finish("success");
      env.fake.finish("cancelled", "cancelled", rehearsal);
      const state = await step(env);
      expect(state.undecided).toBe(1);
      expect(state.candidate.branch).not.toBe(first.candidate.branch);
      expect(env.fake.calls.some((c) => ["merge", "addLabel"].includes(c[0]))).toBe(false);

      git(env.scratch, ["fetch", "--quiet", "origin"]);
      git(env.scratch, ["checkout", "--quiet", "-B", "side", "origin/main"]);
      write(env.scratch, { "z.txt": "z\n" });
      git(env.scratch, ["add", "-A"]);
      git(env.scratch, ["commit", "--quiet", "-m", "side"]);
      git(env.scratch, ["push", "--quiet", "origin", "HEAD:main"]);
      const both = [runOf(env, "ci.yml").id, runOf(env, rehearsal).id];
      await step(env);
      expect(cancelled(env)).toEqual(both);
    });

    it("换上这个版本时已经开着的候选没有记要不要演练，照旧只看 CI", async () => {
      const env = setup();
      env.fake.addPr(1, { "c.txt": "c\n" });
      const { candidate } = await step(env);
      delete candidate.rehearse;
      expect(validateState({ ...emptyState(), candidate }).candidate).toEqual(candidate);
      expect(() =>
        validateState({ ...emptyState(), candidate: { ...candidate, rehearse: "yes" } }),
      ).toThrow("MQ_STATE_CANDIDATE");
    });
  });

  it("候选的 CI 连续 3 次没有结论时停下队列，人工恢复后从零计数", async () => {
    const env = setup();
    env.fake.addPr(1, { "c.txt": "c\n" });
    await step(env);
    let state;
    for (let round = 1; round <= 3; round += 1) {
      env.fake.finish("startup_failure", null);
      state = await step(env);
      expect(state.undecided).toBe(round);
    }
    expect(state.stopped.reason).toContain("连续 3 次");
    expect(state.candidate).toBeNull();
    expect(remoteBranches(env.origin).filter((b) => b.startsWith("refs/heads/mq/"))).toEqual([]);
    expect(env.fake.runs.filter((run) => run.workflow === "ci.yml")).toHaveLength(3);
    const resumed = await step(env, { resume: true });
    expect(resumed).toMatchObject({ stopped: null, undecided: 0 });
    expect(resumed.candidate.prs.map((pr) => pr.number)).toEqual([1]);
    env.fake.finish("success");
    expect((await step(env)).undecided).toBe(0);
  });

  it("CI 给出结论后计数清零，即使随后因 main 被改而丢掉候选；找不到运行也计入没有结论", async () => {
    const env = setup();
    env.fake.addPr(1, { "c.txt": "c\n" });
    await step(env);
    env.fake.finish("startup_failure", null);
    expect((await step(env)).undecided).toBe(1);
    env.fake.finish("success");
    git(env.scratch, ["fetch", "--quiet", "origin"]);
    git(env.scratch, ["checkout", "--quiet", "-B", "side", "origin/main"]);
    write(env.scratch, { "z.txt": "z\n" });
    git(env.scratch, ["add", "-A"]);
    git(env.scratch, ["commit", "--quiet", "-m", "side"]);
    git(env.scratch, ["push", "--quiet", "origin", "HEAD:main"]);
    let state = await step(env);
    expect(state.undecided).toBe(0);
    expect(env.fake.calls.some((c) => c[0] === "merge")).toBe(false);
    for (let round = 1; round <= 3; round += 1) {
      env.fake.runs = [];
      const created = Date.parse(state.candidate.createdAt);
      state = await step(env, { now: () => created + runGraceMs + 1 });
      expect(state.undecided).toBe(round);
    }
    expect(state.stopped.reason).toContain("run-missing");
  });

  it("状态里没有的 mq 分支（上次推了分支却没存下状态）在建新候选前删掉，不建候选时不动", async () => {
    const env = setup();
    git(env.origin, ["update-ref", "refs/heads/mq/orphan", mainSha(env.origin)]);
    await step(env);
    expect(remoteBranches(env.origin)).toContain("refs/heads/mq/orphan");
    env.fake.addPr(1, { "c.txt": "c\n" });
    const state = await step(env);
    const branches = remoteBranches(env.origin).filter((b) => b.startsWith("refs/heads/mq/"));
    expect(branches).toEqual([`refs/heads/${state.candidate.branch}`]);
  });

  it("完整模式下队列什么都不做", async () => {
    const env = setup({ mode: "full" });
    env.fake.addPr(1, { "c.txt": "c\n" });
    const state = await step(env);
    expect(state).toEqual(emptyState());
    expect(env.fake.calls.some((c) => c[0] === "dispatch")).toBe(false);
  });

  it("来自 fork 或目标不是 main 的 PR 移出队列；草稿只跳过、保留标签，转成准备合并后照常排队", async () => {
    const env = setup();
    env.fake.addPr(1, { "c.txt": "c\n" });
    env.fake.addPr(2, { "d.txt": "d\n" });
    env.fake.addPr(3, { "e.txt": "e\n" });
    env.fake.prs.get(1).draft = true;
    env.fake.prs.get(2).head.repo.full_name = "someone/fork";
    env.fake.prs.get(3).base.ref = "dev";
    const state = await step(env);
    expect(state.candidate).toBeNull();
    expect(env.fake.prs.get(1).labels.map((l) => l.name)).toEqual([queueLabel]);
    for (const n of [2, 3])
      expect(env.fake.prs.get(n).labels.map((l) => l.name)).toEqual([failedLabel]);
    env.fake.prs.get(1).draft = false;
    const next = await step(env);
    expect(next.candidate.prs.map((pr) => pr.number)).toEqual([1]);
  });

  it("一批最多 5 个 PR", async () => {
    const env = setup();
    for (let n = 1; n <= 7; n += 1) env.fake.addPr(n, { [`f${n}.txt`]: `${n}\n` });
    const state = await step(env);
    expect(state.candidate.prs.map((pr) => pr.number)).toEqual([1, 2, 3, 4, 5]);
  });
});

describe("合并队列的辅助逻辑 [ADR-0268]", () => {
  it("[I-261219-jupm] 连不上 GitHub 的 git fetch 退避重试，重试用完仍失败才报 MQ_GIT_FAILED", () => {
    const root = mkdtempSync(path.join(tmpdir(), "mq-net-"));
    try {
      git(root, ["init", "--quiet"]);
      git(root, ["remote", "add", "origin", "https://127.0.0.1:9/unreachable.git"]);
      const waits = [];
      const repo = createRepo({ cwd: root, sleep: (ms) => waits.push(ms) });
      expect(() => repo.fetchMain()).toThrow(/MQ_GIT_FAILED git fetch/u);
      expect(waits).toEqual([5000, 10000, 20000]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
  it("[I-261219-jupm] 不是网络的 git 失败不重试", () => {
    const root = mkdtempSync(path.join(tmpdir(), "mq-net-"));
    try {
      git(root, ["init", "--quiet"]);
      git(root, ["remote", "add", "origin", root]);
      const waits = [];
      const repo = createRepo({ cwd: root, sleep: (ms) => waits.push(ms) });
      expect(() => repo.fetchMain()).toThrow(/MQ_GIT_FAILED git fetch/u);
      expect(waits).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
  it("只认队列脚本和工作流、策略和必需检查的定义这几处，交付模式、其余 CI 文件和同名前缀的文件不算", () => {
    expect(
      touchesGateFiles([
        ".github/workflows/merge-queue.yml",
        ".github/workflows/ci.yml",
        "ci/policy.json",
        "ci/policy.json.bak",
        "ci/other.json",
        "scripts/ci/merge-queue.mjs",
        "scripts/ci/check-policy.mjs",
        "scripts/ci/required.mjs",
        "scripts/ci/run.mjs",
        "DELIVERY_MODE",
        "scripts/delivery-mode/ci-deploy.sh",
        "docs/ci/a.md",
      ]),
    ).toEqual([
      ".github/workflows/merge-queue.yml",
      "ci/policy.json",
      "scripts/ci/merge-queue.mjs",
      "scripts/ci/check-policy.mjs",
      "scripts/ci/required.mjs",
    ]);
  });

  it("拆分时前一半多一个，剩下的分组排在后面", () => {
    expect(splitGroups([1, 2, 3], [[9]])).toEqual([[1, 2], [3], [9]]);
  });

  it("状态文件格式不对时拒绝", () => {
    expect(() => validateState({ version: 2 })).toThrow("MQ_STATE_VERSION");
    expect(() => validateState({ ...emptyState(), groups: [[]] })).toThrow("MQ_STATE_GROUPS");
    expect(() => validateState({ ...emptyState(), undecided: -1 })).toThrow("MQ_STATE_UNDECIDED");
    expect(() =>
      validateState({ ...emptyState(), candidate: { branch: "x", sha: "1".repeat(40) } }),
    ).toThrow("MQ_STATE_CANDIDATE");
  });

  it("GitHub 接口：加标签前先建标签，标签已存在（422 already_exists）不算错，其他 422 照样报错", async () => {
    const seen = [];
    let labelError = "already_exists";
    const request = async (url, init) => {
      seen.push([init.method, url.replace(/^.*\/repos\/[^/]+\/[^/]+/u, ""), init.body]);
      const creating = url.endsWith("/repos/sixianli/himawari-agent/labels");
      const status = creating ? 422 : 200;
      const body = creating
        ? JSON.stringify({
            message: "m".repeat(400),
            errors: [{ resource: "Label", code: labelError }],
          })
        : "[]";
      return { ok: status === 200, status, text: async () => body };
    };
    const github = createGithub({ token: "t", repository, request });
    await github.addLabel(7, failedLabel);
    expect(seen.map(([method, route]) => [method, route])).toEqual([
      ["POST", "/labels"],
      ["POST", "/issues/7/labels"],
    ]);
    expect(JSON.parse(seen[0][2]).name).toBe(failedLabel);
    labelError = "invalid";
    await expect(github.addLabel(7, failedLabel)).rejects.toThrow(/^MQ_GITHUB_422/u);
  });

  it("合并被 GitHub 回 405 时，把 GitHub 的原话和它眼里的检查记录写给 PR，只把被拒的那个移出队列，同批其余的 PR 马上在新候选里继续", async () => {
    const env = setup();
    env.fake.refusals = new Map([
      [1, { status: 405, message: 'Required status check "apple/iphone" is failing.' }],
    ]);
    env.fake.addPr(1, { "c.txt": "c\n" });
    env.fake.addPr(2, { "d.txt": "d\n" });
    const lines = [];
    await step(env, { log: (line) => lines.push(line) });
    env.fake.finish("success");
    const state = await step(env, { log: (line) => lines.push(line) });
    expect(env.fake.calls.filter((c) => c[0] === "merge").map((c) => c[1])).toEqual([1]);
    expect(env.fake.prs.get(1).labels.map((l) => l.name)).toEqual([failedLabel]);
    const comment = commentsFor(env.fake, 1).at(-1);
    expect(comment).toContain('Required status check "apple/iphone" is failing.');
    expect(comment).toContain("mergeable_state=blocked");
    expect(comment).toContain("#10 failure");
    expect(comment).toContain("#20 success");
    expect(
      lines.some((line) =>
        /^MQ_MERGE_REFUSED #1 status=405 message=Required status check/u.test(line),
      ),
    ).toBe(true);
    expect(env.fake.prs.get(2).labels.map((l) => l.name)).toEqual([queueLabel]);
    expect(state.candidate.prs.map((pr) => pr.number)).toEqual([2]);
    expect(state.stopped).toBeNull();
  });

  it("合并回 409（PR 的头在检查之后动过）不算被拒：不移出队列，只丢掉候选重来，GitHub 的原话也记进日志", async () => {
    const env = setup();
    env.fake.refusals = new Map([[1, { status: 409, message: "Head branch was modified." }]]);
    env.fake.addPr(1, { "c.txt": "c\n" });
    const lines = [];
    await step(env, { log: (line) => lines.push(line) });
    env.fake.finish("success");
    const state = await step(env, { log: (line) => lines.push(line) });
    expect(env.fake.prs.get(1).labels.map((l) => l.name)).toEqual([queueLabel]);
    expect(env.fake.calls.some((c) => c[0] === "refusalEvidence")).toBe(false);
    expect(
      lines.some((line) => line.includes("MQ_DROP") && line.includes("Head branch was modified.")),
    ).toBe(true);
    expect(state.candidate.prs.map((pr) => pr.number)).toEqual([1]);
  });

  it("GitHub 接口：405 的原话原样带回，refusalEvidence 把必需检查在这个提交上的每一条记录都读出来（PR 1187 提交 cd1f454e3 的真实记录）", async () => {
    const head = "cd1f454e395d319fc574333ae2d5eff7a1133f6a";
    const run = (id, name, status, conclusion, suite) => ({
      id,
      name,
      status,
      conclusion,
      head_sha: head,
      check_suite: { id: suite },
      started_at: "2026-12-10T23:48:51Z",
      completed_at: "2026-12-10T23:48:58Z",
      html_url: `run-${id}`,
    });
    const request = async (url, init) => {
      const respond = (data, status = 200) => ({
        ok: status < 400,
        status,
        text: async () => JSON.stringify(data),
      });
      if (init.method === "PUT")
        return respond({ message: "Pull Request is not mergeable", status: "405" }, 405);
      if (url.includes("/check-runs"))
        return respond({
          check_runs: [
            run(149613812389, "ci/required", "completed", "failure", 131589619249),
            run(149627674597, "ci/required", "completed", "success", 131589618423),
            run(149613812325, "apple/iphone", "completed", "cancelled", 131589618002),
            run(149613884844, "apple/iphone", "completed", "skipped", 131589619226),
            run(1, "policy", "completed", "success", 131589618423),
          ],
        });
      if (url.includes("/status"))
        return respond({ statuses: [{ context: "eval-integrity", state: "success" }] });
      return respond({ mergeable_state: "blocked", mergeable: true });
    };
    const github = createGithub({ token: "t", repository, request, sleep: async () => {} });
    const refused = await github.merge(1187, head);
    expect(refused).toEqual({
      merged: false,
      status: 405,
      message: "Pull Request is not mergeable",
    });
    const text = describeRefusal(refused, await github.refusalEvidence(1187, head));
    expect(text).toContain("Pull Request is not mergeable");
    expect(text).toContain("mergeable_state=blocked");
    expect(text).toContain("#149613812389 failure（检查套件 131589619249）、#149627674597 success");
    expect(text).toContain(
      "#149613812325 cancelled（检查套件 131589618002）、#149613884844 skipped",
    );
    expect(text).toContain("eval-integrity=success");
    expect(text).not.toContain("policy");
  });

  it("GitHub 接口：合并遇到 405 时重试，四次都失败返回未合并；找运行只认同分支同提交的 ci.yml 手动触发", async () => {
    const seen = [];
    const responses = [405, 405, 200];
    const request = async (url, init) => {
      seen.push([init.method, url, init.body]);
      if (url.endsWith("/merge")) {
        const status = responses.shift() ?? 405;
        return { ok: status === 200, status, text: async () => "{}" };
      }
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            workflow_runs: [
              {
                id: 5,
                run_attempt: 1,
                head_branch: "mq/1",
                head_sha: "a".repeat(40),
                event: "workflow_dispatch",
                path: ".github/workflows/ci.yml",
                repository: { full_name: repository },
                status: "completed",
                conclusion: "success",
              },
              {
                id: 9,
                run_attempt: 1,
                head_branch: "mq/1",
                head_sha: "b".repeat(40),
                event: "workflow_dispatch",
                path: ".github/workflows/ci.yml",
                repository: { full_name: repository },
                status: "completed",
                conclusion: "success",
              },
              {
                id: 7,
                run_attempt: 2,
                head_branch: "mq/1",
                head_sha: "a".repeat(40),
                event: "workflow_dispatch",
                path: ".github/workflows/ci.yml",
                repository: { full_name: repository },
                status: "in_progress",
                conclusion: null,
              },
            ],
          }),
      };
    };
    const github = createGithub({ token: "t", repository, request, sleep: async () => {} });
    expect(await github.merge(4, "a".repeat(40))).toEqual({ merged: true });
    expect(JSON.parse(seen[0][2])).toEqual({ merge_method: "merge", sha: "a".repeat(40) });
    expect(await github.merge(4, "a".repeat(40))).toEqual({
      merged: false,
      status: 405,
      message: "",
    });
    const run = await github.findRun("mq/1", "a".repeat(40), "ci.yml");
    expect(run).toMatchObject({ id: 7, attempt: 2, status: "in_progress" });
    expect(await github.findRun("mq/1", "a".repeat(40), "deploy-rehearsal.yml")).toBeNull();
  });

  it("GitHub 接口：三项必需检查按同名最新一次判断（真跑过的优先于跳过的）；apple/iphone 按改动跳过算过，ci/required 跳过不算；eval-integrity 看提交状态", async () => {
    const sha = "a".repeat(40);
    const run = (id, name, status, conclusion) => ({
      id,
      name,
      status,
      conclusion,
      head_sha: sha,
      html_url: `run-${id}`,
    });
    const answer =
      ({ runs, statuses }) =>
      async (url) => ({
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify(url.includes("/check-runs") ? { check_runs: runs } : { statuses }),
      });
    const states = async (input) => {
      const github = createGithub({
        token: "t",
        repository,
        request: answer(input),
        sleep: async () => {},
      });
      return Object.fromEntries(
        (await github.requiredStates(sha)).map((entry) => [entry.name, entry.state]),
      );
    };
    expect(
      await states({
        runs: [
          run(1, "ci/required", "completed", "success"),
          run(2, "apple/iphone", "completed", "skipped"),
        ],
        statuses: [{ context: "eval-integrity", state: "success" }],
      }),
    ).toEqual({
      "ci/required": "success",
      "apple/iphone": "success",
      "eval-integrity": "success",
      "deploy-rehearsal/old-to-new": "success",
      "picture-words/read": "success",
      "real-iphone/build": "success",
      "phone-hand/walk": "success",
    });
    expect(
      await states({
        runs: [
          run(1, "ci/required", "completed", "failure"),
          run(9, "ci/required", "completed", "success"),
          run(2, "apple/iphone", "completed", "skipped"),
          run(8, "apple/iphone", "in_progress", null),
        ],
        statuses: [{ context: "eval-integrity", state: "pending" }],
      }),
    ).toEqual({
      "ci/required": "success",
      "apple/iphone": "pending",
      "eval-integrity": "pending",
      "deploy-rehearsal/old-to-new": "success",
      "picture-words/read": "success",
      "real-iphone/build": "success",
      "phone-hand/walk": "success",
    });
    expect(
      await states({
        runs: [
          run(1, "ci/required", "completed", "skipped"),
          run(2, "apple/iphone", "completed", "failure"),
        ],
        statuses: [{ context: "eval-integrity", state: "failure" }],
      }),
    ).toEqual({
      "ci/required": "failure",
      "apple/iphone": "failure",
      "eval-integrity": "failure",
      "deploy-rehearsal/old-to-new": "success",
      "picture-words/read": "success",
      "real-iphone/build": "success",
      "phone-hand/walk": "success",
    });
    expect(
      await states({
        runs: [
          run(1, "ci/required", "completed", "success"),
          run(155947959373, "apple/iphone", "completed", "failure"),
          run(155987238855, "apple/iphone", "completed", "skipped"),
        ],
        statuses: [{ context: "eval-integrity", state: "success" }],
      }),
    ).toMatchObject({ "apple/iphone": "failure" });
    expect(
      await states({
        runs: [
          run(1, "ci/required", "completed", "success"),
          run(156006925316, "deploy-rehearsal/old-to-new", "completed", "cancelled"),
          run(156007131643, "deploy-rehearsal/old-to-new", "completed", "skipped"),
          run(3, "apple/iphone", "completed", "success"),
          run(4, "apple/iphone", "completed", "skipped"),
        ],
        statuses: [{ context: "eval-integrity", state: "success" }],
      }),
    ).toMatchObject({ "deploy-rehearsal/old-to-new": "success", "apple/iphone": "success" });
    expect(
      await states({
        runs: [
          run(1, "ci/required", "completed", "success"),
          run(2, "apple/iphone", "completed", "skipped"),
          run(5, "apple/iphone", "completed", "cancelled"),
        ],
        statuses: [{ context: "eval-integrity", state: "success" }],
      }),
    ).toMatchObject({ "apple/iphone": "failure" });
    expect(await states({ runs: [], statuses: [] })).toEqual({
      "ci/required": "missing",
      "apple/iphone": "missing",
      "eval-integrity": "missing",
      "deploy-rehearsal/old-to-new": "success",
      "picture-words/read": "success",
      "real-iphone/build": "success",
      "phone-hand/walk": "success",
    });
    const rehearsal = async (runs) =>
      (await states({ runs, statuses: [] }))["deploy-rehearsal/old-to-new"];
    expect(await rehearsal([run(3, "deploy-rehearsal/scope", "in_progress", null)])).toBe(
      "pending",
    );
    expect(
      await rehearsal([
        run(3, "deploy-rehearsal/scope", "completed", "success"),
        run(4, "deploy-rehearsal/old-to-new", "completed", "skipped"),
      ]),
    ).toBe("success");
    expect(
      await rehearsal([
        run(3, "deploy-rehearsal/scope", "completed", "success"),
        run(4, "deploy-rehearsal/old-to-new", "in_progress", null),
      ]),
    ).toBe("pending");
    expect(
      await rehearsal([
        run(3, "deploy-rehearsal/scope", "completed", "success"),
        run(4, "deploy-rehearsal/old-to-new", "completed", "failure"),
      ]),
    ).toBe("failure");
    const pictureWords = async (state, conclusion) =>
      (await states({ runs: [run(5, "picture-words/read", state, conclusion)], statuses: [] }))[
        "picture-words/read"
      ];
    expect(await pictureWords("queued", null)).toBe("pending");
    expect(await pictureWords("completed", "failure")).toBe("failure");
    expect(await pictureWords("completed", "cancelled")).toBe("failure");
    expect(await pictureWords("completed", "success")).toBe("success");
    const realPhone = async (state, conclusion) =>
      (await states({ runs: [run(6, "real-iphone/build", state, conclusion)], statuses: [] }))[
        "real-iphone/build"
      ];
    expect(await realPhone("queued", null)).toBe("pending");
    expect(await realPhone("completed", "failure")).toBe("failure");
    expect(await realPhone("completed", "success")).toBe("success");
    const phoneHand = async (state, conclusion) =>
      (await states({ runs: [run(7, "phone-hand/walk", state, conclusion)], statuses: [] }))[
        "phone-hand/walk"
      ];
    expect(await phoneHand("queued", null)).toBe("pending");
    expect(await phoneHand("completed", "failure")).toBe("failure");
    expect(await phoneHand("completed", "success")).toBe("success");
  });

  it("队列等的必需检查和 GitHub 规则集里设为必需的是同一份名单；改到那几处代码才跑的三项由队列单独等", () => {
    const script = readFileSync(
      path.join(repositoryRoot, "scripts/delivery-mode/github-ruleset.sh"),
      "utf8",
    );
    const fast = script.slice(script.indexOf("fast)"), script.indexOf("full)"));
    const names = [...fast.matchAll(/"context": "([^"]+)"/gu)].map((match) => match[1]);
    const queueOnly = requiredContexts.filter((entry) => entry.queueOnly);
    expect(queueOnly.map((entry) => entry.name)).toEqual([
      "picture-words/read",
      "real-iphone/build",
      "phone-hand/walk",
    ]);
    expect(requiredContexts.filter((entry) => !entry.queueOnly).map((entry) => entry.name)).toEqual(
      names,
    );
  });

  it("GitHub 接口：读取遇 502 Server Error 或断网时退避重试，4xx 不重试（main 运行 47240555767 等三次）", async () => {
    const seen = [];
    const waits = [];
    let failures = 2;
    let status = 502;
    const request = async (url, init) => {
      seen.push([init.method, url.replace(/^.*\/repos\/[^/]+\/[^/]+/u, "")]);
      if (init.method === "GET" && failures > 0) {
        failures -= 1;
        if (status === "network") throw new TypeError("fetch failed");
        return {
          ok: false,
          status,
          text: async () => JSON.stringify({ message: "Server Error" }),
        };
      }
      if (init.method === "POST" && url.endsWith("/comments"))
        return { ok: false, status: 502, text: async () => "{}" };
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            jobs: [{ name: "ci/required", status: "completed", conclusion: "success" }],
          }),
      };
    };
    const github = createGithub({
      token: "t",
      repository,
      request,
      sleep: async (ms) => {
        waits.push(ms);
      },
    });
    const run = { id: 47233175850, attempt: 1 };
    expect(await github.jobConclusion(run, "ci/required")).toBe("success");
    expect(seen).toHaveLength(3);
    expect(waits).toEqual([2000, 4000]);
    failures = 1;
    status = "network";
    expect(await github.jobConclusion(run, "ci/required")).toBe("success");
    failures = 99;
    status = 502;
    seen.length = 0;
    await expect(github.jobConclusion(run, "ci/required")).rejects.toThrow(
      /^MQ_GITHUB_502 GET \/actions\/runs\/47233175850\/attempts\/1\/jobs/u,
    );
    expect(seen).toHaveLength(5);
    failures = 99;
    status = 404;
    seen.length = 0;
    await expect(github.jobConclusion(run, "ci/required")).rejects.toThrow(/^MQ_GITHUB_404/u);
    expect(seen).toHaveLength(1);
  });

  it("GitHub 接口：写操作遇 5xx 同样退避重试，4xx 不重试；推候选、合并、加标签都不会因为一次 500/504 让整次运行失败（main 运行 48584625847、48601840769）", async () => {
    const sha = "a".repeat(40);
    const writes = {
      dispatch: (github) => github.dispatch("mq/1-1", "ci.yml", { base_sha: sha }),
      cancel: (github) => github.cancel(5),
      removeLabel: (github) => github.removeLabel(7, queueLabel),
      addLabel: (github) => github.addLabel(7, failedLabel),
      comment: (github) => github.comment(7, "x"),
    };
    for (const [name, write] of Object.entries(writes)) {
      for (const failure of [500, 504, "network"]) {
        const seen = [];
        const waits = [];
        let pending = 2;
        const request = async (_url, init) => {
          seen.push(init.method);
          if (init.method !== "GET" && pending > 0) {
            pending -= 1;
            if (failure === "network") throw new TypeError("fetch failed");
            return { ok: false, status: failure, text: async () => "{}" };
          }
          return { ok: true, status: 200, text: async () => "{}" };
        };
        const github = createGithub({
          token: "t",
          repository,
          request,
          sleep: async (ms) => {
            waits.push(ms);
          },
        });
        await write(github);
        expect(waits.slice(0, 2), `${name} ${failure}`).toEqual([2000, 4000]);
        expect(
          seen.filter((method) => method !== "GET").length,
          `${name} ${failure}`,
        ).toBeGreaterThanOrEqual(3);
      }
      const seen = [];
      const github = createGithub({
        token: "t",
        repository,
        request: async (_url, init) => {
          seen.push(init.method);
          return { ok: false, status: 403, text: async () => "{}" };
        },
        sleep: async () => {},
      });
      await expect(write(github), name).rejects.toThrow(/^MQ_GITHUB_403/u);
      expect(seen, name).toHaveLength(1);
    }
  });

  it("GitHub 接口：合并请求回 500 时先看 PR 是不是已经合入，合入了就算成功，没合入再试，一直 500 才失败", async () => {
    const sha = "a".repeat(40);
    const build = ({ mergedAfter, alwaysFail }) => {
      const seen = [];
      let puts = 0;
      const request = async (_url, init) => {
        seen.push(init.method);
        if (init.method === "PUT") {
          puts += 1;
          if (alwaysFail || puts === 1) return { ok: false, status: 500, text: async () => "{}" };
          return { ok: true, status: 200, text: async () => "{}" };
        }
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ merged: mergedAfter }),
        };
      };
      return {
        seen,
        github: createGithub({ token: "t", repository, request, sleep: async () => {} }),
      };
    };
    const landed = build({ mergedAfter: true });
    expect(await landed.github.merge(4, sha)).toEqual({ merged: true });
    expect(landed.seen.filter((method) => method === "PUT")).toHaveLength(1);
    const retried = build({ mergedAfter: false });
    expect(await retried.github.merge(4, sha)).toEqual({ merged: true });
    expect(retried.seen.filter((method) => method === "PUT")).toHaveLength(2);
    const broken = build({ mergedAfter: false, alwaysFail: true });
    await expect(broken.github.merge(4, sha)).rejects.toThrow(/^MQ_GITHUB_500 PUT/u);
    expect(broken.seen.filter((method) => method === "PUT")).toHaveLength(4);
  });

  it("队列脚本里写 GitHub 的调用都走带重试的 send，只有合并请求自己处理 5xx", () => {
    const source = readFileSync(path.join(repositoryRoot, "scripts/ci/merge-queue.mjs"), "utf8");
    const direct = [...source.matchAll(/\bcall\(\s*"([A-Z]+)"/gu)].map((match) => match[1]);
    expect(direct.sort()).toEqual(["GET", "PUT"]);
  });

  it("工作流只在 main 的检出上运行队列脚本，不检出 PR 代码，不用 pull_request_target", () => {
    const text = readFileSync(".github/workflows/merge-queue.yml", "utf8");
    expect(text).not.toContain("pull_request_target");
    expect(text).not.toMatch(/head\.sha|head_ref|head\.ref|github\.event\.workflow_run\.head/u);
    expect(text).toMatch(/ref: main/u);
    expect(text).toContain("run: node scripts/ci/merge-queue.mjs");
    expect(text).toMatch(/group: merge-queue\n\s+cancel-in-progress: false/u);
  });

  it("队列跟着 CI、演练结束和每 10 分钟自动推进，用 App 令牌调用接口，好让它合并后 main 上的工作流照常触发", () => {
    const workflow = parse(readFileSync(".github/workflows/merge-queue.yml", "utf8"));
    expect(workflow.on.workflow_run).toEqual({
      workflows: ["CI", "Apple", "PR paperwork", "Deploy rehearsal", "Release package"],
      types: ["completed"],
    });
    const rehearsal = parse(readFileSync(".github/workflows/deploy-rehearsal.yml", "utf8"));
    expect(rehearsal.name).toBe("Deploy rehearsal");
    const packaging = parse(readFileSync(".github/workflows/release-package.yml", "utf8"));
    expect(packaging.name).toBe("Release package");
    expect(Object.values(packaging.jobs).map(({ name }) => name)).toEqual(["release-package"]);
    expect(Object.keys(rehearsal.on.workflow_dispatch.inputs)).toContain("old");
    expect(workflow.on.push).toEqual({ branches: ["main"] });
    expect(workflow.on.schedule).toEqual([{ cron: "*/10 * * * *" }]);
    const paperwork = parse(readFileSync(".github/workflows/pr-paperwork.yml", "utf8"));
    expect(paperwork.on.pull_request.types).toContain("labeled");
    expect(workflow.on.workflow_dispatch).toBeDefined();
    const steps = workflow.jobs.queue.steps;
    const token = steps.find((step) =>
      String(step.uses ?? "").startsWith("actions/create-github-app-token@"),
    );
    expect(token.with).toEqual({
      "client-id": expression("vars.MERGE_QUEUE_APP_CLIENT_ID"),
      "private-key": expression("secrets.MERGE_QUEUE_APP_PRIVATE_KEY"),
    });
    const advance = steps.find((step) => step.run === "node scripts/ci/merge-queue.mjs");
    expect(advance.env.HIMAWARI_CI_GITHUB_TOKEN).toBe(
      expression(`steps.${token.id}.outputs.token`),
    );
    expect(JSON.stringify(workflow)).not.toContain("github.token");
  });

  it("检出用 App 令牌：队列推候选分支和状态分支走检出时存下的凭据，默认的 GITHUB_TOKEN 永远没有 workflows 权限，候选里合出了和 main 都改过的工作流文件时推送会被 GitHub 拒绝（运行 48557511336、PR 1131）", () => {
    const workflow = parse(readFileSync(".github/workflows/merge-queue.yml", "utf8"));
    const steps = workflow.jobs.queue.steps;
    const token = steps.find((step) =>
      String(step.uses ?? "").startsWith("actions/create-github-app-token@"),
    );
    const checkout = steps.find((step) => String(step.uses ?? "").startsWith("actions/checkout@"));
    expect(checkout.with.token).toBe(expression(`steps.${token.id}.outputs.token`));
    expect(checkout.with["persist-credentials"]).not.toBe(false);
    expect(checkout.with.ref).toBe("main");
  });

  it("REVERSE: 没配 App 时队列不推进，并在运行摘要里写明缺什么", () => {
    const workflow = parse(readFileSync(".github/workflows/merge-queue.yml", "utf8"));
    const steps = workflow.jobs.queue.steps;
    const gate = steps[0];
    expect(gate.run).toContain("MQ_APP_MISSING");
    expect(gate.env).toEqual({
      MQ_APP_CLIENT_ID: expression("vars.MERGE_QUEUE_APP_CLIENT_ID"),
      MQ_APP_KEY_SET: expression("secrets.MERGE_QUEUE_APP_PRIVATE_KEY != ''"),
    });
    const retry = steps.findIndex((_, index) => isRetriedCheckout(steps, index)) + 1;
    expect(retry).toBeGreaterThan(0);
    for (const step of steps.slice(1).filter((step) => step !== steps[retry]))
      expect(step.if).toBe(expression(`steps.${gate.id}.outputs.ready == 'true'`));
  });
});
