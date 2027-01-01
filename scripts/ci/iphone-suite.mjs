import { spawn, spawnSync } from "node:child_process";
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { describeCrash, findCrashes } from "../../clients/apple/scripts/app-crashes.mjs";
import { APPLE_ROOT } from "./apple-audit-scenes.mjs";
import { featureUiTests, functionsOf, UI_TEST_TARGET } from "./apple-ui-tests.mjs";

export const END_TO_END_FILE = "clients/apple/App/UITests/EndToEndTests.swift";
export const SCROLL_UNIT = "scroll";
export const BUILD_UNIT = "build";
export const WHOLE_END_TO_END = "e2e:*";
const END_TO_END_PREFIX = "e2e:";
const END_TO_END_LOG = "ios-e2e/test.log";
const UI_PREFIX = "ui:";

export function kindOf(unit) {
  if (unit === SCROLL_UNIT || unit === BUILD_UNIT) return unit;
  if (unit.startsWith(END_TO_END_PREFIX)) return "e2e";
  if (unit.startsWith(UI_PREFIX)) return "ui";
  throw new Error(`IPHONE_SUITE_UNKNOWN_UNIT ${unit}`);
}

export const testId = (unit) => unit.slice(unit.indexOf(":") + 1);

export function allUnits(files, read, { client = true, e2e = true } = {}) {
  const units = [];
  if (client) {
    for (const test of featureUiTests(files, read)) units.push(`${UI_PREFIX}${test.id}`);
    units.push(SCROLL_UNIT);
  }
  if (e2e)
    for (const name of functionsOf(read(END_TO_END_FILE)).keys())
      if (name.startsWith("test"))
        units.push(`${END_TO_END_PREFIX}${UI_TEST_TARGET}/EndToEndTests/${name}`);
  return units;
}

export const PIECE_MINUTES = 17;
const UNKNOWN_SECONDS = 60;

export function splitUnits(units, seconds = {}) {
  const known = Object.values(seconds).filter(Number.isFinite);
  const typical =
    known.length > 0 ? known.sort((a, b) => a - b)[Math.floor(known.length / 2)] : UNKNOWN_SECONDS;
  const cost = (unit) => seconds[unit] ?? typical;
  const backend = units.filter((unit) => kindOf(unit) === "e2e");
  const rest = units.filter((unit) => kindOf(unit) !== "e2e");
  return [rest, backend].flatMap((group) => pieces(group, cost));
}

function pieces(units, cost) {
  const total = units.reduce((sum, unit) => sum + cost(unit), 0);
  const parts = Array.from({ length: Math.ceil(total / (PIECE_MINUTES * 60)) }, () => ({
    units: [],
    load: 0,
  }));
  const longestFirst = [...units].sort((a, b) => cost(b) - cost(a) || a.localeCompare(b));
  for (const unit of longestFirst) {
    const lightest = parts.reduce((one, other) => (other.load < one.load ? other : one));
    lightest.units.push(unit);
    lightest.load += cost(unit);
  }
  return parts.map((part) => part.units);
}

const CASE =
  /Test Case '-\[(\w+)\.(\w+) (\w+)\]' (started|passed|failed|skipped)(?:.*?\(([\d.]+) seconds\))?/gu;

export function testOutcomes(log) {
  const outcomes = new Map();
  for (const [, target, owner, name, event, seconds] of log.matchAll(CASE)) {
    const id = `${target}/${owner}/${name}`;
    const before = outcomes.get(id);
    if (event === "started") {
      if (!before) outcomes.set(id, { state: "failed", why: "没有跑完" });
      continue;
    }
    if (before && before.state === "failed" && before.why === undefined) continue;
    outcomes.set(id, {
      state: event,
      ...(seconds === undefined ? {} : { seconds: Number(seconds) }),
    });
  }
  return outcomes;
}

