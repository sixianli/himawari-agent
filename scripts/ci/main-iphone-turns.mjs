import { appendFileSync, existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { ghApi, jobsWithoutMachine, SUITE_WORKFLOW } from "./capacity-retry.mjs";
import { BUILD_UNIT } from "./iphone-suite.mjs";
import { macQueue } from "./mac-queue.mjs";
import { gh } from "./main-green.mjs";
import { changedFiles, gitIn, onlyDocumentsSince, planRound } from "./main-iphone.mjs";
import { closeAudit, planAudit, scenesIn } from "./main-iphone-audit.mjs";
import { roundClaim } from "./main-iphone-claim.mjs";
import {
  buildOf,
  finishTask,
  giveBack,
  located,
  MACS_AT_ONCE,
  onMacs,
  openAudit,
  openRound,
  running,
  SCROLL_UNIT,
  startable,
  takeTask,
  usesMac,
} from "./main-iphone-round.mjs";
import { createStateStore } from "./main-iphone-state.mjs";

const HOUR_MS = 3600 * 1000;
const NIGHT_MS = 5 * HOUR_MS;
const AUDIT_NIGHT_MS = 3 * HOUR_MS;
const AUDITS_APART_MS = 12 * HOUR_MS;
const SLOTS = ["current", "audit"];
const DECIDES_RESULTS = [
  /^\.github\/workflows\/main-iphone\.yml$/u,
  /^scripts\/ci\/(?:iphone-suite|main-iphone|main-iphone-round)\.mjs$/u,
];

const decidesResults = (file) => DECIDES_RESULTS.some((pattern) => pattern.test(file));

export const onlyPackagesGoFirst = (round, now) =>
  round.nightly && now - Date.parse(round.at) < (round.onlyReports ? AUDIT_NIGHT_MS : NIGHT_MS);

export function wantsNewRound({ state, head, nightly, git }) {
  if (nightly) return true;
  return state.current
    ? changedFiles(state.current.head, head, git).some(decidesResults)
    : !onlyDocumentsSince(state, head, git);
}

const replacedRound = (round, at) => ({
  sha: round.head,
  base: round.base,
  state: "undecided",
  at,
  startedAt: round.at,
  units: round.units.length,
  red: [],
  flaky: [],
  unrun: round.units.length,
});

async function lostRuns({ round, repo, run, api }) {
  const lost = [];
  for (const task of running(round).filter((each) => each.run !== run)) {
    const { status } = await api("GET", `repos/${repo}/actions/runs/${task.run}`);
    if (status !== "completed") continue;
    const noMachine = await jobsWithoutMachine({ repo, runId: task.run, api });
    lost.push({ id: task.id, run: task.run, machineFailed: noMachine.length === 0 });
  }
  return lost;
}

const holds = (round, { id, run }) =>
  running(round).some((task) => task.id === id && task.run === run);

const withoutLost = (round, lost) =>
  lost
    .filter((each) => holds(round, each))
    .reduce((kept, { id, machineFailed }) => giveBack(kept, id, { machineFailed }), round);

const readyToConclude = (round) => startable(round).some((task) => !usesMac(task));

async function stillRunning({ runs, repo, api }) {
  const found = [];
  for (const run of runs) {
    const { status } = await api("GET", `repos/${repo}/actions/runs/${run}`);
    if (status !== "completed") found.push(run);
  }
  return found;
}

async function openRounds({ state, repo, run, api, now }) {
  const open = [];
  for (const slot of SLOTS.filter((each) => state[each])) {
    const lost = await lostRuns({ round: state[slot], repo, run, api });
    open.push({ slot, id: state[slot].id, lost, round: withoutLost(state[slot], lost) });
  }
  const suiteFirst = open[0]?.slot === "current" && onlyPackagesGoFirst(open[0].round, now);
  return suiteFirst ? open : open.toSorted((one, other) => onMacs(one.round) - onMacs(other.round));
}

async function nextTurn({ open, repo, api, now }) {
  const concluding = open.find(({ round }) => readyToConclude(round));
  if (concluding) return { turn: concluding, macs: 0, onTheirWay: 0 };
  const ready = open.filter(({ round }) => startable(round).length > 0);
  if (ready.length === 0) return { why: "nothing-to-start-now" };
  const replaced = open.flatMap(({ round }) => round.replacedRuns ?? []);
  const counted = [
    ...open.flatMap(({ round }) => running(round).map(({ run }) => run)),
    ...(await stillRunning({ runs: replaced, repo, api })),
  ];
  const free = Math.min(...open.map(({ round }) => round.macs)) - counted.length;
  if (free <= 0) return { why: "enough-macs-in-use" };
  const queues = new Map();
  const queueFor = async (round) => {
    const onlyPackages = onlyPackagesGoFirst(round, now);
    if (!queues.has(onlyPackages))
      queues.set(onlyPackages, await macQueue({ repo, api, onlyPackages }));
    return queues.get(onlyPackages);
  };
  const allowed = [];
  for (const each of ready)
    if ((await queueFor(each.round)).waiting.length === 0) allowed.push(each);
  if (allowed.length === 0) {
    const { waiting } = await queueFor(ready[0].round);
    return { why: `others-wait-for-a-mac runs=${waiting.join(",")}` };
  }
  const { queuedSuiteRuns } = await queueFor(allowed[0].round);
  const wanted = allowed.reduce((sum, { round }) => sum + startable(round).length, 0);
  return {
    turn: allowed[0],
    macs: Math.min(free, wanted),
    onTheirWay: queuedSuiteRuns.filter((run) => !counted.includes(run)).length,
  };
}

const runsOf = (round) => (round ? running(round).map((task) => task.run) : []);

export function auditIsDue(state, now) {
  const last = state.audit?.at ?? state.audits.at(-1)?.startedAt;
  return !last || now - Date.parse(last) >= AUDITS_APART_MS;
}

async function startAudit({ store, auditFor, run, head, git, macs, now }) {
  const before = store.load().state;
  if (!auditIsDue(before, now)) return;
  const at = new Date(now).toISOString();
  const closed = (state) =>
    state.audit ? closeAudit({ state, at, scenesAt: scenesIn(git) }) : state;
  const plan = await auditFor(closed(before));
  if (plan.length === 0) return;
  store.change((state) =>
    auditIsDue(state, now)
      ? {
          ...closed(state),
          audit: {
            ...openAudit({ head, plan, run, at, macs }),
            replacedRuns: runsOf(state.audit),
          },
        }
      : state,
  );
}

export async function pick({
  store,
  repo,
  run,
  head,
  git,
  plan,
  nightly,
  auditFor = null,
  macs,
  api = ghApi,
  now,
}) {
  const wants = (state) => wantsNewRound({ state, head, nightly, git });
  const before = store.load().state;
  let sameAsLastRed = false;
  if (wants(before)) {
    const planned = await plan(before);
    sameAsLastRed = !planned;
    if (planned) {
      const at = new Date(now).toISOString();
      const round = openRound({ plan: planned, nightly, run, at, macs });
      store.change((state) =>
        wants(state)
          ? {
              ...state,
              rounds: state.current
                ? [...state.rounds, replacedRound(state.current, at)]
                : state.rounds,
              current: { ...round, replacedRuns: runsOf(state.current) },
            }
          : state,
      );
    }
  }
  if (auditFor) await startAudit({ store, auditFor, run, head, git, macs, now });
  const { state: standing } = store.load();
  const open = await openRounds({ state: standing, repo, run, api, now });
  if (open.length === 0)
    return { why: sameAsLastRed ? "same-as-the-last-red-round" : "nothing-new-to-test" };
  const { turn, why } = await nextTurn({ open, repo, api, now });
  if (!turn) return { why };
  let taken = null;
  store.change((state) => {
    taken = null;
    if (state[turn.slot]?.id !== turn.id) return state;
    const kept = open
      .filter(({ slot, id }) => state[slot]?.id === id)
      .map(({ slot, lost }) => [slot, withoutLost(state[slot], lost)]);
    const macsInUse = kept.reduce((sum, [, round]) => sum + onMacs(round), 0);
    taken = takeTask(new Map(kept).get(turn.slot), run, macsInUse);
    return taken ? { ...state, [turn.slot]: taken.round } : state;
  });
  return taken ?? { why: "taken-by-another-run" };
}

const repeats = ({ id }) => !id.startsWith("part-") && id !== "build-1";

const slotHolding = (state, held) => SLOTS.find((slot) => state[slot] && holds(state[slot], held));

export async function record({ store, repo, run, id, results, claimOf, api = ghApi }) {
  const noMachine = results ? [] : await jobsWithoutMachine({ repo, runId: run, api });
  const machineFailed = noMachine.length === 0;
  const finished = (round) =>
    results ? finishTask(round, id, results) : giveBack(round, id, { machineFailed });
  const { state: before } = store.load();
  const wouldRepeat =
    slotHolding(before, { id, run }) === "current" &&
    startable(finished(before.current)).some((task) => usesMac(task) && repeats(task));
  const claim = wouldRepeat ? await claimOf(before.current) : "";
  let concluding = "";
  store.change((state) => {
    concluding = "";
    const settledRuns = [...new Set([...state.settledRuns, run])];
    const slot = slotHolding(state, { id, run });
    if (!slot) return { ...state, settledRuns };
    const round = finished({ ...state[slot], claim: state[slot].claim || claim });
    const last = readyToConclude(round);
    concluding = last ? whatConcludes(round) : "";
    return { ...state, settledRuns, [slot]: last ? takeTask(round, run).round : round };
  });
  return { concluding, noMachine: noMachine.map(({ name }) => name) };
}

const whatConcludes = (round) => (round.onlyReports ? "audit" : "suite");

export const nextRunRequest = ({ repo, ref, only }) => [
  "api",
  "-X",
  "POST",
  `repos/${repo}/actions/workflows/${SUITE_WORKFLOW}/dispatches`,
  "-f",
  `ref=${ref}`,
  ...(only ? ["-f", `inputs[only]=${only}`] : []),
];

export async function goOn({ store, repo, ref, afterRound, dispatch, now, api = ghApi }) {
  const workflow = await api("GET", `repos/${repo}/actions/workflows/${SUITE_WORKFLOW}`);
  if (workflow.state !== "active") return `not-started the workflow is ${workflow.state}`;
  const { state } = store.load();
  const last = state.rounds.at(-1);
  if (!state.current && afterRound && last) {
    const { sha } = await api("GET", `repos/${repo}/commits/${ref}`);
    if (sha !== last.sha) {
      await dispatch();
      return `started for ${sha.slice(0, 9)}, the last round tested ${last.sha.slice(0, 9)}`;
    }
    if (!state.audit) return `${ref} is still ${sha.slice(0, 9)}`;
  }
  const open = await openRounds({ state, repo, api, now });
  if (open.length === 0) return "no-round-is-open";
  const { turn, macs, why, onTheirWay } = await nextTurn({ open, repo, api, now });
  if (!turn) return why;
  if (readyToConclude(turn.round)) {
    await dispatch();
    return "started the conclusion";
  }
  const more = Math.max(0, macs - onTheirWay);
  for (let started = 0; started < more; started += 1) await dispatch();
  return `started ${more}, already on their way ${onTheirWay}`;
}

const ONE_JOB_ONE_ANSWER = { build: BUILD_UNIT, scroll: SCROLL_UNIT };

export function taskResults({ kind, directory, job }) {
  const unit = ONE_JOB_ONE_ANSWER[kind];
  if (unit) {
    const state = { success: "passed", failure: "failed" }[job];
    return state ? [{ unit, state }] : null;
  }
  const file = path.join(directory, "results.json");
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null;
}

export function picked({ round, task }, now) {
  return {
    kind: task.kind,
    task: task.id,
    units: task.units,
    scenes: (task.scenes ?? []).join(","),
    head: round.head,
    known: round.known,
    build_run: buildOf(round)?.run ?? "",
    conclude: usesMac(task) ? "" : whatConcludes(round),
    search: {
      base: round.base,
      head: round.head,
      onlyPackages: onlyPackagesGoFirst(round, now),
      before: located(round),
    },
  };
}

function output(values) {
  const text = Object.entries(values).map(
    ([name, value]) => `${name}=${typeof value === "string" ? value : JSON.stringify(value)}\n`,
  );
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, text.join(""));
}

