import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import {
  amendedMessage,
  checkIncidentGates,
  INCIDENT_ID,
  REPEAT_LIMIT,
  readAmendments,
  readIncidentsAt,
} from "./check-incident-gates.mjs";
import { githubReader } from "./github-reader.mjs";
import { pullRequestBase } from "./pull-request-base.mjs";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const RUN_RULE_FILE = "scripts/check-incident-runs.mjs";
export const SUITE_WORKFLOW = ".github/workflows/main-iphone.yml";
export const SUITE_STATE_BRANCH = "main-iphone-state";
export const RUN_RULE_MARK = "INCIDENT_RUNS_UNCLAIMED";
const PAGE_SIZE = 100;
const CLAIM_LINE = /^Incident-run:[ \t]*(.*?)[ \t]*$/gm;
const RUN_ID = /^\d+$/;
const REPOSITORY_TOKEN =
  /(?<![A-Za-z0-9_./-])((?:\.?[A-Za-z0-9_-][A-Za-z0-9_.-]*\/)+[A-Za-z0-9_.-]+)/g;

function git(root, args) {
  return execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 256 * 1024 * 1024,
  });
}

export function readRunClaims(message) {
  const claims = [];
  const invalid = [];
  for (const match of message.matchAll(CLAIM_LINE)) {
    const words = match[1].split(/[\s,]+/).filter(Boolean);
    const incident = words.at(-1);
    const runs = words.slice(0, -1);
    if (
      !INCIDENT_ID.test(incident ?? "") ||
      runs.length === 0 ||
      !runs.every((run) => RUN_ID.test(run))
    )
      invalid.push(match[1]);
    else for (const run of runs) claims.push({ run, incident });
  }
  return { claims, invalid };
}

export function readHistory(root) {
  if (git(root, ["rev-parse", "--is-shallow-repository"]).trim() === "true")
    throw new Error(
      "INCIDENT_HISTORY_SHALLOW the clone is shallow, so claims cannot be read; run git fetch --unshallow origin",
    );
  const activation = git(root, [
    "log",
    "--reverse",
    "--format=%H %cI",
    "-S",
    RUN_RULE_MARK,
    "HEAD",
    "--",
    RUN_RULE_FILE,
  ])
    .split("\n")
    .filter(Boolean)[0];
  const since = activation ? activation.split(" ")[1] : "";
  const tips = ["HEAD"];
  try {
    git(root, ["rev-parse", "--verify", "--quiet", "refs/remotes/origin/main"]);
    tips.push("refs/remotes/origin/main");
  } catch {}
  const log = git(root, ["log", "--format=%H%x00%B%x1e", ...tips]);
  const records = log
    .split("\x1e")
    .map((record) => record.replace(/^\n/, "").split("\0"))
    .filter(([sha, message]) => sha && message !== undefined);
  const amended = new Map();
  for (const [, message] of records)
    for (const { target, line } of readAmendments(message).amendments) {
      const matches = records.filter(([candidate]) => candidate.startsWith(target));
      if (matches.length === 1)
        amended.set(matches[0][0], [...(amended.get(matches[0][0]) ?? []), line]);
    }
  const claims = new Map();
  const errors = [];
  for (const [sha, original] of records) {
    const message = amendedMessage(original, amended.get(sha) ?? []);
    const found = readRunClaims(message);
    for (const value of found.invalid)
      errors.push(`INCIDENT_RUN_CLAIM_INVALID ${sha.slice(0, 12)} ${value}`);
    for (const claim of found.claims) claims.set(claim.run, claim.incident);
  }
  return { since, claims, errors };
}

export const RETRY_DELAYS_MS = [1000, 2000, 4000, 8000, 15_000, 30_000, 60_000];

function retryDelays() {
  const configured = process.env.INCIDENT_RUNS_RETRY_DELAYS_MS;
  if (configured === undefined || configured === "") return RETRY_DELAYS_MS;
  return configured.split(",").map((value) => Number.parseInt(value, 10));
}