export function judgeTests(units, log, status) {
  const outcomes = testOutcomes(log);
  const results = units.map((unit) => ({
    unit,
    ...(outcomes.get(testId(unit)) ??
      (status === 0 ? { state: "absent" } : { state: "failed", why: "没有轮到跑" })),
  }));
  return results;
}

export function judgePullRequestTests(units, log, { status, outOfTime }) {
  const outcomes = testOutcomes(log);
  return units.map((unit) => {
    const outcome = outcomes.get(testId(unit));
    if (outOfTime && (!outcome || outcome.why !== undefined)) return { unit, state: "left" };
    if (!outcome && status === 0) return { unit, state: "failed", why: "没有这条测试" };
    return { unit, ...(outcome ?? judgeTests([unit], log, status)[0]) };
  });
}

export const leaveUnfinished = (results) =>
  results.map((result) =>
    result.state === "failed" && result.why !== undefined
      ? { unit: result.unit, state: "left" }
      : result,
  );

export function judgeEndToEnd(units, log, status) {
  const whole = units.includes(WHOLE_END_TO_END);
  const results = whole
    ? [...testOutcomes(log)].map(([id, outcome]) => ({
        unit: `${END_TO_END_PREFIX}${id}`,
        ...outcome,
      }))
    : judgeTests(units, log, status);
  if (whole)
    results.push(
      status === 0
        ? { unit: WHOLE_END_TO_END, state: "passed" }
        : { unit: WHOLE_END_TO_END, state: "failed", why: "整步检查没过" },
    );
  else if (status !== 0 && results.every((result) => result.state !== "failed"))
    results.push({
      unit: WHOLE_END_TO_END,
      state: "failed",
      why: "每条用例都过了，但整步的检查没过（主线程卡顿、证书校验或浏览器请求超时）",
    });
  return results;
}

export const SCROLL_ARGUMENTS = [
  "--loads",
  "baseline,realistic,sheet-her,sheet-stack,sheet-memory,sheet-memory-still,sheet-models-still,idle-realistic-still,idle-background,feed-redraw,feed-step,feed-progress,feed-other,feed-work",
  "--runs",
  "3",
  "--max-worst-ms",
  "2000",
  "--baseline",
  "baseline",
  "--max-over-baseline",
  "realistic=600,sheet-memory-still=150,sheet-models-still=150",
  "--max-main-cpu",
  "idle-realistic-still=30,idle-background=120",
  "--max-count",
  "realistic.answerLayoutsBuiltWhileShowing=0,realistic.mostSizingsOfOneRow=1,realistic.mostRowsBuiltForOlder=2,realistic.jumpButtonsBuilt=0,sheet-memory.cellConfigures=0,sheet-memory.cellSizings=0,sheet-memory.pageBuilds=0,sheet-her.pageBuilds=0,sheet-memory.chatViewBuilds=1,sheet-stack.coveredPageBuilds=0,feed-other.chatViewBuilds=0,feed-other.listUpdates=0,feed-other.chatPartBuilds=0,feed-redraw.chatPartBuilds=0,feed-step.chatViewBuilds=0,feed-step.listChanges=0,feed-step.chatPartBuilds=0,feed-progress.chatViewBuilds=0,feed-progress.listChanges=0,feed-progress.chatPartBuilds=0,feed-work.chatViewBuilds=0",
];

const CRASH_REPORTS = path.join(homedir(), "Library/Logs/DiagnosticReports");
const CRASH_REPORT_WRITTEN_WITHIN_MS = 60_000;

export function blameCrashes(results, steps, crashes) {
  const blamed = results.map((result) => ({ ...result }));
  for (const { file, crash } of crashes) {
    const at = Date.parse(crash.at);
    const step = steps.findLast((each) => each.from <= at) ?? steps[0];
    const test = step.started.findLast((each) => each.at <= at) ?? step.started[0];
    const unit = test ? `${step.prefix}${test.id}` : step.unit;
    const why = `App 闪退：${crash.exception}（${path.basename(file)}）`;
    const known = blamed.find((result) => result.unit === unit);
    if (known) Object.assign(known, { state: "failed", why });
    else blamed.push({ unit, state: "failed", why });
  }
  return blamed;
}

