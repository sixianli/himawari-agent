import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  allUnits,
  BUILD_UNIT,
  failing,
  kindOf,
  reader,
  runUnits,
  trackedAppleFiles,
} from "./iphone-suite.mjs";
import { gitIn, locateUnits, mergesBetween, suspectsFor } from "./main-iphone.mjs";

const PROBE_MINUTES = 40;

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
  let count = 0;
  return async (sha, units) => {
    count += 1;
    const ok = build(sha);
    if (units.every((unit) => unit === BUILD_UNIT)) {
      log(`MAIN_IPHONE_PROBE ${sha} build=${ok}`);
      return new Set(ok ? [] : units);
    }
    if (!ok) throw new Error(`MAIN_IPHONE_PROBE_BUILD ${sha}`);
    const present = unitsPresent(units, source);
    if (present.some((unit) => kindOf(unit) === "e2e")) dependencies();
    const results =
      present.length === 0
        ? []
        : await suite({
            units: present,
            root: source,
            derived,
            simulator,
            work: path.join(work, `probe-${count}`),
          });
    const red = failing(results).filter((unit) => units.includes(unit));
    log(
      `MAIN_IPHONE_PROBE ${sha} asked=${units.length} present=${present.length} red=${red.length}`,
    );
    return new Set(red);
  };
}

async function main() {
  const plan = JSON.parse(process.env.PLAN);
  const [asked, out, derived, simulator] = [
    JSON.parse(process.argv[2] ?? "[]"),
    process.argv[3],
    process.argv[4],
    process.argv[5],
  ];
  if (asked.length === 0 || !out || !derived || !simulator) {
    process.stderr.write(
      "usage: main-iphone-locate.mjs <units json> <out directory> <derived data of the tested commit> <simulator>, with PLAN in the environment\n",
    );
    process.exit(64);
  }
  mkdirSync(out, { recursive: true });
  const minutes = Number(process.env.LOCATE_MINUTES ?? 150);
  const deadline = Date.now() + minutes * 60_000;
  const root = process.cwd();
  const onlyBuild = asked.includes(BUILD_UNIT);
  const probe = createProbe({ root, work: path.join(out, "probe"), simulator });
  const recheck = onlyBuild
    ? [
        {
          unit: BUILD_UNIT,
          state: (await probe(plan.head, [BUILD_UNIT])).has(BUILD_UNIT) ? "failed" : "passed",
        },
      ]
    : await runUnits({
        units: asked,
        root,
        derived,
        simulator,
        work: path.join(out, "recheck"),
      });
  const units = failing(recheck);
  const write = (found) =>
    writeFileSync(
      path.join(out, "results.json"),
      `${JSON.stringify({ recheck, found }, null, 2)}\n`,
    );
  write([]);
  if (units.length === 0) {
    process.stdout.write("MAIN_IPHONE_LOCATED nothing-still-red\n");
    return;
  }
  const merges = suspectsFor(units, mergesBetween(plan.base, plan.head, gitIn(root)));
  process.stdout.write(
    `MAIN_IPHONE_SUSPECTS ${merges.length} ${merges.map((merge) => merge.pull ?? merge.sha.slice(0, 9)).join(" ")}\n`,
  );
  const found = await locateUnits({
    units,
    base: plan.base,
    merges,
    probe,
    timeLeft: () => deadline - Date.now() > PROBE_MINUTES * 60_000,
  });
  write(found);
  for (const entry of found)
    process.stdout.write(
      `MAIN_IPHONE_LOCATED ${entry.unit} ${entry.culprit?.sha ?? "none"} ${entry.why}\n`,
    );
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  await main();
  process.exit();
}
