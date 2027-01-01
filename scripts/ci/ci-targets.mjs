import { appendFileSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { DEPLOY_STEP } from "../delivery-mode/deploy-brake.mjs";
import { CANDIDATE_PREFIX } from "../delivery-mode/tested-commit.mjs";
import {
  hadRunner,
  listRuns,
  machineOf,
  markCopiedJobs,
  percentile,
  pool,
  realJobs,
} from "./actions-stats.mjs";
import { appleInputFilter, PULL_REQUEST_CHECK, touchesAppleClient } from "./apple-scope.mjs";
import { getJson, getPages } from "./main-green.mjs";
import { gitIn, isDocumentation } from "./main-iphone.mjs";
import { liveActions } from "./main-iphone-settle.mjs";
import { createStateStore } from "./main-iphone-state.mjs";

export const BUDGETS_FILE = "ci/speed-budgets.json";
export const TARGETS_BRANCH = "ci-targets-state";
export const DEPLOY_JOB = "deploy/production";
export const UPLOAD_JOB = "testflight/upload";
export const INSTALLABLE_JOB = "testflight/installable";
const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;
const MINUTE = 60 * 1000;
const FIRST_LOOK_BACK = 2 * DAY;
const REHEARSAL_LOOK_BACK = 3 * HOUR;
const OVERLAP = DAY;
const RUNS_REMEMBERED_FOR = 4 * DAY;
const EVALUATE_EVERY = 7 * DAY - 6 * HOUR;
const WEEKS_KEPT = 60;
const REQUESTS_AT_ONCE = 8;
const LOAD_SLICE = 4 * HOUR;
const LONGEST_RUN = DAY;
const LISTS = [
  "pulls",
  "deploys",
  "iphone",
  "macWaits",
  "slowestJobs",
  "slowestPullJobs",
  "load",
  "packages",
  "seen",
  "weeks",
  "incidents",
];

const time = (value) => Date.parse(value);
const iso = (value) => new Date(value).toISOString();
const minutesBetween = (from, to) => (time(to) - time(from)) / MINUTE;

const emptyLists = () => Object.fromEntries(LISTS.map((name) => [name, []]));

export function emptyTargets(now) {
  return {
    version: 1,
    startedAt: iso(now),
    collectedUntil: null,
    evaluatedAt: null,
    ...emptyLists(),
  };
}

export function checkedTargets(value) {
  const state = { ...emptyLists(), ...value };
  if (state.version !== 1 || LISTS.some((name) => !Array.isArray(state[name])))
    throw new Error("CI_TARGETS_STATE_INVALID");
  return state;
}

export function readyAt(events, createdAt) {
  const ready = events.filter((event) => event.event === "ready_for_review");
  return ready.length > 0 ? ready.map((event) => event.created_at).sort()[0] : createdAt;
}

export const waitedForPeople = (events) =>
  events.some((event) => event.event === "labeled" && event.label?.name === "hold");

const lines = (text) => text.split("\n").filter(Boolean);

export function landings(git) {
  const mainLine = lines(git(["rev-list", "--first-parent", "HEAD"]));
  return (head) => {
    if (git(["cat-file", "-e", `${head}^{commit}`], { allowFail: true }).status !== 0) return null;
    const after = new Set(lines(git(["rev-list", "--ancestry-path", `${head}..HEAD`])));
    return mainLine.findLast((commit) => after.has(commit)) ?? null;
  };
}

export function appPatch(git, main, commit, isInput) {
  const base = git(["merge-base", main, commit]);
  const files = lines(git(["diff", "--name-only", "--no-renames", base, commit])).filter(
    (file) => !isDocumentation(file) && touchesAppleClient([file], isInput),
  );
  if (files.length === 0) return "";
  return git(["diff", "--no-renames", "--no-ext-diff", base, commit, "--", ...files])
    .split("\n")
    .filter((line) => !line.startsWith("index ") && !line.startsWith("@@"))
    .join("\n");
}

export function judgeIphone({ git, head, landing, results, isInput }) {
  const main = `${landing}^1`;
  const commits = lines(git(["rev-list", `${main}..${head}`]));
  const own = results.filter((result) => commits.includes(result.sha));
  const merged = own.some((result) => result.red) ? appPatch(git, main, head, isInput) : null;
  return own.map((result) => ({
    job: result.job,
    red: result.red,
    unrelated: result.red && appPatch(git, main, result.sha, isInput) === merged,
  }));
}

const finished = (jobs, name) =>
  realJobs(markCopiedJobs(jobs)).filter(
    (job) => job.name === name && ["success", "failure"].includes(job.conclusion),
  );

export function iphoneResults(run, jobs) {
  return finished(jobs, PULL_REQUEST_CHECK).map((job) => ({
    job: job.id,
    sha: run.head_sha,
    at: job.completed_at,
    red: job.conclusion === "failure",
  }));
}

const eachOnce = (jobs) =>
  markCopiedJobs(jobs)
    .filter((job) => !job.copied && job.conclusion !== "skipped")
    .sort((a, b) => a.run_attempt - b.run_attempt);

export function macWaits(_run, jobs) {
  const waits = [];
  let since = null;
  for (const job of eachOnce(jobs).filter(({ name }) => name === PULL_REQUEST_CHECK)) {
    since ??= job.created_at;
    if (!hadRunner(job)) continue;
    waits.push({ job: job.id, at: job.started_at, minutes: minutesBetween(since, job.started_at) });
    since = null;
  }
  return waits;
}

function longestOf(jobs) {
  const slowest = jobs
    .map((job) => ({
      job: job.id,
      name: job.name,
      at: job.completed_at,
      minutes: minutesBetween(job.started_at, job.completed_at),
    }))
    .sort((a, b) => b.minutes - a.minutes)[0];
  return slowest ? [slowest] : [];
}

export function slowestJob(run, jobs) {
  if (!run.head_branch?.startsWith(CANDIDATE_PREFIX) || run.conclusion === "cancelled") return [];
  return longestOf(
    eachOnce(jobs).filter((job) => hadRunner(job) && job.conclusion !== "cancelled"),
  );
}

export const slowestPullJob = (limitMinutes) => (_run, jobs) => {
  const ran = eachOnce(jobs).filter(hadRunner);
  const cutOff = (job) =>
    job.conclusion === "cancelled" &&
    minutesBetween(job.started_at, job.completed_at) >= limitMinutes;
  const whole = ran.every((job) => job.conclusion !== "cancelled" || cutOff(job));
  return whole ? longestOf(ran) : [];
};

export function loadSlice(now) {
  const day = Math.floor(now / DAY);
  const from = (day - 1) * DAY + (day % (DAY / LOAD_SLICE)) * LOAD_SLICE;
  return [from, from + LOAD_SLICE];
}

export function crowding(jobs, from, to, ordinaryJobsAtMost) {
  const spans = eachOnce(jobs).map((job) => {
    const ended = job.completed_at ? time(job.completed_at) : Number.POSITIVE_INFINITY;
    const started = hadRunner(job) ? time(job.started_at) : null;
    return { mac: machineOf(job) === "mac", created: time(job.created_at), started, ended };
  });
  const waits = spans
    .filter(({ mac }) => mac)
    .map(({ created, started, ended }) => [created, started ?? ended]);
  const ordinary = spans
    .filter(({ mac, started }) => !mac && started !== null)
    .map(({ started, ended }) => [started, ended]);
  const during = (list, at) => list.filter(([start, end]) => start <= at && at < end).length;
  const result = { waiting: 0, crowded: 0 };
  for (let at = from; at < to; at += MINUTE) {
    if (during(waits, at) === 0) continue;
    result.waiting += 1;
    if (during(ordinary, at) > ordinaryJobsAtMost) result.crowded += 1;
  }
  return result;
}

export function deployResults(run, jobs) {
  return finished(jobs, DEPLOY_JOB)
    .filter((job) =>
      job.steps?.some((step) => step.name === DEPLOY_STEP && step.conclusion === "success"),
    )
    .map((job) => ({ job: job.id, sha: run.head_sha, at: job.completed_at }));
}

export function packageResults(_run, jobs) {
  const first = (name, attempt) =>
    finished(jobs, name)
      .filter((job) => job.run_attempt === (attempt ?? job.run_attempt))
      .sort((a, b) => a.run_attempt - b.run_attempt)[0];
  const upload = first(UPLOAD_JOB);
  if (!upload) return [];
  const last =
    (upload.conclusion === "success" && first(INSTALLABLE_JOB, upload.run_attempt)) || upload;
  const failed = last.conclusion !== "success";
  return [
    {
      job: upload.id,
      at: last.completed_at,
      failed,
      minutes: failed ? null : minutesBetween(upload.started_at, last.completed_at),
    },
  ];
}

const sources = (limitMinutes) => [
  {
    workflow: "apple.yml",
    query: "&event=pull_request",
    reads: { iphone: iphoneResults, macWaits },
  },
  { workflow: "ci.yml", query: "&event=workflow_dispatch", reads: { slowestJobs: slowestJob } },
  {
    workflow: "ci.yml",
    query: "&event=pull_request",
    reads: { slowestPullJobs: slowestPullJob(limitMinutes) },
  },
  { workflow: "deploy-production.yml", query: "", reads: { deploys: deployResults } },
  { workflow: "testflight.yml", query: "", reads: { packages: packageResults } },
];

const runKey = (run) => `${run.id}.${run.run_attempt}`;
const ranJobs = (run) => run.conclusion !== "skipped";

function jobLists(api) {
  const read = new Map();
  return (runs) =>
    pool(runs, REQUESTS_AT_ONCE, (run) => {
      if (!read.has(run.id)) read.set(run.id, api.jobs(run.id));
      return read.get(run.id);
    });
}

async function loadOfTheDay({ state, now, api, jobsOf, ordinaryJobsAtMost }) {
  const [from, to] = loadSlice(now);
  if (state.load.some((entry) => entry.at === iso(to))) return [];
  const runs = (await api.allRuns(from - LONGEST_RUN, to)).filter(
    (run) => ranJobs(run) && time(run.updated_at) >= from,
  );
  const jobs = await jobsOf(runs);
  return [{ at: iso(to), ...crowding(jobs.flat(), from, to, ordinaryJobsAtMost) }];
}

export async function collect({
  state,
  now,
  api,
  git,
  isInput,
  ordinaryJobsAtMost,
  limitMinutes,
  rehearsal = false,
}) {
  const since = rehearsal
    ? now - REHEARSAL_LOOK_BACK
    : Math.max(
        now - RUNS_REMEMBERED_FOR + HOUR,
        state.collectedUntil ? time(state.collectedUntil) - OVERLAP : now - FIRST_LOOK_BACK,
      );
  const jobsOf = jobLists(api);
  const next = structuredClone(state);
  const seen = new Set(next.seen.map((entry) => entry.run));
  for (const { workflow, query, reads } of sources(limitMinutes)) {
    const listed = await api.runs(workflow, `${query}&created=>=${iso(since).slice(0, 19)}Z`);
    const unread = listed.filter(
      (run) => run.status === "completed" && ranJobs(run) && !seen.has(runKey(run)),
    );
    const jobs = await jobsOf(unread);
    for (const [list, read] of Object.entries(reads)) {
      const known = new Set(next[list].map((entry) => entry.job));
      const found = unread.flatMap((run, index) => read(run, jobs[index]));
      next[list].push(...found.filter((entry) => !known.has(entry.job)));
    }
    next.seen.push(...unread.map((run) => ({ run: runKey(run), at: iso(now) })));
  }
  const recorded = new Set(next.pulls.map((entry) => entry.number));
  const landing = landings(git);
  const merged = (await api.mergedSince(iso(since)))
    .filter((pull) => !recorded.has(pull.number))
    .map((pull) => ({ ...pull, landing: landing(pull.head.sha) }))
    .filter((pull) => pull.landing !== null);
  const timelines = await pool(merged, REQUESTS_AT_ONCE, (pull) => api.timeline(pull.number));
  for (const [index, pull] of merged.entries()) {
    const events = timelines[index];
    const iphone = judgeIphone({
      git,
      head: pull.head.sha,
      landing: pull.landing,
      results: next.iphone,
      isInput,
    });
    next.pulls.push({
      number: pull.number,
      merge: pull.landing,
      readyAt: readyAt(events, pull.created_at),
      mergedAt: pull.merged_at,
      deployedAt: null,
      held: waitedForPeople(events),
      iphone: iphone.map(({ red, unrelated }) => ({ red, unrelated })),
    });
  }
  const contains = (deploy, merge) =>
    git(["merge-base", "--is-ancestor", merge, deploy.sha], { allowFail: true }).status === 0;
  const inOrder = [...next.deploys].sort((a, b) => time(a.at) - time(b.at));
  for (const pull of next.pulls.filter((entry) => !entry.deployedAt))
    pull.deployedAt =
      inOrder.find(
        (deploy) => time(deploy.at) > time(pull.mergedAt) && contains(deploy, pull.merge),
      )?.at ?? null;
  if (!rehearsal)
    next.load.push(...(await loadOfTheDay({ state, now, api, jobsOf, ordinaryJobsAtMost })));
  next.collectedUntil = iso(now);
  return next;
}

export function trimmed(state, now, { reachBackDays }) {
  const young = (days) => (entry) => now - time(entry.at ?? entry.mergedAt) <= days * DAY;
  return {
    ...state,
    pulls: state.pulls.filter(young(reachBackDays)),
    packages: state.packages.filter(young(reachBackDays)),
    iphone: state.iphone.filter(young(reachBackDays)),
    macWaits: state.macWaits.filter(young(reachBackDays)),
    slowestJobs: state.slowestJobs.filter(young(reachBackDays)),
    slowestPullJobs: state.slowestPullJobs.filter(young(RUNS_REMEMBERED_FOR / DAY)),
    load: state.load.filter(young(reachBackDays)),
    deploys: state.deploys.filter(young(RUNS_REMEMBERED_FOR / DAY)),
    seen: state.seen.filter(young(RUNS_REMEMBERED_FOR / DAY + 1)),
    weeks: state.weeks.slice(-WEEKS_KEPT),
  };
}

export function seriesOf(state) {
  const pulls = state.pulls.filter((pull) => !pull.held);
  const app = pulls.filter((pull) => pull.iphone.length > 0);
  const other = pulls.filter((pull) => pull.iphone.length === 0);
  const from = (list, to) =>
    list
      .filter((pull) => pull[to])
      .map((pull) => ({ at: pull.mergedAt, value: minutesBetween(pull.readyAt, pull[to]) }));
  return {
    appMerge: from(app, "mergedAt"),
    otherMerge: from(other, "mergedAt"),
    otherDeploy: from(other, "deployedAt"),
    packageMinutes: state.packages
      .filter((entry) => !entry.failed)
      .map((entry) => ({ at: entry.at, value: entry.minutes })),
    packageFailed: state.packages.map((entry) => ({ at: entry.at, value: Number(entry.failed) })),
    iphoneUnrelatedRed: state.pulls.flatMap((pull) =>
      pull.iphone.map((entry) => ({ at: pull.mergedAt, value: Number(entry.unrelated) })),
    ),
    macWait: state.macWaits.map((entry) => ({ at: entry.at, value: entry.minutes })),
    slowestJob: state.slowestJobs.map((entry) => ({ at: entry.at, value: entry.minutes })),
    slowestPullJob: state.slowestPullJobs.map((entry) => ({ at: entry.at, value: entry.minutes })),
    ordinaryCrowded: state.load.map((entry) => ({
      at: entry.at,
      value: entry.crowded,
      of: entry.waiting,
    })),
  };
}

const total = (values) => values.reduce((sum, value) => sum + value, 0);
const values = (sample) => sample.map((entry) => entry.value);
const MEASURES = {
  median: (sample) => percentile(values(sample), 0.5),
  p90: (sample) => percentile(values(sample), 0.9),
  share: (sample) =>
    total(values(sample)) / Math.max(1, total(sample.map((entry) => entry.of ?? 1))),
};

export function evaluate(state, now, { windowDays, reachBackDays, targets }) {
  const series = seriesOf(state);
  return targets.map((target) => {
    const newestFirst = series[target.series]
      .filter((entry) => now - time(entry.at) <= reachBackDays * DAY)
      .sort((a, b) => time(b.at) - time(a.at));
    const thisWeek = newestFirst.filter((entry) => now - time(entry.at) <= windowDays * DAY);
    const sample =
      thisWeek.length >= target.samples && !target.everyDay
        ? thisWeek
        : newestFirst.slice(0, target.samples);
    if (sample.length < target.samples)
      return { id: target.id, samples: sample.length, value: null, verdict: "not-enough" };
    const value = MEASURES[target.measure](sample);
    return {
      id: target.id,
      samples: sample.length,
      value,
      verdict: value <= target.atMost ? "met" : "over",
    };
  });
}

export const shown = (value, unit) =>
  unit === "比例" ? `${Math.round(value * 1000) / 10}%` : `${Math.round(value * 10) / 10} ${unit}`;

export function report(results, { targets }) {
  const words = { met: "达到", over: "超标" };
  return [
    "| 看什么 | 这次 | 要达到 | 结论 | 样本 |",
    "| --- | --- | --- | --- | --- |",
    ...results.map((result) => {
      const target = targets.find((entry) => entry.id === result.id);
      const now = result.value === null ? "—" : shown(result.value, target.unit);
      const verdict = words[result.verdict] ?? `样本不够 ${target.samples} 个，不下结论`;
      return `| ${target.label} | ${now} | ${shown(target.atMost, target.unit)}以内 | ${verdict} | ${result.samples} |`;
    }),
  ].join("\n");
}

export const dueForEvaluation = (state, now) =>
  now - time(state.evaluatedAt ?? state.startedAt) >= EVALUATE_EVERY;

async function reportOver({ state, now, weekly, runUrl, actions, results, when }) {
  const open = [];
  for (const entry of state.incidents) if (!(await actions.incidentClosed(entry))) open.push(entry);
  const covered = new Set(open.flatMap((entry) => entry.targets));
  const over = results.filter((result) => result.verdict === "over" && !covered.has(result.id));
  if (over.length === 0) return state;
  const words = over.map((result) => {
    const target = weekly.targets.find((entry) => entry.id === result.id);
    return `${target.label} ${shown(result.value, target.unit)}（要在 ${shown(target.atMost, target.unit)}以内）`;
  });
  const opened = await actions.incident({
    symptom: `${when}重算 CI 和出包的用时，有 ${over.length} 项超标：${words.join("；")}`,
    cause: `待查：先看是哪一步变长，还是红了重来的变多；这次的数字和样本数在 ${runUrl}`,
  });
  if (!opened) return state;
  const incident = { ...opened, at: iso(now), targets: over.map((result) => result.id) };
  return { ...state, incidents: [...state.incidents, incident] };
}

export async function settleWeek({ state, now, weekly, runUrl, actions }) {
  const results = evaluate(state, now, weekly);
  const next = await reportOver({ state, now, weekly, runUrl, actions, results, when: "每周" });
  return {
    next: {
      ...next,
      evaluatedAt: iso(now),
      weeks: [...state.weeks, { at: iso(now), run: runUrl, results }],
    },
    results,
  };
}

export async function settleDay({ state, now, weekly, runUrl, actions }) {
  const results = evaluate(state, now, weekly);
  const daily = new Set(weekly.targets.filter((target) => target.everyDay).map(({ id }) => id));
  const next = await reportOver({
    state,
    now,
    weekly,
    runUrl,
    actions,
    results: results.filter(({ id }) => daily.has(id)),
    when: "每天",
  });
  return { next, results };
}

export function liveApi(repo) {
  const pages = (endpoint, pick) => getPages(`repos/${repo}/${endpoint}`, pick);
  return {
    runs: (workflow, query) =>
      pages(
        `actions/workflows/${workflow}/runs?per_page=100${query}`,
        (page) => page.workflow_runs,
      ),
    allRuns: (from, to) => listRuns(repo, from, to),
    jobs: (run) => pages(`actions/runs/${run}/jobs?filter=all&per_page=100`, (page) => page.jobs),
    timeline: (number) => pages(`issues/${number}/timeline?per_page=100`, (page) => page),
    async mergedSince(since) {
      const merged = [];
      for (let page = 1; ; page += 1) {
        const pulls = await getJson(
          `repos/${repo}/pulls?state=closed&base=main&sort=updated&direction=desc&per_page=100&page=${page}`,
        );
        merged.push(...pulls.filter((pull) => pull.merged_at && pull.merged_at >= since));
        if (pulls.length < 100 || pulls.at(-1).updated_at < since) return merged;
      }
    },
  };
}

async function main() {
  const root = process.cwd();
  const repo = process.env.GITHUB_REPOSITORY;
  const real = process.env.GITHUB_REF === "refs/heads/main";
  const now = Date.now();
  const { weekly, preMergeMinutes } = JSON.parse(
    readFileSync(path.join(root, BUDGETS_FILE), "utf8"),
  );
  const store = createStateStore({
    cwd: root,
    branch: TARGETS_BRANCH,
    empty: () => emptyTargets(now),
    check: checkedTargets,
    message: "CI speed numbers",
  });
  const { state, parent } = store.load();
  const collected = trimmed(
    await collect({
      state,
      now,
      api: liveApi(repo),
      git: gitIn(root),
      isInput: appleInputFilter({ root }),
      ordinaryJobsAtMost: weekly.ordinaryJobsAtMost,
      limitMinutes: preMergeMinutes.linux,
      rehearsal: !real,
    }),
    now,
    weekly,
  );
  const due = real && dueForEvaluation(collected, now);
  const settle = due ? settleWeek : settleDay;
  const { next, results } = real
    ? await settle({
        state: collected,
        now,
        weekly,
        runUrl: `${process.env.GITHUB_SERVER_URL}/${repo}/actions/runs/${process.env.GITHUB_RUN_ID}`,
        actions: liveActions({
          root,
          repo,
          now: new Date(now),
          signature: "由 `scripts/ci/ci-targets.mjs` 重算后自动登记（ADR 0373 决定 6）。",
        }),
      })
    : { next: collected, results: evaluate(collected, now, weekly) };
  if (real) store.save(next, parent);
  const text = report(results, weekly);
  process.stdout.write(
    `${text}\nCI_TARGETS ${due ? "weekly" : "collected"} pulls=${next.pulls.length}\n`,
  );
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main();