const STARTED = /Test Case '-\[(\w+)\.(\w+) (\w+)\]' started/u;

const INTERESTING =
  /UI_|error:|Test Case .* (?:passed|failed)|\*\* TEST|IOS_E2E|SCROLL_|E2E_[A-Z_]+_MS/u;

export function stream(command, args, { cwd, env, logFile, limitMs }) {
  if (limitMs !== undefined && limitMs <= 0)
    return Promise.resolve({ status: 1, log: "IPHONE_SUITE_NO_TIME_LEFT\n", outOfTime: true });
  return new Promise((resolve) => {
    let log = "";
    let line = "";
    let outOfTime = false;
    const started = [];
    const child = spawn(command, args, {
      cwd,
      env: { ...process.env, ...env },
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    });
    const alarm =
      limitMs === undefined
        ? null
        : setTimeout(() => {
            outOfTime = true;
            process.stdout.write(`IPHONE_SUITE_OUT_OF_TIME ${command} ${args[0]}\n`);
            try {
              process.kill(-child.pid, "SIGKILL");
            } catch {
              child.kill("SIGKILL");
            }
          }, limitMs);
    const take = (chunk) => {
      const text = chunk.toString("utf8");
      log += text;
      const lines = (line + text).split("\n");
      line = lines.pop();
      for (const each of lines) {
        const test = STARTED.exec(each);
        if (test) started.push({ id: test.slice(1).join("/"), at: Date.now() });
        if (INTERESTING.test(each)) process.stdout.write(`${each}\n`);
      }
    };
    child.stdout.on("data", take);
    child.stderr.on("data", take);
    child.on("error", (error) => resolve({ status: 1, log: `${log}${error.message}\n`, started }));
    child.on("close", (code) => {
      clearTimeout(alarm);
      if (logFile) writeFileSync(logFile, log);
      resolve({ status: code ?? 1, log, outOfTime, started });
    });
  });
}

export function sampleBusyApp({ root, work, platform = process.platform, start = spawn }) {
  if (platform !== "darwin") return () => {};
  const child = start(
    "bash",
    ["clients/apple/scripts/sample-busy-app.sh", path.join(work, "busy-samples")],
    { cwd: root, stdio: "ignore", detached: true },
  );
  child.on("error", () => {});
  return () => {
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      child.kill("SIGKILL");
    }
  };
}

export function xctestrunIn(products) {
  const found = spawnSync("find", [products, "-maxdepth", "1", "-name", "Himawari_*.xctestrun"], {
    encoding: "utf8",
  })
    .stdout.split("\n")
    .filter(Boolean);
  if (found.length === 0) throw new Error(`IPHONE_SUITE_NO_XCTESTRUN ${products}`);
  return found[0];
}

export function failureMessages(bundle, run = spawnSync) {
  const read = run(
    "xcrun",
    ["xcresulttool", "get", "test-results", "tests", "--path", bundle, "--compact"],
    { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 },
  );
  if (read.status !== 0) return [];
  const messages = new Set();
  const walk = (node, name) => {
    for (const child of node.children ?? []) {
      if (child.nodeType === "Failure Message") messages.add(`${name} :: ${child.name}`);
      walk(child, child.nodeType === "Test Case" ? child.name : name);
    }
  };
  try {
    for (const plan of JSON.parse(read.stdout).testNodes ?? []) walk(plan, "");
  } catch {
    return [];
  }
  return [...messages].sort().slice(0, 100);
}

