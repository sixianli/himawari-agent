import { spawnSync } from "node:child_process";
import { appendFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { pathTableFile, rehearsalScope } from "./deploy-rehearsal-scope.mjs";
import {
  generatedCommitMessage,
  generatedCommitSubject,
  generatedFromLogs,
  loadGenerators,
} from "./generated-files.mjs";

export const queueLabel = "merge-queue";
export const failedLabel = "merge-queue-failed";
export const stateBranch = "merge-queue-state";
export const candidatePrefix = "mq/";
export const queueGateFiles = [
  ".github/workflows/merge-queue.yml",
  "scripts/ci/merge-queue.mjs",
  "scripts/ci/generated-files.mjs",
  "ci/generated-files.json",
  "ci/policy.json",
  "ci/policy.schema.json",
  "scripts/ci/check-policy.mjs",
  "scripts/ci/required.mjs",
];
export const workflowRefusal = /refusing to allow a GitHub App to create or update workflow/u;
export const batchLimit = 5;
export const runGraceMs = 15 * 60_000;
export const candidateTimeoutMs = 3 * 3600_000;
export const requiredJobName = "ci/required";
export const integrationJobPrefix = "tests / integration-";

export function candidateFailure(run, failed) {
  const lines = [`它和当前 main 合在一起后 CI 没过：${run.url}`];
  if (failed.length > 0)
    lines.push(`没过的作业：${failed.map((job) => `\`${job.name}\`（${job.url}）`).join("、")}`);
  if (failed.some((job) => job.name.startsWith(integrationJobPrefix)))
    lines.push(
      "集成测试只在合并队列候选上跑、PR 推送不跑（ADR 0353），所以这是这个 PR 第一次跑集成测试，日志在上面的作业链接里。修好后可以先在分支上手动跑一次候选那套检查（含全部集成测试）再重新排队，做法见 `.agents/instructions/delivery-mode.md` 的“按需跑集成测试”。",
    );
  return lines.join("\n");
}
export const holdLabel = "hold";
export const nudgeMarker = "<!-- merge-queue-nudge -->";
export const blockedMarker = (head) => `<!-- merge-queue-blocked:${head} -->`;
export const neverRanMarker = (head) => `<!-- merge-queue-never-ran:${head} -->`;
export const requiredContexts = [
  {
    name: requiredJobName,
    kind: "check",
    passOnSkipped: false,
    workflow: "ci.yml",
    entryJob: "security",
  },
  {
    name: "apple/iphone",
    kind: "check",
    passOnSkipped: true,
    workflow: "apple.yml",
    entryJob: "apple/changes",
  },
  { name: "eval-integrity", kind: "status", passOnSkipped: false },
  {
    name: "deploy-rehearsal/old-to-new",
    kind: "check",
    passOnSkipped: true,
    optional: true,
    workflow: "deploy-rehearsal.yml",
    entryJob: "deploy-rehearsal/scope",
  },
  {
    name: "picture-words/read",
    kind: "check",
    passOnSkipped: false,
    optional: true,
    queueOnly: true,
    workflow: "picture-words.yml",
    entryJob: "picture-words/read",
  },
  {
    name: "real-iphone/build",
    kind: "check",
    passOnSkipped: false,
    optional: true,
    queueOnly: true,
    workflow: "real-iphone-build.yml",
    entryJob: "real-iphone/build",
  },
  {
    name: "phone-hand/walk",
    kind: "check",
    passOnSkipped: false,
    optional: true,
    queueOnly: true,
    workflow: "phone-hand.yml",
    entryJob: "phone-hand/walk",
  },
];
export const undecidedLimit = 3;
export const regenerationLimit = 3;

const runOf = (check) => Number(/\/actions\/runs\/(\d+)\//u.exec(check.details_url ?? "")?.[1]);

export function draftRounds(checks) {
  const entryJobs = new Set(requiredContexts.map(({ entryJob }) => entryJob));
  return new Set(
    checks
      .filter((check) => entryJobs.has(check.name) && check.conclusion === "skipped")
      .map(runOf),
  );
}

const newestOf = (list, key) => list.reduce((a, b) => (key(b) > key(a) ? b : a));

export function hidingRound(checks, name, rounds) {
  if (rounds.length === 0) return null;
  const newest = newestOf(rounds, (round) => round.check_suite_id);
  if (newest.status !== "completed") return null;
  const seen = checks.filter((check) => check.name === name && runOf(check) === newest.id);
  if (seen.length === 0) return newest;
  const { conclusion } = newestOf(seen, (check) => check.id);
  return ["success", "skipped", "neutral"].includes(conclusion) ? null : newest;
}

export function supersededByNewerRun(check, run) {
  if (!run || run.status === "completed") return false;
  return !(
    runOf(check) === run.id &&
    Date.parse(check.completed_at) >= Date.parse(run.run_started_at ?? run.created_at)
  );
}
const candidateRounds = [
  { workflow: "ci.yml", judge: requiredJobName, inputs: (base) => ({ base_sha: base }) },
  {
    workflow: "deploy-rehearsal.yml",
    judge: "deploy-rehearsal/old-to-new",
    inputs: (base) => ({ old: base }),
    whenDeployChanges: true,
  },
  {
    workflow: "release-package.yml",
    judge: "release-package",
    inputs: () => ({}),
    whenDeployChanges: false,
  },
];
const roundsOf = ({ rehearse = false }) =>
  candidateRounds.filter(({ whenDeployChanges = rehearse }) => whenDeployChanges === rehearse);
const shaPattern = /^[a-f0-9]{40}$/u;
const botIdentity = {
  GIT_AUTHOR_NAME: "himawari-merge-queue",
  GIT_AUTHOR_EMAIL: "merge-queue@users.noreply.github.com",
  GIT_COMMITTER_NAME: "himawari-merge-queue",
  GIT_COMMITTER_EMAIL: "merge-queue@users.noreply.github.com",
};

function assert(condition, code) {
  if (!condition) throw new Error(code);
}

const isSha = (value) => typeof value === "string" && shaPattern.test(value);
const isPositive = (value) => Number.isSafeInteger(value) && value > 0;

export function emptyState() {
  return { version: 1, stopped: null, candidate: null, groups: [], undecided: 0 };
}

export function validateState(value) {
  assert(value && typeof value === "object" && value.version === 1, "MQ_STATE_VERSION");
  assert(
    value.stopped === null ||
      (typeof value.stopped?.reason === "string" && typeof value.stopped?.at === "string"),
    "MQ_STATE_STOPPED",
  );
  assert(
    Array.isArray(value.groups) &&
      value.groups.every(
        (group) => Array.isArray(group) && group.length > 0 && group.every(isPositive),
      ),
    "MQ_STATE_GROUPS",
  );
  assert(Number.isSafeInteger(value.undecided) && value.undecided >= 0, "MQ_STATE_UNDECIDED");
  const candidate = value.candidate;
  if (candidate !== null) {
    assert(
      candidate &&
        typeof candidate.branch === "string" &&
        candidate.branch.startsWith(candidatePrefix) &&
        isSha(candidate.sha) &&
        isSha(candidate.base) &&
        typeof candidate.createdAt === "string" &&
        typeof candidate.fromGroup === "boolean" &&
        ["boolean", "undefined"].includes(typeof candidate.rehearse) &&
        (candidate.runId === null || isPositive(candidate.runId)) &&
        Array.isArray(candidate.prs) &&
        candidate.prs.length > 0 &&
        candidate.prs.every((pr) => isPositive(pr.number) && isSha(pr.head) && isSha(pr.tree)),
      "MQ_STATE_CANDIDATE",
    );
  }
  return value;
}

export function touchesGateFiles(files) {
  return files.filter((file) => queueGateFiles.includes(file));
}

export function splitGroups(numbers, rest) {
  const middle = Math.ceil(numbers.length / 2);
  return [numbers.slice(0, middle), numbers.slice(middle), ...rest];
}

const GIT_NETWORK_COMMANDS = new Set(["fetch", "push", "ls-remote"]);
const GIT_UNREACHABLE = /unable to access '/u;
const GIT_RETRY_WAITS_MS = [5000, 10000, 20000];
const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

export function createRepo({ cwd, remote = "origin", env = process.env, sleep = sleepSync }) {
  const run = (args, { allowFail = false, input, dir = cwd, variables = {} } = {}) => {
    const once = () =>
      spawnSync("git", args, {
        cwd: dir,
        encoding: "utf8",
        input,
        env: { ...env, ...botIdentity, ...variables, GIT_TERMINAL_PROMPT: "0" },
        maxBuffer: 64 * 1024 * 1024,
      });
    let result = once();
    for (const ms of GIT_NETWORK_COMMANDS.has(args[0]) ? GIT_RETRY_WAITS_MS : []) {
      if (result.status === 0 || !GIT_UNREACHABLE.test(String(result.stderr))) break;
      sleep(ms);
      result = once();
    }
    if (allowFail) return result;
    if (result.status !== 0)
      throw new Error(`MQ_GIT_FAILED git ${args[0]} ${String(result.stderr).trim().slice(0, 400)}`);
    return result.stdout.trim();
  };
  const fetchRef = (source, target) => {
    run(["fetch", "--quiet", "--no-tags", remote, `+${source}:${target}`]);
    return run(["rev-parse", target]);
  };
  const mergeAsGithub = (ours, theirs) => {
    const base = run(["merge-base", ours, theirs]);
    const options = ["--write-tree", "--name-only", "--no-messages", "-z", `--merge-base=${base}`];
    const attempt = run(["merge-tree", ...options, ours, theirs], { allowFail: true });
    if (attempt.status !== 0 && attempt.status !== 1)
      throw new Error(
        `MQ_GIT_FAILED git merge-tree ${String(attempt.stderr).trim().slice(0, 400)}`,
      );
    const [tree, ...files] = attempt.stdout.split("\0").filter(Boolean);
    return attempt.status === 0 ? { tree } : { conflicts: [...new Set(files)] };
  };
  const changedFiles = (base, head) =>
    run(["diff", "--name-only", "--no-renames", "-z", `${base}...${head}`])
      .split("\0")
      .filter(Boolean);
  return {
    fetchMain: () => fetchRef("refs/heads/main", "refs/mq/main"),
    fetchPull: (number) => fetchRef(`refs/pull/${number}/head`, `refs/mq/pull/${number}`),
    deliveryMode: () => run(["show", "refs/mq/main:DELIVERY_MODE"]).trim(),
    changedFiles,
    changesDeploy: (base, head) =>
      rehearsalScope(
        changedFiles(base, head),
        JSON.parse(run(["show", `${base}:${pathTableFile}`])),
      ).run,
    mergeBase: (a, b) => run(["merge-base", a, b]),
    tree: (commit) => run(["rev-parse", `${commit}^{tree}`]),
    parents: (commit) => run(["show", "-s", "--format=%P", commit]).split(" ").filter(Boolean),
    mergeAsGithub,
    buildCandidate(base, prs) {
      let sha = base;
      const merged = [];
      const conflicts = [];
      for (const pr of prs) {
        const attempt = mergeAsGithub(sha, pr.head);
        if (attempt.conflicts) {
          conflicts.push({ number: pr.number, files: attempt.conflicts });
          continue;
        }
        const { tree } = attempt;
        const message = `merge-queue: #${pr.number} ${pr.head}`;
        sha = run(["commit-tree", tree, "-p", sha, "-p", pr.head, "-m", message]);
        merged.push({ number: pr.number, head: pr.head, tree, sha });
      }
      return { sha, merged, conflicts };
    },
    fetchCandidate: (branch) => fetchRef(`refs/heads/${branch}`, "refs/mq/candidate"),
    timesRegenerated: (base, head) =>
      run(["log", "--format=%s", `${base}..${head}`])
        .split("\n")
        .filter((subject) => subject === generatedCommitSubject).length,
    commitFiles(tested, files, parents, message) {
      const dir = mkdtempSync(path.join(tmpdir(), "mq-generated-"));
      const variables = { GIT_INDEX_FILE: path.join(dir, "index") };
      try {
        run(["read-tree", tested], { variables });
        for (const [file, content] of files) {
          const change =
            content === null
              ? ["--force-remove", "--", file]
              : [
                  "--add",
                  "--cacheinfo",
                  `100644,${run(["hash-object", "-w", "--stdin"], { input: content })},${file}`,
                ];
          run(["update-index", ...change], { variables });
        }
        const tree = run(["write-tree"], { variables });
        if (tree === run(["rev-parse", `${tested}^{tree}`])) return null;
        return run(["commit-tree", tree, ...parents.flatMap((parent) => ["-p", parent])], {
          input: message,
        });
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
    pushToPull: (sha, ref) =>
      run(["push", "--quiet", remote, `${sha}:refs/heads/${ref}`], { allowFail: true }).status ===
      0,
    candidateBranches: () =>
      run(["ls-remote", "--heads", remote, `refs/heads/${candidatePrefix}*`])
        .split("\n")
        .filter(Boolean)
        .map((line) => line.split("\t")[1].slice("refs/heads/".length)),
    pushBranch: (sha, branch) => run(["push", "--quiet", remote, `${sha}:refs/heads/${branch}`]),
    deleteBranch: (branch) =>
      run(["push", "--quiet", remote, `:refs/heads/${branch}`], { allowFail: true }),
    loadState() {
      const fetched = run(
        ["fetch", "--quiet", "--no-tags", remote, `+refs/heads/${stateBranch}:refs/mq/state`],
        { allowFail: true },
      );
      if (fetched.status !== 0) {
        assert(/couldn't find remote ref/u.test(fetched.stderr), "MQ_STATE_FETCH");
        return { state: emptyState(), parent: null };
      }
      const parent = run(["rev-parse", "refs/mq/state"]);
      const text = run(["show", "refs/mq/state:state.json"]);
      return { state: validateState(JSON.parse(text)), parent };
    },
    saveState(state, parent) {
      validateState(state);
      const blob = run(["hash-object", "-w", "--stdin"], {
        input: `${JSON.stringify(state, null, 2)}\n`,
      });
      const tree = run(["mktree"], { input: `100644 blob ${blob}\tstate.json\n` });
      const commit = run([
        "commit-tree",
        tree,
        ...(parent ? ["-p", parent] : []),
        "-m",
        "merge-queue state",
      ]);
      run(["push", "--quiet", remote, `${commit}:refs/heads/${stateBranch}`]);
      return commit;
    },
  };
}

function labelExists(body) {
  try {
    return (JSON.parse(body).errors ?? []).some((entry) => entry?.code === "already_exists");
  } catch {
    return false;
  }
}

const getAttempts = 5;
const getRetryBaseMs = 2000;

export function createGithub({ token, repository, request = fetch, sleep }) {
  assert(token, "MQ_TOKEN_REQUIRED");
  assert(/^[\w.-]+\/[\w.-]+$/u.test(repository ?? ""), "MQ_REPOSITORY_REQUIRED");
  const wait = sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const call = async (method, route, body, { allow = [] } = {}) => {
    const response = await request(`https://api.github.com/repos/${repository}${route}`, {
      method,
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${token}`,
        "X-GitHub-Api-Version": "2022-11-28",
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await response.text();
    if (allow.includes(response.status)) {
      let data = null;
      try {
        data = text ? JSON.parse(text) : null;
      } catch {
        data = { message: text.slice(0, 300) };
      }
      return { status: response.status, data };
    }
    if (!response.ok)
      throw Object.assign(
        new Error(`MQ_GITHUB_${response.status} ${method} ${route} ${text.slice(0, 300)}`),
        { status: response.status, body: text },
      );
    return { status: response.status, data: text ? JSON.parse(text) : null };
  };
  const transient = (error) => error.status === undefined || error.status >= 500;
  const retrying = async (operation) => {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await operation();
      } catch (error) {
        if (!transient(error) || attempt >= getAttempts) throw error;
        await wait(getRetryBaseMs * 2 ** (attempt - 1));
      }
    }
  };
  const get = (route) => retrying(async () => (await call("GET", route)).data);
  const text = (route) =>
    retrying(async () => {
      const response = await request(`https://api.github.com/repos/${repository}${route}`, {
        headers: { Authorization: `Bearer ${token}`, "X-GitHub-Api-Version": "2022-11-28" },
      });
      if (!response.ok)
        throw Object.assign(new Error(`MQ_GITHUB_${response.status} GET ${route}`), {
          status: response.status,
        });
      return response.text();
    });
  const send = (method, route, body, options) => retrying(() => call(method, route, body, options));
  return {
    repository,
    async listQueued() {
      const items = await get(
        `/issues?state=open&labels=${encodeURIComponent(queueLabel)}&per_page=100`,
      );
      return items.filter((item) => item.pull_request).map((item) => item.number);
    },
    pull: (number) => get(`/pulls/${number}`),
    async labeledAt(number) {
      let latest = null;
      for (let page = 1; page <= 10; page += 1) {
        const events = await get(`/issues/${number}/timeline?per_page=100&page=${page}`);
        for (const event of events)
          if (event.event === "labeled" && event.label?.name === queueLabel)
            latest = event.created_at;
        if (events.length < 100) break;
      }
      return latest;
    },
    async requiredStates(sha) {
      const data = await get(`/commits/${sha}/check-runs?per_page=100`);
      const combined = await get(`/commits/${sha}/status?per_page=100`);
      const runs = (data.check_runs ?? []).filter((run) => run.head_sha === sha);
      const drafts = draftRounds(runs);
      const deciding = new Map();
      const states = requiredContexts.map(({ name, kind, passOnSkipped, optional, entryJob }) => {
        if (kind === "status") {
          const status = (combined.statuses ?? []).find((entry) => entry.context === name);
          if (!status) return { name, state: "missing" };
          if (status.state === "success") return { name, state: "success", url: status.target_url };
          return {
            name,
            state: status.state === "pending" ? "pending" : "failure",
            url: status.target_url,
          };
        }
        const named = runs.filter((run) => run.name === name && !drafts.has(runOf(run)));
        if (named.length === 0 && optional && !runs.some((run) => run.name === entryJob))
          return { name, state: "success", note: `no ${entryJob} run on this commit` };
        if (named.length === 0)
          return { name, state: optional ? "pending" : "missing", nothingYet: true };
        const decided = named.filter(
          (run) => run.status === "completed" && !["skipped", "cancelled"].includes(run.conclusion),
        );
        const byId = (run) => run.id;
        const last = newestOf(named, byId);
        const latest =
          last.conclusion === "skipped" && decided.length > 0 ? newestOf(decided, byId) : last;
        if (latest.status !== "completed") return { name, state: "pending", url: latest.html_url };
        const passed =
          latest.conclusion === "success" || (passOnSkipped && latest.conclusion === "skipped");
        deciding.set(name, latest);
        return { name, state: passed ? "success" : "failure", url: latest.html_url };
      });
      const failing = states.some((entry) => entry.state === "failure");
      if (!failing && states.some((entry) => entry.state !== "success")) return states;
      const { workflow_runs: started = [] } = await get(
        `/actions/runs?head_sha=${sha}&event=pull_request&per_page=100`,
      );
      return states.map((entry, index) => {
        const check = deciding.get(entry.name);
        if (!check) return entry;
        const { workflow } = requiredContexts[index];
        const rounds = started.filter(
          (run) => run.path === `.github/workflows/${workflow}` && run.head_sha === sha,
        );
        const real = rounds.filter((run) => !drafts.has(run.id));
        const newest = real.length > 0 ? newestOf(real, (run) => run.id) : null;
        if (supersededByNewerRun(check, newest))
          return { name: entry.name, state: "pending", url: newest.html_url };
        const hiding = entry.state === "success" && hidingRound(runs, entry.name, rounds);
        return hiding
          ? { name: entry.name, state: "failure", url: hiding.html_url, hidden: true }
          : entry;
      });
    },
    async neverRan(sha, waiting) {
      const unseen = waiting.filter((entry) => entry.nothingYet).map((entry) => entry.name);
      if (unseen.length === 0) return [];
      const { workflow_runs: started = [] } = await get(
        `/actions/runs?head_sha=${sha}&event=pull_request&per_page=100`,
      );
      const underWay = new Set(
        started
          .filter((run) => run.head_sha === sha && run.status !== "completed")
          .map((run) => run.path),
      );
      return requiredContexts
        .filter(
          ({ name, workflow }) =>
            unseen.includes(name) && !underWay.has(`.github/workflows/${workflow}`),
        )
        .map(({ name }) => name);
    },
    async listOpenPulls() {
      const pulls = [];
      for (let page = 1; page <= 5; page += 1) {
        const batch = await get(`/pulls?state=open&base=main&per_page=100&page=${page}`);
        pulls.push(...batch);
        if (batch.length < 100) break;
      }
      return pulls;
    },
    async hasComment(number, marker) {
      for (let page = 1; page <= 10; page += 1) {
        const comments = await get(`/issues/${number}/comments?per_page=100&page=${page}`);
        if (comments.some((comment) => String(comment.body ?? "").includes(marker))) return true;
        if (comments.length < 100) break;
      }
      return false;
    },
    async dispatch(branch, workflow, inputs) {
      await send("POST", `/actions/workflows/${workflow}/dispatches`, { ref: branch, inputs });
    },
    async findRun(branch, sha, workflow) {
      const data = await get(
        `/actions/workflows/${workflow}/runs?event=workflow_dispatch&branch=${encodeURIComponent(branch)}&per_page=20`,
      );
      const runs = (data.workflow_runs ?? []).filter(
        (run) =>
          run.head_branch === branch &&
          run.head_sha === sha &&
          run.event === "workflow_dispatch" &&
          run.path === `.github/workflows/${workflow}` &&
          run.repository?.full_name === repository,
      );
      if (runs.length === 0) return null;
      const run = runs.reduce((a, b) => (b.id > a.id ? b : a));
      return {
        id: run.id,
        attempt: run.run_attempt,
        status: run.status,
        conclusion: run.conclusion,
        url: run.html_url,
      };
    },
    async jobConclusion(run, name) {
      const data = await get(`/actions/runs/${run.id}/attempts/${run.attempt}/jobs?per_page=100`);
      const jobs = (data.jobs ?? []).filter((job) => job.name === name);
      return jobs.length === 1 && jobs[0].status === "completed" ? jobs[0].conclusion : null;
    },
    async failedJobs(run) {
      const data = await get(`/actions/runs/${run.id}/attempts/${run.attempt}/jobs?per_page=100`);
      return (data.jobs ?? [])
        .filter((job) => job.conclusion === "failure" && job.name !== requiredJobName)
        .map((job) => ({ name: job.name, url: job.html_url }));
    },
    async failedLogs(run) {
      const data = await get(`/actions/runs/${run.id}/attempts/${run.attempt}/jobs?per_page=100`);
      return Promise.all(
        (data.jobs ?? [])
          .filter((job) => job.conclusion === "failure" && job.name !== requiredJobName)
          .map((job) => text(`/actions/jobs/${job.id}/logs`)),
      );
    },
    async refusalEvidence(number, head) {
      const pull = await get(`/pulls/${number}`);
      const names = requiredContexts.filter((entry) => entry.kind !== "status").map((e) => e.name);
      const runs = [];
      for (let page = 1; page <= 5; page += 1) {
        const data = await get(`/commits/${head}/check-runs?per_page=100&page=${page}`);
        const batch = data.check_runs ?? [];
        runs.push(
          ...batch
            .filter((run) => run.head_sha === head && names.includes(run.name))
            .map((run) => ({
              name: run.name,
              id: run.id,
              status: run.status,
              conclusion: run.conclusion,
              startedAt: run.started_at,
              completedAt: run.completed_at,
              suite: run.check_suite?.id ?? null,
              url: run.html_url,
            })),
        );
        if (batch.length < 100) break;
      }
      const combined = await get(`/commits/${head}/status?per_page=100`);
      return {
        mergeableState: pull.mergeable_state ?? null,
        mergeable: pull.mergeable ?? null,
        runs,
        statuses: (combined.statuses ?? []).map((entry) => ({
          context: entry.context,
          state: entry.state,
        })),
      };
    },
    async updateBranch(number, head) {
      const { status, data } = await send(
        "PUT",
        `/pulls/${number}/update-branch`,
        { expected_head_sha: head },
        { allow: [403, 422] },
      );
      return { updated: status === 202, message: data?.message ?? "" };
    },
    cancel: (runId) => send("POST", `/actions/runs/${runId}/cancel`, undefined, { allow: [409] }),
    async merge(number, sha) {
      for (let attempt = 1; ; attempt += 1) {
        let result;
        try {
          result = await call(
            "PUT",
            `/pulls/${number}/merge`,
            { merge_method: "merge", sha },
            { allow: [405, 409] },
          );
        } catch (error) {
          if (!transient(error)) throw error;
          if ((await get(`/pulls/${number}`)).merged) return { merged: true };
          if (attempt >= 4) throw error;
          await wait(5000 * attempt);
          continue;
        }
        if (result.status === 200) return { merged: true };
        if (attempt >= 4)
          return { merged: false, status: result.status, message: result.data?.message ?? "" };
        await wait(5000 * attempt);
      }
    },
    removeLabel: (number, label) =>
      send("DELETE", `/issues/${number}/labels/${encodeURIComponent(label)}`, undefined, {
        allow: [404],
      }),
    async addLabel(number, label) {
      try {
        await send("POST", "/labels", { name: label, color: "b60205" });
      } catch (error) {
        if (!(error.status === 422 && labelExists(error.body))) throw error;
      }
      await send("POST", `/issues/${number}/labels`, { labels: [label] });
    },
    comment: (number, body) => send("POST", `/issues/${number}/comments`, { body }),
  };
}