export const getJson = (api, token, route, delays = retryDelays()) =>
  githubReader({ api, tokens: [token], code: "INCIDENT_RUNS", networkWaits: delays })(route);

export async function failedRuns({ api, token, repository, since }) {
  const repo = await getJson(api, token, `/repos/${repository}`);
  const branch = repo.default_branch;
  const runs = [];
  for (let page = 1; ; page += 1) {
    const query = new URLSearchParams({
      branch,
      status: "failure",
      created: `>=${since}`,
      per_page: String(PAGE_SIZE),
      page: String(page),
    });
    const body = await getJson(api, token, `/repos/${repository}/actions/runs?${query}`);
    const pageRuns = body.workflow_runs ?? [];
    for (const run of pageRuns)
      if (
        run.conclusion === "failure" &&
        run.event !== "pull_request" &&
        run.head_branch === branch
      )
        runs.push({ id: String(run.id), workflow: run.name, path: run.path, url: run.html_url });
    if (pageRuns.length < PAGE_SIZE) break;
  }
  return runs;
}

export const EXAM_NOT_TAKEN = "EVAL_QUOTA_KEPT_FOR_PRODUCTION";
export const NOT_ACQUIRED = "was not acquired by Runner";

export function isCapacityCancel(jobs) {
  const bad = jobs.filter((job) => !["success", "skipped"].includes(job.conclusion));
  return (
    bad.length > 0 &&
    bad.every(
      (job) =>
        job.conclusion === "cancelled" &&
        job.annotations.some((annotation) => annotation.message.includes(NOT_ACQUIRED)),
    )
  );
}

export function isExamNotTaken(jobs) {
  const bad = jobs.filter((job) => !["success", "skipped"].includes(job.conclusion));
  return (
    bad.length > 0 &&
    bad.every(
      (job) =>
        job.conclusion === "failure" &&
        job.annotations.some((annotation) => annotation.message.includes(EXAM_NOT_TAKEN)),
    )
  );
}

export async function whyNotCounted({ api, token, repository, run }) {
  const { jobs } = await getJson(api, token, `/repos/${repository}/actions/runs/${run.id}/jobs`);
  const bad = jobs.filter((job) => !["success", "skipped"].includes(job.conclusion));
  const [{ conclusion } = {}] = bad;
  if (
    !["cancelled", "failure"].includes(conclusion) ||
    bad.some((job) => job.conclusion !== conclusion)
  )
    return undefined;
  const detailed = [];
  for (const job of bad) {
    const annotations = await getJson(
      api,
      token,
      `/repos/${repository}/check-runs/${job.id}/annotations`,
    );
    detailed.push({
      conclusion: job.conclusion,
      annotations: annotations.map((annotation) => ({ message: annotation.message ?? "" })),
    });
  }
  if (isCapacityCancel(detailed)) return "capacity";
  return isExamNotTaken(detailed) ? "exam-not-taken" : undefined;
}

export async function withoutCapacityCancels({
  api,
  token,
  repository,
  runs,
  claims,
  matters = () => true,
}) {
  const kept = [];
  const dropped = [];
  const notTaken = [];
  for (const run of runs) {
    if (claims.has(run.id) || !matters(run)) {
      kept.push(run);
      continue;
    }
    const why = await whyNotCounted({ api, token, repository, run });
    const pile = { capacity: dropped, "exam-not-taken": notTaken }[why] ?? kept;
    pile.push(run);
  }
  return { kept, dropped, notTaken };
}

export async function runsHandledByProgram({ api, token, repository, runs }) {
  if (!runs.some((run) => run.path === SUITE_WORKFLOW)) return new Set();
  let file;
  try {
    file = await getJson(
      api,
      token,
      `/repos/${repository}/contents/state.json?ref=${encodeURIComponent(SUITE_STATE_BRANCH)}`,
    );
  } catch (error) {
    if (error.message.includes("status=404")) return new Set();
    throw error;
  }
  const { settledRuns = [] } = JSON.parse(Buffer.from(file.content, "base64").toString("utf8"));
  return new Set(settledRuns.map(String));
}