export async function runUnits({
  units,
  root,
  derived,
  simulator,
  work,
  run = stream,
  limitMs,
  pullRequest = false,
  crashesSince = (since) => findCrashes(CRASH_REPORTS, since),
  crashReportWaitMs = CRASH_REPORT_WRITTEN_WITHIN_MS,
}) {
  const deadline = limitMs === undefined ? undefined : Date.now() + limitMs - crashReportWaitMs;
  const left = () => (deadline === undefined ? undefined : deadline - Date.now());
  mkdirSync(work, { recursive: true });
  const products = path.join(derived, "Build/Products");
  const xctestrun = xctestrunIn(products);
  const results = [];
  const steps = [];
  const watched = async (prefix, unit, go) => {
    const from = Date.now();
    const outcome = await go();
    steps.push({ prefix, unit, from, to: Date.now(), started: outcome.started ?? [] });
    return outcome;
  };
  const timed = async (go) => {
    const started = Date.now();
    const outcome = await go();
    return { ...outcome, seconds: Math.round((Date.now() - started) / 1000) };
  };
  const settled = (judged, outOfTime) => (outOfTime ? leaveUnfinished(judged) : judged);
  const ui = units.filter((unit) => kindOf(unit) === "ui");
  if (ui.length > 0) {
    const stopSampling = sampleBusyApp({ root, work });
    const { status, log, outOfTime } = await watched(UI_PREFIX, ui[0], () =>
      run(
        "xcodebuild",
        [
          "test-without-building",
          "-xctestrun",
          xctestrun,
          "-destination",
          `id=${simulator}`,
          ...ui.map((unit) => `-only-testing:${testId(unit)}`),
          "-resultBundlePath",
          path.join(work, "ui.xcresult"),
        ],
        { cwd: root, logFile: path.join(work, "ui.log"), limitMs: left() },
      ),
    );
    stopSampling();
    results.push(
      ...(pullRequest
        ? judgePullRequestTests(ui, log, { status, outOfTime })
        : settled(judgeTests(ui, log, status), outOfTime)),
    );
    if (status !== 0)
      for (const message of failureMessages(path.join(work, "ui.xcresult")))
        process.stdout.write(`UI_TEST_FAILURE ${message}\n`);
  }
  if (units.includes(SCROLL_UNIT)) {
    const { status, seconds } = await timed(() =>
      watched("", SCROLL_UNIT, () =>
        run(
          "bash",
          [
            "clients/apple/scripts/scroll-bench.sh",
            "--app",
            path.join(products, "Debug-iphonesimulator/Himawari.app"),
            ...SCROLL_ARGUMENTS,
            "--out",
            path.join(work, "scroll"),
          ],
          { cwd: root, logFile: path.join(work, "scroll.log"), limitMs: left() },
        ),
      ),
    );
    results.push({ unit: SCROLL_UNIT, state: status === 0 ? "passed" : "failed", seconds });
  }
  const e2e = units.filter((unit) => kindOf(unit) === "e2e");
  if (e2e.length > 0) {
    const whole = e2e.includes(WHOLE_END_TO_END);
    const { status, log, outOfTime } = await watched(END_TO_END_PREFIX, e2e[0], () =>
      run("bash", ["clients/apple/scripts/e2e.sh"], {
        cwd: root,
        env: {
          HIMAWARI_E2E_SIMULATOR: simulator,
          HIMAWARI_E2E_DERIVED: derived,
          HIMAWARI_E2E_XCTESTRUN: xctestrun,
          HIMAWARI_E2E_WORK: work,
          ...(whole ? {} : { HIMAWARI_E2E_ONLY: e2e.map(testId).join(" ") }),
        },
        logFile: path.join(work, "e2e.log"),
        limitMs: left(),
      }),
    );
    const seen = outOfTime ? `${log}\n${reader(work)(END_TO_END_LOG)}` : log;
    results.push(
      ...(pullRequest
        ? judgePullRequestTests(e2e, seen, { status, outOfTime })
        : settled(judgeEndToEnd(e2e, seen, status), outOfTime)),
    );
  }
  if (steps.length === 0) return results;
  await pause(Math.max(0, steps.at(-1).to + crashReportWaitMs - Date.now()));
  const crashes = crashesSince(steps[0].from);
  if (crashes.length > 0) mkdirSync(path.join(work, "app-crashes"), { recursive: true });
  for (const { file, crash } of crashes) {
    copyFileSync(file, path.join(work, "app-crashes", path.basename(file)));
    const lines = describeCrash(path.basename(file), crash);
    process.stdout.write(`${lines.join("\n")}\n::error title=App 闪退::${lines[0]}\n`);
  }
  return blameCrashes(results, steps, crashes);
}

