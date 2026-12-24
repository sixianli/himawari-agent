import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { availableParallelism, totalmem } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { integrationWorkerLimits, testWorkerCount } from "./ci/test-concurrency.mjs";

export const FAILED_OUTPUT_BUDGET = 100;
export const STEP_TAIL_BYTES = 64 * 1024;
export const STEP_MEMORY_BYTES = 3 * 1024 ** 3;
export const RUNS_AFTER_THE_REST = new Set(["check:core-change-tests"]);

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

export function withoutSteps(names, args) {
  if (args.length === 0) return names;
  const [option, ...skipped] = args;
  const unknown = skipped.filter((name) => !names.includes(name));
  if (option !== "--except" || skipped.length === 0 || unknown.length > 0)
    throw new Error(`CHECK_ARGUMENT_UNKNOWN ${args.join(" ")}`);
  return names.filter((name) => !skipped.includes(name));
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
  { cwd, env = process.env, write = (text) => process.stdout.write(text) } = {},
) {
  return new Promise((resolve) => {
    let tail = "";
    const keep = (text) => {
      write(text);
      tail = (tail + text).slice(-STEP_TAIL_BYTES);
    };
    const child = spawn(command, args, { cwd, env, stdio: ["inherit", "pipe", "pipe"] });
    for (const stream of [child.stdout, child.stderr]) stream.setEncoding("utf8").on("data", keep);
    child.on("error", (error) => resolve({ status: 1, output: `${tail}${error.message}\n` }));
    child.on("close", (code) => resolve({ status: code ?? 1, output: tail }));
  });
}

async function main() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const manifest = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
  const names = withoutSteps(stepNames(manifest.scripts["check:steps"]), process.argv.slice(2));
  const npm = process.platform === "win32" ? "npm.cmd" : "npm";
  const concurrency = checkConcurrency();
  const env = stepEnvironment(concurrency);
  const wholeMachine = stepEnvironment(1);
  const seconds = new Map();
  const status = await runAllChecks(
    names,
    async (name, { alone }) => {
      const started = performance.now();
      const lines = prefixedLines(name, (text) => process.stdout.write(text));
      const result = await runStep(npm, ["run", "--silent", name], {
        cwd: root,
        env: alone ? wholeMachine : env,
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