export function workflowScope(root, workflowPath) {
  const scope = new Set();
  if (!workflowPath) return scope;
  const file = path.join(root, workflowPath);
  scope.add(workflowPath);
  if (!existsSync(file)) return scope;
  for (const match of readFileSync(file, "utf8").matchAll(REPOSITORY_TOKEN)) {
    const relative = match[1].replace(/\/+$/, "");
    const full = path.join(root, relative);
    if (relative === workflowPath || !existsSync(full)) continue;
    scope.add(statSync(full).isDirectory() ? `${relative}/` : `${path.posix.dirname(relative)}/`);
  }
  return scope;
}

export function touchesScope(changed, scope) {
  return changed.some((file) =>
    [...scope].some((entry) => (entry.endsWith("/") ? file.startsWith(entry) : file === entry)),
  );
}

export function changedFiles(root, eventPath) {
  if (!eventPath || !existsSync(eventPath)) return undefined;
  const pull = JSON.parse(readFileSync(eventPath, "utf8")).pull_request;
  const recorded = pull?.base?.sha;
  if (!/^[0-9a-f]{40}$/.test(recorded ?? "")) return undefined;
  const tip = /^[0-9a-f]{40}$/.test(pull?.head?.sha ?? "") ? pull.head.sha : "HEAD";
  const base = pullRequestBase(root, { baseSha: recorded, headSha: tip });
  if (base === null) return undefined;
  return git(root, ["diff", "--name-only", `${base}...${tip}`])
    .split("\n")
    .filter(Boolean);
}

export function withMainCounts(root, incidents) {
  let onMain;
  try {
    onMain = readIncidentsAt(root, "refs/remotes/origin/main").incidents;
  } catch {
    return incidents;
  }
  const merged = new Map(incidents.map((incident) => [incident.id, incident]));
  for (const incident of onMain) {
    const own = merged.get(incident.id);
    const count = (value) => Number.parseInt(value ?? "", 10) || 0;
    if (!own) merged.set(incident.id, incident);
    else if (count(incident.count) > count(own.count))
      merged.set(incident.id, { ...own, count: incident.count });
  }
  return [...merged.values()];
}

function messagesInClone(root, { head, base }) {
  if (!root || !/^[0-9a-f]{40}$/.test(head?.sha ?? "") || !base?.ref) return undefined;
  try {
    if (git(root, ["rev-parse", "--is-shallow-repository"]).trim() === "true") return undefined;
    return git(root, [
      "log",
      "--format=%B%x1e",
      `refs/remotes/origin/${base.ref}..${head.sha}`,
      "--",
    ]).split("\x1e");
  } catch {
    return undefined;
  }
}

async function messagesOnGithub({ api, token, repository, number }) {
  const messages = [];
  for (let page = 1; ; page += 1) {
    const commits = await getJson(
      api,
      token,
      `/repos/${repository}/pulls/${number}/commits?per_page=${PAGE_SIZE}&page=${page}`,
    );
    messages.push(...commits.map(({ commit }) => commit?.message ?? ""));
    if (commits.length < PAGE_SIZE) return messages;
  }
}

export async function openPullClaims({ api, token, repository, root }) {
  const owned = new Map();
  for (let page = 1; ; page += 1) {
    const pulls = await getJson(
      api,
      token,
      `/repos/${repository}/pulls?state=open&per_page=${PAGE_SIZE}&page=${page}`,
    );
    for (const pull of pulls) {
      const messages =
        messagesInClone(root, pull) ??
        (await messagesOnGithub({ api, token, repository, number: pull.number }));
      for (const message of messages)
        for (const { run, incident } of readRunClaims(message).claims)
          if (!owned.has(run)) owned.set(run, { incident, pull: pull.number });
    }
    if (pulls.length < PAGE_SIZE) break;
  }
  return owned;
}