export const failing = (results) =>
  results.filter((result) => result.state === "failed").map((result) => result.unit);

export const unfinished = (results) =>
  results.filter((result) => result.state === "left").map((result) => result.unit);

export function reader(root) {
  return (file) => {
    try {
      return readFileSync(path.join(root, file), "utf8");
    } catch {
      return "";
    }
  };
}

export function trackedAppleFiles(root) {
  return spawnSync("git", ["ls-files", "-z", "--", APPLE_ROOT], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  })
    .stdout.split("\0")
    .filter(Boolean);
}

function option(name) {
  const at = process.argv.indexOf(name);
  return at > 0 ? process.argv[at + 1] : undefined;
}

export function suiteReport({ results, known, pullRequest = false }) {
  const failed = failing(results);
  const left = unfinished(results);
  const lines = [
    ...results
      .filter((each) => each.state === "failed")
      .map(
        ({ unit, why }) =>
          `IPHONE_SUITE_FAILED ${unit} ${why ?? ""}${known.has(unit) ? "（已知，等修）" : ""}`,
      ),
    ...left.map((unit) =>
      pullRequest
        ? `::notice title=ui-test-left-for-main::UI_TEST_LEFT_FOR_MAIN ${unit} 时间不够没跑，合并后的整套测试会跑`
        : `IPHONE_SUITE_LEFT ${unit} 时间用完没跑完，换一台机器再跑`,
    ),
    `IPHONE_SUITE ran=${results.length - left.length} failed=${failed.length} left=${left.length} known=${failed.filter((unit) => known.has(unit)).length}`,
  ];
  const again = pullRequest ? failed : [...failed, ...left];
  return {
    lines,
    failed: failed.length,
    exitCode: again.every((unit) => known.has(unit)) ? 0 : 1,
  };
}

async function main() {
  const units = JSON.parse(option("--units") ?? "[]");
  const known = new Set(JSON.parse(option("--known") ?? "[]"));
  const out = option("--out");
  const derived = option("--derived");
  const simulator = option("--simulator");
  if (units.length === 0 || !out || !derived || !simulator) {
    process.stderr.write(
      "usage: iphone-suite.mjs --units <json> --derived <dir> --simulator <udid> --out <dir> [--known <json>] [--minutes <n>] [--pull-request-until <epoch seconds>]\n",
    );
    process.exit(64);
  }
  if (!existsSync(out)) mkdirSync(out, { recursive: true });
  const until = option("--pull-request-until");
  const limitMs =
    until === undefined
      ? Number(option("--minutes") ?? Number.NaN) * 60_000
      : Number(until) * 1000 - Date.now();
  const results = await runUnits({
    units,
    root: process.cwd(),
    derived,
    simulator,
    work: out,
    pullRequest: until !== undefined,
    ...(Number.isFinite(limitMs) ? { limitMs } : {}),
  });
  writeFileSync(path.join(out, "results.json"), `${JSON.stringify(results, null, 2)}\n`);
  const { lines, failed, exitCode } = suiteReport({
    results,
    known,
    pullRequest: until !== undefined,
  });
  process.stdout.write(`${lines.join("\n")}\n`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `failed=${failed}\n`);
  process.exitCode = exitCode;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main();
