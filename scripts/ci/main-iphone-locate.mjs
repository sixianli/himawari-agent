import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  allUnits,
  BUILD_UNIT,
  kindOf,
  reader,
  runUnits,
  trackedAppleFiles,
} from "./iphone-suite.mjs";
import { macQueue } from "./mac-queue.mjs";
import { gitIn, locateUnits, mergesBetween, SearchPaused, suspectsFor } from "./main-iphone.mjs";

const PROBE_MINUTES = 40;
const MACHINE_MINUTES = 60;
const SEARCH_MINUTES = 210;
const minutesSince = (from) => (Date.now() - from) / 60_000;

export function unitsPresent(units, root) {
  const present = new Set(allUnits(trackedAppleFiles(root), reader(root)));
  return units.filter((unit) =>
    kindOf(unit) !== "ui" && kindOf(unit) !== "e2e"
      ? true
      : present.has(unit) || unit.endsWith(":*"),
  );
}

const shell = (command, args, cwd) =>
  spawnSync(command, args, { cwd, stdio: "inherit", env: process.env }).status === 0;

export function createProbe({
  root,
  work,
  simulator,
  git = gitIn(root),
  run = shell,
  suite = runUnits,
  log = (line) => process.stdout.write(`${line}\n`),
}) {
  const source = path.join(work, "source");
  const derived = path.join(work, "derived");
  const scripts = path.join(root, "clients/apple/scripts");
  const built = new Map();
  let lock = null;
  const checkout = (sha) => {
    if (existsSync(source)) gitIn(source)(["checkout", "--quiet", "--force", "--detach", sha]);
    else git(["worktree", "add", "--quiet", "--detach", source, sha]);
  };
  const build = (sha) => {
    if (built.get("sha") !== sha) {
      checkout(sha);
      built.set("sha", sha);
      built.set("ok", run(path.join(scripts, "suite-build.sh"), [source, derived], root));
    }
    return built.get("ok");
  };
  const dependencies = () => {
    const wanted = readFileSync(path.join(source, "package-lock.json"), "utf8");
    if (wanted === lock) return;
    if (!run("npm", ["ci", "--no-audit", "--no-fund"], source))
      throw new Error("MAIN_IPHONE_PROBE_DEPENDENCIES");
    lock = wanted;
  };
  let simulatorUsed = false;
  const unusedSimulator = () => {
    if (simulatorUsed && !run(path.join(scripts, "empty-simulator.sh"), [simulator], root))
      throw new Error("MAIN_IPHONE_PROBE_SIMULATOR");
    simulatorUsed = true;
  };
  let count = 0;
  return async (sha, units) => {
    count += 1;
    const ok = build(sha);
    if (units.every((unit) => unit === BUILD_UNIT)) {
      log(`MAIN_IPHONE_PROBE ${sha} build=${ok}`);
      return { [BUILD_UNIT]: ok ? "fine" : "red" };
    }
    if (!ok) throw new Error(`MAIN_IPHONE_PROBE_BUILD ${sha}`);
    const present = unitsPresent(units, source);
    if (present.some((unit) => kindOf(unit) === "e2e")) dependencies();
    if (present.length > 0) unusedSimulator();
    const results =
      present.length === 0
        ? []
        : await suite({
            units: present,
            root: source,
            derived,
            simulator,
            work: path.join(work, `probe-${count}`),
            limitMs: PROBE_MINUTES * 60_000,
          });
    const states = new Map(results.map(({ unit, state }) => [unit, state]));
    const answers = Object.fromEntries(
      units
        .filter((unit) => states.get(unit) !== "left")
        .map((unit) => [unit, states.get(unit) === "failed" ? "red" : "fine"]),
    );
    log(
      `MAIN_IPHONE_PROBE ${sha} asked=${units.length} present=${present.length} answered=${Object.keys(answers).length} red=${Object.values(answers).filter((answer) => answer === "red").length}`,
    );
    return answers;
  };
}

export function rememberedProbe({ answers, probe, mayGoOn, save }) {
  return async (commit, units) => {
    const known = () => answers[commit] ?? {};
    for (;;) {
      const missing = units.filter((unit) => !known()[unit]);
      if (missing.length === 0) return new Set(units.filter((unit) => known()[unit] === "red"));
      if (!(await mayGoOn())) throw new SearchPaused();
      const found = await probe(commit, missing);
      if (Object.keys(found).length === 0) throw new Error(`MAIN_IPHONE_PROBE_NO_ANSWER ${commit}`);
      answers[commit] = { ...known(), ...found };
      save();
    }
  };
}

export async function searchOnward({ units, base, merges, before, probe, mayGoOn, write }) {
  const started = Date.now();
  const spent = () => (before?.spentMinutes ?? 0) + minutesSince(started);
  const answers = structuredClone(before?.answers ?? {});
  const progress = (found) => ({
    answers,
    found: found ?? [],
    finished: found !== null,
    spentMinutes: Math.round(spent()),
  });
  write(progress(null));
  try {
    const found = await locateUnits({
      units,
      base,
      merges,
      probe: rememberedProbe({ answers, probe, mayGoOn, save: () => write(progress(null)) }),
      timeLeft: () => spent() < SEARCH_MINUTES,
    });
    write(progress(found));
    return found;
  } catch (error) {
    if (error instanceof SearchPaused) return null;
    throw error;
  }
}

export function mayStillUse({ looked, started = Date.now(), log }) {
  let first = true;
  return async () => {
    if (first) {
      first = false;
      return true;
    }
    if (minutesSince(started) > MACHINE_MINUTES) return false;
    const { waiting } = await looked();
    if (waiting.length > 0) log(`MAIN_IPHONE_SEARCH_YIELDS runs=${waiting.join(",")}`);
    return waiting.length === 0;
  };
}

async function main() {
  const { base, head, before, onlyPackages } = JSON.parse(process.env.SEARCH);
  const [units, out, simulator] = [
    JSON.parse(process.argv[2] ?? "[]"),
    process.argv[3],
    process.argv[4],
  ];
  if (units.length === 0 || !out || !simulator) {
    process.stderr.write(
      "usage: main-iphone-locate.mjs <units json> <out directory> <simulator>, with SEARCH in the environment\n",
    );
    process.exit(64);
  }
  mkdirSync(out, { recursive: true });
  const log = (line) => process.stdout.write(`${line}\n`);
  const root = process.cwd();
  const merges = suspectsFor(units, mergesBetween(base, head, gitIn(root)));
  log(
    `MAIN_IPHONE_SUSPECTS ${merges.length} ${merges.map((merge) => merge.pull ?? merge.sha.slice(0, 9)).join(" ")}`,
  );
  const found = await searchOnward({
    units,
    base,
    merges,
    before,
    probe: createProbe({ root, work: path.join(out, "probe"), simulator }),
    mayGoOn: mayStillUse({
      log,
      looked: () => macQueue({ repo: process.env.GITHUB_REPOSITORY, onlyPackages }),
    }),
    write: (progress) =>
      writeFileSync(path.join(out, "results.json"), `${JSON.stringify(progress, null, 2)}\n`),
  });
  if (found === null) log("MAIN_IPHONE_SEARCH_PAUSED another machine goes on from here");
  for (const entry of found ?? [])
    log(`MAIN_IPHONE_LOCATED ${entry.unit} ${entry.culprit?.sha ?? "none"} ${entry.why}`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  await main();
  process.exit();
}