function livePrProblem(pr, repository, head) {
  if (pr.state !== "open") return "closed";
  if (pr.base?.ref !== "main" || pr.base?.repo?.full_name !== repository) return "base";
  if (pr.head?.repo?.full_name !== repository) return "fork";
  if (head && pr.head?.sha !== head) return "head-moved";
  if (!(pr.labels ?? []).some((label) => label.name === queueLabel)) return "unlabeled";
  return null;
}

const describeConflict = (files) =>
  `和它有冲突的文件：${files.slice(0, 10).join("、")}${files.length > 10 ? ` 等 ${files.length} 个` : ""}。请把最新 main 合进来、解决冲突后再加标签。本机合并看不出冲突也要合这一次：两边有几个共同起点时，GitHub 只从其中一个算，本机的 git 会把几个都算上；合过最新 main 就只剩一个，两边算出来一样`;

export function blockingChecks(states) {
  return states.filter((entry) => entry.state !== "success");
}

export const describeChecks = (states) =>
  states.map((entry) => `${entry.name}=${entry.state}`).join(",");

const withHiddenRound = (entry) =>
  entry.hidden
    ? {
        ...entry,
        url: `${entry.url}；真正那一轮已经过了，但 GitHub 只认同一个提交上最晚建的那一轮，而那一轮里这一项是红的，或者根本没有，多半是草稿那一轮。放进候选跑完也会被 GitHub 拒绝合并，在这个提交上重跑或手动触发都没有用。合一次最新 main 再推，换一个提交就好`,
      }
    : entry;

