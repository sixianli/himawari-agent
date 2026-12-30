import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { availableParallelism, totalmem } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { integrationWorkerLimits, testWorkerCount } from "./ci/test-concurrency.mjs";

export const FAILED_OUTPUT_BUDGET = 100;
export const STEP_TAIL_BYTES = 64 * 1024;
export const STEP_MEMORY_BYTES = 3 * 1024 ** 3;
export const GATHERED_TESTS = "check:tests";
export const RUNS_AFTER_THE_REST = new Set(["check:core-change-tests", GATHERED_TESTS]);
const TEST_RUN = /^vitest run --config vitest\.workspace\.ts(?<rest>(?: \S+)+)$/u;

export function checkConcurrency({ cpus = availableParallelism(), memoryBytes = totalmem() } = {}) {
  return Math.max(1, Math.min(cpus, Math.floor(memoryBytes / STEP_MEMORY_BYTES)));
}

export function stepEnvironment(
  concurrency,
  { cpus = availableParallelism(), memoryBytes = totalmem(), environment = process.env } = {},
) {
  const workers = testWorkerCount(
    { fileParallelism: true, workerLimits: integrationWorkerLimits },
    {
      availableCpus: Math.max(1, Math.floor(cpus / concurrency)),
      memoryBytes: Math.floor(memoryBytes / concurrency),
    },
  );
  return { ...environment, VITEST_MAX_WORKERS: String(workers) };
}

export function slowestSteps(seconds, count = 10) {
  return [...seconds]
    .sort(([, one], [, other]) => other - one)
    .slice(0, count)
    .map(([name, taken]) => `${name}=${Math.round(taken)}s`)
    .join(" ");
}

export function stepNames(stepsCommand) {
  return stepsCommand.split(" && ").map((step) => {
    const match = /^npm run (\S+)$/.exec(step.trim());
    if (!match) throw new Error(`CHECK_STEP_NOT_AN_NPM_SCRIPT: ${step}`);
    return match[1];
  });
}

export function checkArguments(names, args) {
  const chosen = { "--except": [], "--tests-elsewhere": [] };
  let option;
  for (const value of args) {
    if (value in chosen) option = value;
    else if (option) chosen[option].push(value);
    else throw new Error(`CHECK_ARGUMENT_UNKNOWN ${args.join(" ")}`);
  }
  const skipped = chosen["--except"];
  if (
    (args.includes("--except") && skipped.length === 0) ||
    skipped.some((name) => !names.includes(name))
  )
    throw new Error(`CHECK_ARGUMENT_UNKNOWN ${args.join(" ")}`);
  return {
    names: names.filter((name) => !skipped.includes(name)),
    testsElsewhere: chosen["--tests-elsewhere"],
  };
}

function testRun(segment) {
  const words = TEST_RUN.exec(segment.trim())?.groups.rest.trim().split(" ");
  if (!words) return undefined;
  const run = { projects: [], files: [], picksCases: false };
  const rest = words.values();
  for (const word of rest) {
    if (word === "--project") run.projects.push(rest.next().value);
    else if (word === "-t") run.picksCases = rest.next().value !== undefined;
    else if (word.startsWith("-")) return undefined;
    else run.files.push(word);
  }
  return run.projects.length > 0 && run.files.length > 0 ? run : undefined;
}

function belongsTo(project, file) {
  return (
    project.include.some((glob) => path.matchesGlob(file, glob)) &&
    !project.exclude.some((glob) => path.matchesGlob(file, glob))
  );
}

export function gatherTests(names, scripts, testProjects, testsElsewhere = []) {
  const unknown = testsElsewhere.filter((id) => !testProjects.some((project) => project.id === id));
  if (unknown.length > 0) throw new Error(`CHECK_TEST_PROJECT_UNKNOWN ${unknown.join(" ")}`);
  const elsewhere = testProjects.filter(({ id }) => testsElsewhere.includes(id));
  const steps = [];
  const projects = new Set();
  const files = new Set();
  const left = new Set();
  for (const name of names) {
    const kept = scripts[name].split(" && ").filter((segment) => {
      const run = testRun(segment);
      if (!run) return true;
      const here = run.files.filter(
        (file) => !elsewhere.some((project) => belongsTo(project, file)),
      );
      for (const file of run.files) if (!here.includes(file)) left.add(file);
      if (here.length === 0) return false;
      if (run.picksCases) return true;
      for (const project of run.projects) projects.add(project);
      for (const file of here) files.add(file);
      return false;
    });
    if (kept.length > 0) steps.push({ name, command: kept.join(" && ") });
  }
  if (files.size > 0)
    steps.push({
      name: GATHERED_TESTS,
      command: [
        "vitest run --config vitest.workspace.ts",
        ...[...projects].sort().map((project) => `--project ${project}`),
        ...[...files].sort(),
      ].join(" "),
    });
  return { steps, gathered: [...files].sort(), left: [...left].sort() };
}