async function main([command, ...rest]) {
  const { env } = process;
  const root = process.cwd();
  const repo = env.GITHUB_REPOSITORY;
  const run = env.GITHUB_RUN_ID;
  const head = env.GITHUB_SHA;
  const nightly = env.NIGHTLY === "true";
  const git = gitIn(root);
  const store = createStateStore({ cwd: root });
  const say = (line) => process.stdout.write(`${line}\n`);
  if (command === "look") {
    const wanted = wantsNewRound({ state: store.load().state, head, nightly, git });
    output({ plan: wanted });
    say(`MAIN_IPHONE_LOOK new_round=${wanted}`);
    return;
  }
  if (command === "pick") {
    const taken = await pick({
      store,
      repo,
      run,
      head,
      git,
      nightly,
      macs: env.GITHUB_REF === "refs/heads/main" ? MACS_AT_ONCE : 1,
      now: Date.now(),
      plan: (state) => planRound({ state, head, git, root, nightly, only: env.ONLY ?? "" }),
      auditFor:
        env.AUDIT === "true"
          ? (state) => planAudit({ state, head, git, root, only: env.ONLY ?? "" })
          : null,
    });
    if (taken.task) output(picked(taken, Date.now()));
    output({ tell: store.load().state.audits.some(({ told }) => told === false) });
    say(
      taken.task
        ? `MAIN_IPHONE_PICK ${taken.task.id} head=${taken.round.head.slice(0, 9)} units=${taken.task.units.length} left=${startable(taken.round).length}`
        : `MAIN_IPHONE_PICK nothing ${taken.why}`,
    );
    return;
  }
  if (command === "record") {
    const { concluding, noMachine } = await record({
      store,
      repo,
      run,
      id: env.TASK,
      results: taskResults({ kind: env.KIND, directory: rest[0], job: env.JOB_RESULT }),
      claimOf: (round) =>
        roundClaim({
          runs: round.runs,
          since: round.at,
          api: env.GITHUB_API_URL,
          token: env.GH_TOKEN,
          repository: repo,
          log: say,
        }),
    });
    output({ conclude: concluding });
    say(
      `MAIN_IPHONE_RECORD ${env.TASK} concluding=${concluding || "no"}${noMachine.length > 0 ? ` github-gave-no-mac=${noMachine.join(",")}` : ""}`,
    );
    return;
  }
  if (command === "continue") {
    const ref = env.GITHUB_REF_NAME;
    const said = await goOn({
      store,
      repo,
      ref,
      afterRound: rest[0] === "after-round",
      now: Date.now(),
      dispatch: () => gh(nextRunRequest({ repo, ref, only: env.ONLY ?? "" })),
    });
    say(`MAIN_IPHONE_CONTINUE ${said}`);
    return;
  }
  process.stderr.write(
    "usage: main-iphone-turns.mjs look | pick | record <results directory> | continue [after-round]\n",
  );
  process.exitCode = 64;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href)
  await main(process.argv.slice(2));
