import { BUILD_UNIT, failing } from "./iphone-suite.mjs";

export const MACS_AT_ONCE = 2;
export const RERUNS = 2;
const RERUN_TASKS = 8;
const BROKEN_MACHINES = 2;
const OVER = new Set(["done", "dropped"]);
const NEEDS_THE_BUILD = new Set(["tests", "audit"]);
export const SCROLL_UNIT = "scroll";

const task = (id, kind, units) => ({
  id,
  kind,
  units,
  state: "waiting",
  run: null,
  failures: 0,
  results: null,
});

export function openRound({ plan, nightly = false, run, at, macs = MACS_AT_ONCE }) {
  const { parts, ...rest } = plan;
  const round = { ...rest, id: String(run), nightly, at, macs, claim: "", runs: [], tasks: [] };
  return extend(
    parts.length === 0
      ? round
      : {
          ...round,
          tasks: [
            task("build-1", "build", [BUILD_UNIT]),
            ...parts.map((units, index) => task(`part-${index + 1}`, "tests", units)),
          ],
        },
  );
}

export function openAudit({ head, plan, run, at, macs = MACS_AT_ONCE }) {
  const count = plan.filter((each) => each !== SCROLL_UNIT).length;
  let index = 0;
  const planned = plan.map((each) => {
    if (each === SCROLL_UNIT) return task(SCROLL_UNIT, "scroll", [SCROLL_UNIT]);
    index += 1;
    const unit = `audit:${index - 1}/${count}`;
    return { ...task(`audit-${index}`, "audit", [unit]), scenes: each };
  });
  const tasks = [...(count > 0 ? [task("audit-build", "build", [BUILD_UNIT])] : []), ...planned];
  return {
    id: String(run),
    base: null,
    head,
    units: tasks.flatMap(({ units }) => units),
    known: [],
    nightly: true,
    onlyReports: true,
    at,
    macs,
    claim: "",
    runs: [],
    tasks,
  };
}

const isDone = (each) => each.state === "done";
const ofKind = (round, kind) => round.tasks.filter((each) => each.kind === kind);
export const buildOf = (round) =>
  ofKind(round, "build").findLast((each) => isDone(each) && failing(each.results).length === 0);
const isParts = (each) => each.id.startsWith("part-");

export const running = (round) => round.tasks.filter((each) => each.state === "running");

export function startable(round) {
  const built = buildOf(round) !== undefined;
  return round.tasks.filter(
    (each) => each.state === "waiting" && (built || !NEEDS_THE_BUILD.has(each.kind)),
  );
}

export const usesMac = (each) => each.kind !== "conclude";

export const onMacs = (round) => running(round).filter(usesMac).length;

export function takeTask(round, run, macsInUse = onMacs(round)) {
  const next = startable(round)[0];
  if (!next) return null;
  if (usesMac(next) && macsInUse >= round.macs) return null;
  const taken = { ...next, state: "running", run: String(run) };
  return {
    round: { ...replaced(round, taken), runs: [...new Set([...round.runs, String(run)])] },
    task: taken,
  };
}

const replaced = (round, changed) => ({
  ...round,
  tasks: round.tasks.map((each) => (each.id === changed.id ? changed : each)),
});

export function giveBack(round, id, { machineFailed }) {
  const given = round.tasks.find((each) => each.id === id);
  const failures = given.failures + (machineFailed ? 1 : 0);
  return extend(
    replaced(round, {
      ...given,
      failures,
      state: failures >= BROKEN_MACHINES ? "dropped" : "waiting",
      run: null,
    }),
  );
}

export function finishTask(round, id, results) {
  const finished = round.tasks.find((each) => each.id === id);
  return extend(replaced(round, { ...finished, state: "done", results }));
}

function lastStates(round) {
  const states = new Map();
  for (const each of round.tasks.filter(({ kind }) => kind === "build" || kind === "tests"))
    for (const { unit, state } of each.results ?? []) {
      const before = states.get(unit) ?? { failures: 0 };
      states.set(unit, { state, failures: before.failures + (state === "failed" ? 1 : 0) });
    }
  return states;
}

export function redUnits(round) {
  return [...lastStates(round)]
    .filter(([unit, { state }]) => state === "failed" && !round.known.includes(unit))
    .map(([unit]) => unit);
}

function followUp(round) {
  if (ofKind(round, "conclude").length > 0) return null;
  const conclude = task("conclude", "conclude", []);
  if (round.claim || round.onlyReports || round.tasks.length === 0) return conclude;
  const states = lastStates(round);
  const again = (unit) => {
    const { state, failures } = states.get(unit);
    return state === "left" || (state === "failed" && failures <= RERUNS);
  };
  const builds = ofKind(round, "build");
  const buildIsKnown = round.known.includes(BUILD_UNIT);
  if (!buildOf(round) && !buildIsKnown && builds.every(isDone) && again(BUILD_UNIT))
    return task(`build-${builds.length + 1}`, "build", [BUILD_UNIT]);
  const reruns = ofKind(round, "tests").filter((each) => !isParts(each));
  const units = [...states.keys()].filter(
    (unit) => unit !== BUILD_UNIT && !round.known.includes(unit) && again(unit),
  );
  const stuck = reruns.length >= RERUN_TASKS || reruns.at(-1)?.state === "dropped";
  if (units.length > 0 && !stuck) return task(`rerun-${reruns.length + 1}`, "tests", units);
  const red = redUnits(round);
  const searches = ofKind(round, "locate");
  const last = searches.at(-1);
  if (red.length > 0 && !(last && (last.state === "dropped" || last.results.finished)))
    return task(`locate-${searches.length + 1}`, "locate", red);
  return conclude;
}

export function extend(round) {
  const waitsForBuild = (each) =>
    each.state === "waiting" && NEEDS_THE_BUILD.has(each.kind) && !buildOf(round);
  if (round.tasks.some((each) => !OVER.has(each.state) && !waitsForBuild(each))) return round;
  const next = followUp(round);
  return next ? { ...round, tasks: [...round.tasks, next] } : round;
}

export const located = (round) =>
  ofKind(round, "locate").findLast((each) => each.results)?.results ?? null;

export function resultsOf(round) {
  const parts = ofKind(round, "tests").filter(isParts);
  return {
    plan: {
      head: round.head,
      base: round.base,
      known: round.known,
      units: round.units,
      parts: parts.map(({ id, units }) => ({ name: id, units })),
    },
    parts: new Map(parts.map(({ id, results }) => [id, results])),
    build: ofKind(round, "build").flatMap(({ results }) => results ?? []),
    rerun: ofKind(round, "tests")
      .filter((each) => !isParts(each))
      .flatMap(({ results }) => results ?? []),
    located: located(round),
    claim: round.claim,
  };
}

export function auditOutcome(round) {
  const results = new Map(
    round.tasks.flatMap((each) => each.results ?? []).map((result) => [result.unit, result]),
  );
  const inState = (state) => round.units.filter((unit) => results.get(unit)?.state === state);
  const listed = (field) => [
    ...new Set([...results.values()].flatMap((result) => result[field] ?? [])),
  ];
  const red = inState("failed");
  const passed = inState("passed");
  return {
    sha: round.head,
    startedAt: round.at,
    red,
    unrun: round.units.filter((unit) => !red.includes(unit) && !passed.includes(unit)),
    scenes: listed("scenes"),
    unfinished: listed("unfinished"),
    left: listed("left"),
  };
}