export function lastLines(text, count) {
  if (count <= 0) return [];
  const trimmed = text.replace(/\n+$/u, "");
  return trimmed === "" ? [] : trimmed.split("\n").slice(-count);
}

export async function runAllChecks(
  names,
  run,
  log = console.log,
  { concurrency = 1, afterTheRest = new Set() } = {},
) {
  const results = new Array(names.length);
  const steps = [...names.entries()];
  const waiting = steps.filter(([, name]) => !afterTheRest.has(name)).values();
  const last = steps.filter(([, name]) => afterTheRest.has(name)).values();
  const worker = async (queue, alone) => {
    for (const [position, name] of queue) {
      const result = await run(name, { alone });
      results[position] = {
        name,
        output: "",
        ...(typeof result === "number" ? { status: result } : result),
      };
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(concurrency, names.length) }, () => worker(waiting, false)),
  );
  await worker(last, true);
  const failures = results.filter(({ status }) => status !== 0);
  if (failures.length === 0) {
    log(`CHECK_ALL_PASSED ${names.length} steps`);
    return 0;
  }
  for (const { name, status } of failures) log(`CHECK_FAILED ${name} exit=${status}`);
  log(`CHECK_SUMMARY ${failures.length} of ${names.length} steps failed`);
  const share = Math.floor((FAILED_OUTPUT_BUDGET - failures.length) / failures.length);
  if (share < 1) return 1;
  for (const { name, output } of failures) {
    const tail = lastLines(output, share);
    if (tail.length === 0) continue;
    log(`CHECK_FAILED_OUTPUT ${name} last ${tail.length} lines`);
    for (const line of tail) log(line);
  }
  return 1;
}

export function prefixedLines(name, write) {
  let rest = "";
  const print = (lines) => {
    if (lines.length) write(lines.map((line) => `[${name}] ${line}\n`).join(""));
  };
  return {
    write(text) {
      const lines = (rest + text).split("\n");
      rest = lines.pop();
      print(lines);
    },
    end() {
      print(rest === "" ? [] : [rest]);
      rest = "";
    },
  };
}

export function runStep(
  command,
  args,
  { cwd, env = process.env, shell = false, write = (text) => process.stdout.write(text) } = {},
) {
  return new Promise((resolve) => {
    let tail = "";
    const keep = (text) => {
      write(text);
      tail = (tail + text).slice(-STEP_TAIL_BYTES);
    };
    const child = spawn(command, args, { cwd, env, shell, stdio: ["inherit", "pipe", "pipe"] });
    for (const stream of [child.stdout, child.stderr]) stream.setEncoding("utf8").on("data", keep);
    child.on("error", (error) => resolve({ status: 1, output: `${tail}${error.message}\n` }));
    child.on("close", (code) => resolve({ status: code ?? 1, output: tail }));
  });
}

async function main() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const readJson = (file) => JSON.parse(readFileSync(path.join(root, file), "utf8"));
  const { scripts } = readJson("package.json");
  const { names, testsElsewhere } = checkArguments(
    stepNames(scripts["check:steps"]),
    process.argv.slice(2),
  );
  const { steps, gathered, left } = gatherTests(
    names,
    scripts,
    readJson("ci/policy.json").testProjects,
    testsElsewhere,
  );
  console.log(
    `CHECK_TESTS gathered=${gathered.length} left_to_other_jobs=${left.length} projects=${testsElsewhere.join(",") || "none"}`,
  );
  const commands = new Map(steps.map(({ name, command }) => [name, command]));
  const concurrency = checkConcurrency();
  const PATH = `${path.join(root, "node_modules/.bin")}${path.delimiter}${process.env.PATH}`;
  const env = { ...stepEnvironment(concurrency), PATH };
  const wholeMachine = { ...stepEnvironment(1), PATH };
  const seconds = new Map();
  const status = await runAllChecks(
    [...commands.keys()],
    async (name, { alone }) => {
      const started = performance.now();
      const lines = prefixedLines(name, (text) => process.stdout.write(text));
      const result = await runStep(commands.get(name), [], {
        cwd: root,
        env: alone ? wholeMachine : env,
        shell: true,
        write: lines.write,
      });
      lines.end();
      seconds.set(name, (performance.now() - started) / 1000);
      return result;
    },
    console.log,
    { concurrency, afterTheRest: RUNS_AFTER_THE_REST },
  );
  console.log(
    `CHECK_SLOWEST steps=${concurrency} workers=${env.VITEST_MAX_WORKERS} ${slowestSteps(seconds)}`,
  );
  return status;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main();
}