export function judgeRuns({ runs, claims, incidents, related = () => true, pending = new Map() }) {
  const errors = [];
  const table = new Map(
    incidents.map((incident) => [incident.id, Number.parseInt(incident.count ?? "", 10)]),
  );
  const claimedPerIncident = new Map();
  for (const [run, incident] of claims) {
    if (!table.has(incident)) {
      errors.push(`INCIDENT_RUN_CLAIM_UNKNOWN run=${run} ${incident}`);
      continue;
    }
    claimedPerIncident.set(incident, (claimedPerIncident.get(incident) ?? 0) + 1);
  }
  for (const [incident, claimed] of [...claimedPerIncident].sort(([a], [b]) => a.localeCompare(b)))
    if (table.get(incident) < claimed)
      errors.push(
        `INCIDENT_COUNT_BELOW_RUNS ${incident} table=${table.get(incident)} claimedRuns=${claimed}`,
      );
  const unclaimed = new Map();
  const notices = [];
  for (const run of runs) {
    if (claims.has(run.id)) continue;
    const owner = pending.get(run.id);
    if (owner) {
      notices.push(
        `INCIDENT_RUNS_CLAIMED_IN_OPEN_PR run=${run.id} workflow="${run.workflow}" pr=${owner.pull} ${owner.incident} counted as claimed while that pull request stays open; its count is checked when it merges`,
      );
      continue;
    }
    unclaimed.set(run.workflow, [...(unclaimed.get(run.workflow) ?? []), run]);
  }
  for (const [workflow, list] of [...unclaimed].sort(([a], [b]) => a.localeCompare(b))) {
    const ids = list.map((run) => run.id).join(",");
    if (list.length >= REPEAT_LIMIT && related(list[0]))
      errors.push(`${RUN_RULE_MARK} workflow="${workflow}" failures=${list.length} runs=${ids}`);
    else if (list.length >= REPEAT_LIMIT)
      notices.push(
        `INCIDENT_RUNS_UNCLAIMED_ELSEWHERE workflow="${workflow}" failures=${list.length} runs=${ids} not blocking changes that leave this workflow alone; the change that fixes it must claim them`,
      );
    else
      notices.push(
        `INCIDENT_RUNS_PENDING workflow="${workflow}" failures=${list.length} runs=${ids}`,
      );
  }
  return { errors, notices };
}