export function describeRefusal({ status, message }, evidence) {
  const lines = [`GitHub 回的原话（HTTP ${status}）：${message || "（没有内容）"}`];
  lines.push(
    `GitHub 眼里这个 PR 的状态：mergeable_state=${evidence.mergeableState}，mergeable=${evidence.mergeable}`,
  );
  const byName = new Map();
  for (const run of evidence.runs) byName.set(run.name, [...(byName.get(run.name) ?? []), run]);
  for (const { name } of requiredContexts) {
    const runs = (byName.get(name) ?? []).sort((a, b) => a.id - b.id);
    if (runs.length > 0)
      lines.push(
        `\`${name}\` 在这个提交上的全部记录（按编号从旧到新）：${runs
          .map((run) => `#${run.id} ${run.conclusion ?? run.status}（检查套件 ${run.suite}）`)
          .join("、")}`,
      );
  }
  if (evidence.statuses.length > 0)
    lines.push(
      `提交状态：${evidence.statuses.map((entry) => `${entry.context}=${entry.state}`).join("、")}`,
    );
  return lines.join("\n");
}

export async function processQueue({
  github,
  repo,
  runTag,
  resume = false,
  generators = loadGenerators(),
  now = () => Date.now(),
  log = () => {},
}) {
  const loaded = repo.loadState();
  const original = JSON.stringify(loaded.state);
  let state = loaded.state;
  const at = () => new Date(now()).toISOString();
  const handedBack = new Set();

  const eject = async (number, reason) => {
    log(`MQ_EJECT #${number} ${reason.split("\n")[0]}`);
    await github.removeLabel(number, queueLabel);
    await github.addLabel(number, failedLabel);
    await github.comment(
      number,
      `合并队列把这个 PR 移出了队列：${reason}\n\n修好后重新加 \`${queueLabel}\` 标签即可重新排队。`,
    );
  };
  const drop = (reason) => {
    log(`MQ_DROP ${state.candidate.branch} ${reason}`);
    repo.deleteBranch(state.candidate.branch);
    state = { ...state, candidate: null };
  };
  const stop = (reason) => {
    log(`MQ_STOP ${reason}`);
    if (state.candidate) repo.deleteBranch(state.candidate.branch);
    state = { ...state, stopped: { reason, at: at() } };
  };
  const undecidedDrop = (reason) => {
    const undecided = state.undecided + 1;
    drop(reason);
    state = { ...state, undecided };
    if (undecided >= undecidedLimit)
      stop(
        `候选的 CI 连续 ${undecided} 次没有给出成功或失败的结论（最近一次：${reason}），像是 CI 本身出了问题`,
      );
  };
  const remainingGroups = (candidate) =>
    candidate.fromGroup ? state.groups.slice(1) : state.groups;

  const pullChangedSince = async (candidate) => {
    for (const pr of candidate.prs) {
      const live = await github.pull(pr.number);
      const problem = livePrProblem(live, github.repository, pr.head) ?? (live.draft && "draft");
      if (problem) return `pr-${problem} #${pr.number}`;
    }
    return null;
  };

  const mergeCandidate = async (candidate, run, main) => {
    if (main !== candidate.base) return drop("main-moved");
    const changed = await pullChangedSince(candidate);
    if (changed) return drop(changed);
    for (const pr of candidate.prs) {
      const waiting = blockingChecks(await github.requiredStates(pr.head));
      if (waiting.length > 0)
        return drop(`checks-not-green #${pr.number} ${describeChecks(waiting)}`);
    }
    let expected = candidate.base;
    const merged = [];
    for (const pr of candidate.prs) {
      const current = repo.fetchMain();
      if (current !== expected) return drop(`main-moved-during-merge after ${merged.join(",")}`);
      const result = await github.merge(pr.number, pr.head);
      if (!result.merged) {
        const message = String(result.message ?? "")
          .replace(/\s+/gu, " ")
          .slice(0, 300);
        log(`MQ_MERGE_REFUSED #${pr.number} status=${result.status} message=${message}`);
        if (result.status === 405) {
          const evidence = await github.refusalEvidence(pr.number, pr.head);
          await eject(
            pr.number,
            `GitHub 在候选的 CI 通过后仍拒绝合并这个 PR，队列不会再自己重试（重试只会再被拒一次）。\n\n${describeRefusal(result, evidence)}`,
          );
        }
        return drop(`merge-refused #${pr.number} status=${result.status} message=${message}`);
      }
      const after = repo.fetchMain();
      const parents = repo.parents(after);
      if (
        parents.length !== 2 ||
        parents[0] !== expected ||
        parents[1] !== pr.head ||
        repo.tree(after) !== pr.tree
      ) {
        stop(`main ${after} 和候选 ${candidate.sha} 里 #${pr.number} 合入后的树不一致`);
        await github.comment(
          pr.number,
          `合并队列已合入这个 PR，但 main ${after} 的内容和CI 测过的候选不一致，队列已停下，等人工检查。CI：${run.url}`,
        );
        state = { ...state, candidate: null };
        return;
      }
      merged.push(pr.number);
      log(`MQ_MERGED #${pr.number} main=${after}`);
      await github.removeLabel(pr.number, queueLabel);
      await github.comment(
        pr.number,
        `合并队列已合入 main（${after}）。这次合入的内容和CI 测过的候选 ${candidate.sha} 一致：${run.url}`,
      );
      expected = after;
    }
    repo.deleteBranch(candidate.branch);
    state = { ...state, candidate: null, groups: remainingGroups(candidate) };
  };

  const regeneratedFiles = async (run) => {
    try {
      return generatedFromLogs(await github.failedLogs(run), generators);
    } catch (error) {
      if (!String(error?.message).startsWith("GENERATED_FILES_")) throw error;
      log(`MQ_GENERATED_REFUSED ${error.message}`);
      return new Map();
    }
  };

  const regenerate = async (candidate, run) => {
    if (candidate.prs.length > 1) return false;
    const [pr] = candidate.prs;
    const files = await regeneratedFiles(run);
    if (files.size === 0) return false;
    const live = await github.pull(pr.number);
    if (livePrProblem(live, github.repository, pr.head)) return false;
    if (repo.timesRegenerated(candidate.base, repo.fetchPull(pr.number)) >= regenerationLimit)
      return false;
    if (repo.fetchCandidate(candidate.branch) !== candidate.sha) return false;
    const sha = repo.commitFiles(
      candidate.sha,
      files,
      [pr.head, candidate.base],
      generatedCommitMessage(files),
    );
    if (!sha || !repo.pushToPull(sha, live.head.ref)) return false;
    handedBack.add(pr.number);
    repo.deleteBranch(candidate.branch);
    state = { ...state, candidate: null, groups: remainingGroups(candidate) };
    log(`MQ_GENERATED #${pr.number} ${sha} files=${[...files.keys()].join(",")}`);
    await github.comment(
      pr.number,
      `和最新 main 合在一起以后，这几个自动生成的文件过期了：${[...files.keys()].map((file) => `\`${file}\``).join("、")}。合并队列已经把最新 main 合进来、换成重新生成的内容，推到了这个分支（${sha}）。不用做什么：它的检查通过后会自动再排队。要接着改这个分支，先把它拉下来。`,
    );
    return true;
  };

  const failCandidate = async (candidate, run) => {
    repo.deleteBranch(candidate.branch);
    const rest = remainingGroups(candidate);
    if (candidate.prs.length === 1) {
      await eject(candidate.prs[0].number, candidateFailure(run, await github.failedJobs(run)));
      state = { ...state, candidate: null, groups: rest };
      return;
    }
    const numbers = candidate.prs.map((pr) => pr.number);
    log(`MQ_SPLIT ${numbers.join(",")}`);
    state = { ...state, candidate: null, groups: splitGroups(numbers, rest) };
  };

  const advance = async () => {
    const candidate = state.candidate;
    const main = repo.fetchMain();
    const runs = [];
    for (const { workflow } of roundsOf(candidate))
      runs.push(await github.findRun(candidate.branch, candidate.sha, workflow));
    if (runs.includes(null)) {
      if (now() - Date.parse(candidate.createdAt) > runGraceMs) undecidedDrop("run-missing");
      else log(`MQ_WAIT_RUN ${candidate.branch}`);
      return;
    }
    const [ci] = runs;
    state = { ...state, candidate: { ...candidate, runId: ci.id } };
    const running = runs.filter((run) => run.status !== "completed");
    const stopRunning = async () => {
      for (const run of running) await github.cancel(run.id);
    };
    const judged = [];
    for (const [index, { judge }] of roundsOf(candidate).entries()) {
      const run = runs[index];
      if (!running.includes(run))
        judged.push({ run, verdict: await github.jobConclusion(run, judge) });
    }
    const ended = (conclusion) =>
      judged.filter(({ run, verdict }) => run.conclusion === conclusion && verdict === conclusion);
    const [failed] = ended("failure");
    if (failed) {
      await stopRunning();
      state = { ...state, undecided: 0 };
      if (failed.run === ci && main === candidate.base && (await regenerate(state.candidate, ci)))
        return;
      return failCandidate(state.candidate, failed.run);
    }
    if (running.length > 0) {
      const urls = running.map((run) => run.url).join(" ");
      const outdated = main === candidate.base ? await pullChangedSince(candidate) : "main-moved";
      if (outdated) {
        await stopRunning();
        return drop(outdated);
      }
      if (now() - Date.parse(candidate.createdAt) > candidateTimeoutMs) {
        await stopRunning();
        return undecidedDrop(`timeout ${urls}`);
      }
      if (candidate.prs.length > 1) {
        for (const run of running) {
          const failedJobs = await github.failedJobs(run);
          if (failedJobs.length === 0) continue;
          log(`MQ_FAILED_EARLY ${run.url} ${failedJobs.map((job) => job.name).join(",")}`);
          await stopRunning();
          state = { ...state, undecided: 0 };
          return failCandidate(state.candidate, run);
        }
      }
      log(`MQ_WAIT_RUN ${candidate.branch} ${urls}`);
      return;
    }
    const passed = ended("success");
    const unclear = judged.find((round) => !passed.includes(round));
    if (unclear)
      return undecidedDrop(
        `ci-not-judged run=${unclear.run.conclusion} required=${unclear.verdict} ${unclear.run.url}`,
      );
    state = { ...state, undecided: 0 };
    return mergeCandidate(state.candidate, ci, main);
  };

  const startOverWhatNeverRan = async (pr, waiting) => {
    const { number } = pr;
    const head = pr.head.sha;
    if (!(now() - Date.parse(pr.updated_at) > runGraceMs)) return;
    if (await github.hasComment(number, neverRanMarker(head))) return;
    const names = (await github.neverRan(head, waiting)).map((name) => `\`${name}\``);
    if (names.length === 0) return;
    const [before] = repo.parents(head);
    const triedBefore = before && (await github.hasComment(number, neverRanMarker(before)));
    const { updated, message } = triedBefore
      ? { updated: false, message: "上一个提交已经补过一次，还是没有跑" }
      : await github.updateBranch(number, head);
    log(`MQ_NEVER_RAN #${number} ${names.join(",")} updated=${updated} ${message}`);
    const missing = `合并队列在等 ${names.join("、")}，可是最新提交 ${head} 上它们没有真正跑过，也没有正在跑的。常见原因是标成准备合并和推送挨得太近，GitHub 把这次推送当草稿处理，整轮都跳过了。`;
    const outcome = updated
      ? "队列已经把最新 main 合进这个分支，换了一个提交让检查重新开始，不用做什么，过了会自动排队。要接着改这个分支，先把它拉下来。"
      : `队列没能自己补跑（${message.slice(0, 200)}），它会一直等下去，要有人处理：把最新 main 合进来再推一次；main 已经是最新的，就先转回草稿、再标成准备合并。`;
    await github.comment(number, `${neverRanMarker(head)}\n${missing}${outcome}`);
  };

  const readiness = async (number, main) => {
    const pr = await github.pull(number);
    const problem = livePrProblem(pr, github.repository);
    if (problem === "closed" || problem === "unlabeled") return { skip: true };
    if (!problem && pr.draft) return { skip: true };
    if (problem) return { eject: `PR 状态不满足排队条件（${problem}）` };
    const head = repo.fetchPull(number);
    if (head !== pr.head.sha) return { skip: true };
    const { conflicts } = repo.mergeAsGithub(main, head);
    if (conflicts) return { eject: `它和 main 有冲突。${describeConflict(conflicts)}。` };
    const changed = repo.changedFiles(main, head);
    const waiting = blockingChecks(await github.requiredStates(head));
    if (waiting.length > 0) {
      log(`MQ_WAIT_CHECKS #${number} ${describeChecks(waiting)}`);
      const failing = waiting.filter((entry) => entry.state === "failure").map(withHiddenRound);
      if (failing.length > 0 && !(await github.hasComment(number, blockedMarker(head)))) {
        await github.comment(
          number,
          `${blockedMarker(head)}\n合并队列在等这个提交上的 ${failing.map((entry) => `\`${entry.name}\`（${entry.url}）`).join("、")}，但它们的结果是失败，队列在它们变成功之前不会往下走。\`apple/iphone\` 因为 Mac 机器容量不够、排队超时被取消的，系统会自动重跑，不用处理；测试真的失败，请修好后重新推送；\`eval-integrity\` 红了先看 PR 里评测保护那条评论：说评测改松了就照理由改，说要 Andy 同意就把链接发给协调者。这条提示每个提交只发一次。`,
        );
      }
      await startOverWhatNeverRan(pr, waiting);
      return { skip: true };
    }
    return { ready: { number, head }, solo: touchesGateFiles(changed).length > 0 };
  };

  const start = async () => {
    const main = repo.fetchMain();
    const queued = (await github.listQueued()).filter((number) => !handedBack.has(number));
    const queuedSet = new Set(queued);
    const groups = state.groups
      .map((group) => group.filter((n) => queuedSet.has(n)))
      .filter((g) => g.length);
    state = { ...state, groups };
    let order;
    let fromGroup = false;
    if (groups.length > 0) {
      order = groups[0];
      fromGroup = true;
    } else {
      const stamped = [];
      for (const number of queued)
        stamped.push({ number, at: (await github.labeledAt(number)) ?? "" });
      stamped.sort((a, b) => a.at.localeCompare(b.at) || a.number - b.number);
      order = stamped.map((entry) => entry.number);
    }
    const ready = [];
    for (const number of order) {
      if (ready.length >= batchLimit) break;
      const verdict = await readiness(number, main);
      if (verdict.eject) await eject(number, verdict.eject);
      if (verdict.ready) {
        if (verdict.solo && ready.length > 0) break;
        ready.push(verdict.ready);
        if (verdict.solo) break;
      }
      if (verdict.halt) return;
    }
    if (ready.length === 0) {
      if (fromGroup) state = { ...state, groups: groups.slice(1) };
      log("MQ_IDLE");
      return;
    }
    const built = repo.buildCandidate(main, ready);
    for (const { number, files } of built.conflicts)
      await eject(
        number,
        `它和队列里排在它前面的 PR 有冲突，等那几个合入 main 以后再处理。${describeConflict(files)}。`,
      );
    if (built.merged.length === 0) {
      if (fromGroup) state = { ...state, groups: groups.slice(1) };
      return;
    }
    for (const orphan of repo.candidateBranches()) {
      log(`MQ_ORPHAN ${orphan}`);
      repo.deleteBranch(orphan);
    }
    const branch = `${candidatePrefix}${runTag}`;
    try {
      repo.pushBranch(built.sha, branch);
    } catch (error) {
      if (!workflowRefusal.test(String(error?.message ?? error))) throw error;
      const refused = built.merged
        .map((pr) => ({
          number: pr.number,
          files: repo
            .changedFiles(main, pr.head)
            .filter((file) => file.startsWith(".github/workflows/")),
        }))
        .filter((entry) => entry.files.length > 0);
      if (refused.length === 0) throw error;
      for (const { number, files } of refused)
        await eject(
          number,
          `GitHub 拒绝了带它的候选分支（${files.slice(0, 5).join("、")}）：推送用的令牌没有 \`workflows\` 权限（日志：refusing to allow a GitHub App to create or update workflow）。队列的检出必须用合并队列 App 的令牌（.github/workflows/merge-queue.yml 里 checkout 的 token），App 要有 Workflows 读写权限；请把最新 main 合进来后重新加 \`${queueLabel}\` 标签，仍被拒就找 CI 线程。`,
        );
      return;
    }
    const rehearse = repo.changesDeploy(main, built.sha);
    for (const { workflow, inputs } of roundsOf({ rehearse }))
      await github.dispatch(branch, workflow, inputs(main));
    state = {
      ...state,
      candidate: {
        branch,
        sha: built.sha,
        base: main,
        prs: built.merged.map(({ number, head, tree }) => ({ number, head, tree })),
        createdAt: at(),
        runId: null,
        fromGroup,
        rehearse,
      },
    };
    log(`MQ_CANDIDATE ${branch} ${built.sha} prs=${built.merged.map((pr) => pr.number).join(",")}`);
  };

  const nudgeUndeclared = async () => {
    for (const pr of await github.listOpenPulls()) {
      if (pr.draft || pr.base?.ref !== "main" || pr.head?.repo?.full_name !== github.repository)
        continue;
      const names = (pr.labels ?? []).map((label) => label.name);
      if (names.some((name) => [queueLabel, holdLabel, failedLabel].includes(name))) continue;
      if (blockingChecks(await github.requiredStates(pr.head.sha)).length > 0) continue;
      if (await github.hasComment(pr.number, nudgeMarker)) continue;
      await github.comment(
        pr.number,
        `${nudgeMarker}\n这个 PR 的 ${requiredContexts.map((entry) => `\`${entry.name}\``).join("、")} 都已通过，但它没有声明进合并队列，所以不会自动合并。要合并请加 \`${queueLabel}\` 标签（队列会在最新 main 上重测后合入）；要等人先看请加 \`${holdLabel}\` 标签。这条提醒只发一次。`,
      );
      log(`MQ_NUDGE #${pr.number}`);
    }
  };

  if (state.stopped && resume) {
    log(`MQ_RESUMED ${state.stopped.reason}`);
    state = { ...state, stopped: null, undecided: 0 };
  }
  if (state.stopped) {
    log(`MQ_STOPPED ${state.stopped.reason}`);
    return state;
  }
  repo.fetchMain();
  const mode = repo.deliveryMode();
  if (mode !== "fast") {
    log(`MQ_MODE_UNSUPPORTED ${mode}`);
    return state;
  }
  if (state.candidate) await advance();
  if (!state.candidate && !state.stopped) await start();
  if (!state.stopped)
    try {
      await nudgeUndeclared();
    } catch (error) {
      log(`MQ_NUDGE_FAILED ${String(error.message).slice(0, 200)}`);
    }
  if (JSON.stringify(state) !== original) repo.saveState(state, loaded.parent);
  return state;
}

