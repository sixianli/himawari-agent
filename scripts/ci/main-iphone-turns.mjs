import { appendFileSync, existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { ghApi, jobsWithoutMachine, SUITE_WORKFLOW } from "./capacity-retry.mjs";
import { BUILD_UNIT } from "./iphone-suite.mjs";
import { macQueue } from "./mac-queue.mjs";
import { gh } from "./main-green.mjs";
import { changedFiles, gitIn, onlyDocumentsSince, planRound } from "./main-iphone.mjs";
import { roundClaim } from "./main-iphone-claim.mjs";
import {
  buildOf,
  finishTask,
  giveBack,
  located,
  MACS_AT_ONCE,
  openRound,
  running,
  startable,
  takeTask,
  usesMac,
} from "./main-iphone-round.mjs";
import { createStateStore } from "./main-iphone-state.mjs";

const NIGHT_MS = 5 * 3600 * 1000;
const DECIDES_RESULTS = [
  /^\.github\/workflows\/main-iphone\.yml$/u,
  /^scripts\/ci\/(?:iphone-suite|main-iphone|main-iphone-round)\.mjs$/u,
];

const decidesResults = (file) => DECIDES_RESULTS.some((pattern) => pattern.test(file));

export const onlyPackagesGoFirst = (round, now) =>
  round.nightly && now - Date.parse(round.at) < NIGHT_MS;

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

async function stillRunning({ runs = [], repo, api }) {
  const found = [];
  for (const run of runs) {
    const { status } = await api("GET", `repos/${repo}/actions/runs/${run}`);
    if (status !== "completed") found.push(run);
  }
  return found;
}

async function macsToTake({ round, repo, api, now }) {
  const ready = startable(round).length;
  if (ready === 0) return { macs: 0, why: "nothing-to-start-now" };
  const fromBefore = await stillRunning({ runs: round.replacedRuns, repo, api });
  const counted = [...running(round).map(({ run }) => run), ...fromBefore];
  const free = round.macs - counted.length;
  if (free <= 0) return { macs: 0, why: "enough-macs-in-use" };
  const { waiting, queuedSuiteRuns } = await macQueue({
    repo,
    api,
    onlyPackages: onlyPackagesGoFirst(round, now),
  });
  if (waiting.length > 0)
    return { macs: 0, why: `others-wait-for-a-mac runs=${waiting.join(",")}` };
  const onTheirWay = queuedSuiteRuns.filter((run) => !counted.includes(run)).length;
  return { macs: Math.min(free, ready), onTheirWay };
}

export async function pick({ store, repo, run, head, git, plan, nightly, macs, api = ghApi, now }) {
  const wants = (state) => wantsNewRound({ state, head, nightly, git });
  const before = store.load().state;
  if (wants(before)) {
    const planned = await plan(before);
    if (!planned) return { why: "same-as-the-last-red-round" };
    const at = new Date(now).toISOString();
    const round = openRound({ plan: planned, nightly, run, at, macs });
    store.change((state) =>
      wants(state)
        ? {
            ...state,
            rounds: state.current
              ? [...state.rounds, replacedRound(state.current, at)]
              : state.rounds,
            current: {
              ...round,
              replacedRuns: state.current ? running(state.current).map((task) => task.run) : [],
            },
          }
        : state,
    );
  }
  const { current } = store.load().state;
  if (!current) return { why: "nothing-new-to-test" };
  const lost = await lostRuns({ round: current, repo, run, api });
  const round = withoutLost(current, lost);
  if (!readyToConclude(round)) {
    const { macs, why } = await macsToTake({ round, repo, api, now });
    if (macs === 0) return { why };
  }
  let taken = null;
  store.change((state) => {
    taken =
      state.current?.id === current.id ? takeTask(withoutLost(state.current, lost), run) : null;
    return taken ? { ...state, current: taken.round } : state;
  });
  return taken ?? { why: "taken-by-another-run" };
}

const repeats = ({ id }) => !id.startsWith("part-") && id !== "build-1";

export async function record({ store, repo, run, id, results, claimOf, api = ghApi }) {
  const noMachine = results ? [] : await jobsWithoutMachine({ repo, runId: run, api });
  const machineFailed = noMachine.length === 0;
  const finished = (round) =>
    results ? finishTask(round, id, results) : giveBack(round, id, { machineFailed });
  const { current } = store.load().state;
  const wouldRepeat =
    current &&
    holds(current, { id, run }) &&
    startable(finished(current)).some((task) => usesMac(task) && repeats(task));
  const claim = wouldRepeat ? await claimOf(current) : "";
  let concluding = false;
  store.change((state) => {
    concluding = false;
    const settledRuns = [...new Set([...state.settledRuns, run])];
    if (!state.current || !holds(state.current, { id, run })) return { ...state, settledRuns };
    const round = finished({ ...state.current, claim: state.current.claim || claim });
    concluding = readyToConclude(round);
    return {
      ...state,
      settledRuns,
      current: concluding ? takeTask(round, run).round : round,
    };
  });
  return { concluding, noMachine: noMachine.map(({ name }) => name) };
}

export async function goOn({ store, repo, ref, afterRound, dispatch, now, api = ghApi }) {
  const { state } = store.load();
  if (!state.current) {
    const last = state.rounds.at(-1);
    if (!afterRound || !last) return "no-round-is-open";
    const { sha } = await api("GET", `repos/${repo}/commits/${ref}`);
    if (sha === last.sha) return `${ref} is still ${sha.slice(0, 9)}`;
    await dispatch();
    return `started for ${sha.slice(0, 9)}, the last round tested ${last.sha.slice(0, 9)}`;
  }
  const lost = await lostRuns({ round: state.current, repo, api });
  const round = withoutLost(state.current, lost);
  if (readyToConclude(round)) {
    await dispatch();
    return "started the conclusion";
  }
  const { macs, why, onTheirWay } = await macsToTake({ round, repo, api, now });
  if (macs === 0) return why;
  const more = Math.max(0, macs - onTheirWay);
  for (let started = 0; started < more; started += 1) await dispatch();
  return `started ${more}, already on their way ${onTheirWay}`;
}

export function taskResults({ kind, directory, build }) {
  if (kind === "build")
    return (
      {
        success: [{ unit: BUILD_UNIT, state: "passed" }],
        failure: [{ unit: BUILD_UNIT, state: "failed" }],
      }[build] ?? null
    );
  const file = path.join(directory, "results.json");
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null;
}

export function picked({ round, task }, now) {
  return {
    kind: task.kind,
    task: task.id,
    units: task.units,
    head: round.head,
    known: round.known,
    build_run: buildOf(round)?.run ?? "",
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
    });
    if (taken.task) output(picked(taken, Date.now()));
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
      results: taskResults({ kind: env.KIND, directory: rest[0], build: env.BUILD_RESULT }),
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
      `MAIN_IPHONE_RECORD ${env.TASK} concluding=${concluding}${noMachine.length > 0 ? ` github-gave-no-mac=${noMachine.join(",")}` : ""}`,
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
      dispatch: () =>
        gh([
          "api",
          "-X",
          "POST",
          `repos/${repo}/actions/workflows/${SUITE_WORKFLOW}/dispatches`,
          "-f",
          `ref=${ref}`,
        ]),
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