export async function checkIncidentRuns({
  root = repositoryRoot,
  api = process.env.GITHUB_API_URL ?? "https://api.github.com",
  token = process.env.GH_TOKEN ?? process.env.GITHUB_TOKEN ?? "",
  repository = process.env.GITHUB_REPOSITORY ?? "",
  eventPath = process.env.GITHUB_EVENT_PATH ?? "",
  report = false,
} = {}) {
  const { incidents, errors: listErrors } = checkIncidentGates({ root });
  if (listErrors.length > 0) return { errors: listErrors, notices: [] };
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository))
    return {
      errors: ["INCIDENT_RUNS_REPOSITORY_MISSING set GITHUB_REPOSITORY to owner/name"],
      notices: [],
    };
  let history;
  try {
    history = readHistory(root);
  } catch (error) {
    return { errors: [error.message], notices: [] };
  }
  if (!history.since)
    return {
      errors: history.errors,
      notices: ["INCIDENT_RUNS_NOT_ACTIVE rule not in history yet"],
    };
  let runs;
  try {
    runs = await failedRuns({ api, token, repository, since: history.since });
    const handled = await runsHandledByProgram({ api, token, repository, runs });
    runs = runs.filter((run) => run.path !== SUITE_WORKFLOW || !handled.has(run.id));
  } catch (error) {
    return { errors: [...history.errors, error.message], notices: [] };
  }
  let changed;
  try {
    changed = report ? [] : changedFiles(root, eventPath);
  } catch (error) {
    return {
      errors: [...history.errors, `INCIDENT_RUNS_DIFF_UNAVAILABLE ${error.message}`],
      notices: [],
    };
  }
  const related = (run) =>
    changed === undefined || touchesScope(changed, workflowScope(root, run.path));
  const perWorkflow = (owned) => {
    const counts = new Map();
    for (const run of runs)
      if (!history.claims.has(run.id) && !owned.has(run.id))
        counts.set(run.workflow, (counts.get(run.workflow) ?? 0) + 1);
    return counts;
  };
  const blocking = (counts) => (run) =>
    !history.claims.has(run.id) &&
    counts.get(run.workflow) >= REPEAT_LIMIT &&
    (report || related(run));
  let pending = new Map();
  if (runs.some(blocking(perWorkflow(pending))))
    try {
      pending = await openPullClaims({ api, token, repository, root });
    } catch (error) {
      return { errors: [...history.errors, error.message], notices: [] };
    }
  const unclaimedPerWorkflow = perWorkflow(pending);
  const matters = (run) => !pending.has(run.id) && blocking(unclaimedPerWorkflow)(run);
  let capacity = [];
  let notTaken = [];
  try {
    const split = await withoutCapacityCancels({
      api,
      token,
      repository,
      runs,
      claims: history.claims,
      matters,
    });
    runs = split.kept;
    capacity = split.dropped;
    notTaken = split.notTaken;
  } catch (error) {
    return { errors: [...history.errors, error.message], notices: [] };
  }
  const judged = judgeRuns({
    runs,
    claims: history.claims,
    incidents: withMainCounts(root, incidents),
    related,
    pending,
  });
  return {
    errors: [...history.errors, ...judged.errors],
    notices: [
      `INCIDENT_RUNS_SINCE ${history.since} failed=${runs.length}`,
      ...(capacity.length > 0
        ? [
            `INCIDENT_RUNS_CAPACITY_CANCELLED runs=${capacity.map((run) => run.id).join(",")} not counted: GitHub never gave the job a machine`,
          ]
        : []),
      ...(notTaken.length > 0
        ? [
            `INCIDENT_RUNS_EXAM_NOT_TAKEN runs=${notTaken.map((run) => run.id).join(",")} not counted: the plan quota was kept for production, nothing was examined`,
          ]
        : []),
      ...judged.notices.map((notice) =>
        !report && notice.startsWith("INCIDENT_RUNS_UNCLAIMED_ELSEWHERE")
          ? `${notice}; runs GitHub never gave a machine are not filtered out here, see the daily report`
          : notice,
      ),
    ],
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const extra = process.argv.slice(2);
  const report = extra.length === 1 && extra[0] === "--report";
  if (extra.length > 0 && !report) {
    process.stderr.write(`INCIDENT_ARGUMENT_UNKNOWN ${extra.join(" ")}\n`);
    process.exit(2);
  }
  const { errors, notices } = await checkIncidentRuns({ report });
  if (report && process.env.GITHUB_STEP_SUMMARY) {
    const lines = notices.filter(
      (notice) =>
        notice.startsWith("INCIDENT_RUNS_UNCLAIMED_ELSEWHERE") ||
        notice.startsWith("INCIDENT_RUNS_PENDING"),
    );
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      `## main 上还没认领的失败运行\n\n${lines.length === 0 ? "没有。" : lines.map((line) => `- ${line}`).join("\n")}\n`,
    );
  }
  for (const notice of notices) process.stdout.write(`${notice}\n`);
  for (const error of errors) process.stderr.write(`${error}\n`);
  if (errors.some((error) => error.startsWith(RUN_RULE_MARK)))
    process.stderr.write(
      "INCIDENT_RUNS_HELP failed runs on the default branch must be claimed: add a commit line `Incident-run: <run id> [<run id> ...] I-<n>` and make that incident's count at least the number of claimed runs; see .claude/rules/incident-gates.md\n",
    );
  process.stdout.write(
    `INCIDENT_RUNS ${errors.length === 0 ? "passed" : "failed"} errors=${errors.length}\n`,
  );
  process.exitCode = errors.length === 0 ? 0 : 1;
}