export async function main({ env = process.env, cwd = process.cwd() } = {}) {
  assert(env.GITHUB_ACTIONS === "true", "MQ_ACTIONS_REQUIRED");
  assert(
    /^\d+$/u.test(env.GITHUB_RUN_ID ?? "") && /^\d+$/u.test(env.GITHUB_RUN_ATTEMPT ?? ""),
    "MQ_RUN_ID",
  );
  const repo = createRepo({ cwd, env });
  const github = createGithub({
    token: env.HIMAWARI_CI_GITHUB_TOKEN,
    repository: env.GITHUB_REPOSITORY,
  });
  const lines = [];
  const state = await processQueue({
    github,
    repo,
    runTag: `${env.GITHUB_RUN_ID}-${env.GITHUB_RUN_ATTEMPT}`,
    resume: env.GITHUB_EVENT_NAME === "workflow_dispatch" && env.MQ_RESUME === "true",
    log: (line) => {
      lines.push(line);
      process.stdout.write(`${line}\n`);
    },
  });
  if (env.GITHUB_STEP_SUMMARY)
    appendFileSync(
      env.GITHUB_STEP_SUMMARY,
      [
        "### 合并队列",
        "",
        ...lines.map((line) => `- \`${line.replace(/`/gu, "'")}\``),
        "",
        `候选：${state.candidate?.branch ?? "无"}；待测分组：${JSON.stringify(state.groups)}；停止：${state.stopped?.reason ?? "否"}`,
        "",
      ].join("\n"),
    );
  return state;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((error) => {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  });
}
