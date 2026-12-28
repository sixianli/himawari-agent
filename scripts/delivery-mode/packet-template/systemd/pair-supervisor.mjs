import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";

const requiredArguments = ["--prefix", "--config"];
const optionalArguments = ["--worker-token-file", "--handover-file"];
const values = new Map();
for (let index = 2; index < process.argv.length; index += 2) {
  const name = process.argv[index];
  const value = process.argv[index + 1];
  if (
    ![...requiredArguments, ...optionalArguments].includes(name) ||
    values.has(name) ||
    !value ||
    !path.isAbsolute(value) ||
    path.normalize(value) !== value
  ) {
    process.stderr.write("PAIR_ARGUMENT_INVALID\n");
    process.exit(1);
  }
  values.set(name, value);
}
if (requiredArguments.some((name) => !values.has(name)) || process.getuid?.() === 0) {
  process.stderr.write("PAIR_ARGUMENT_OR_ACCOUNT_INVALID\n");
  process.exit(1);
}

const STOP_TIMEOUT_MS = 30000;
const WORKER_COMMAND = "himawari-execution-worker";
const workerTokenFile = values.get("--worker-token-file");
const pairRunId = randomUUID();
const handoverFile = values.get("--handover-file");
let current = generation(values.get("--prefix"), values.get("--config"));
let next;
let retiring;
let stopping = false;
let stopPromise;

function generation(prefix, config) {
  return {
    id: randomUUID(),
    prefix,
    config,
    hasWorker: existsSync(path.join(prefix, "bin", WORKER_COMMAND)),
    runtimeDirectory: runtimeDirectoryIn(config),
    children: new Map(),
    started: false,
  };
}

function record(event, fields = {}) {
  process.stdout.write(
    `${JSON.stringify({ timestamp: new Date().toISOString(), component: "pair-supervisor", event, pairRunId, ...fields })}\n`,
  );
}

async function stopGeneration(target) {
  for (const name of ["agent", "worker"]) {
    const child = target.children.get(name);
    if (!child || child.settled) continue;
    const sent = child.process.kill("SIGTERM");
    record("pair.child_stop_requested", {
      name,
      generation: target.id,
      pid: child.process.pid ?? null,
      sent,
    });
    await child.finished;
  }
}

function killGeneration(target) {
  for (const child of target.children.values())
    if (!child.settled) child.process.kill("SIGKILL");
}

function stop(exitCode, reason) {
  if (stopping) return stopPromise;
  stopping = true;
  record("pair.stopping", { reason, exitCode });
  stopPromise = (async () => {
    const timer = setTimeout(() => {
      record("pair.stop_timeout", { timeoutMs: STOP_TIMEOUT_MS, forcedStop: true });
      process.exit(1);
    }, STOP_TIMEOUT_MS);
    try {
      if (next) await stopGeneration(next);
      await stopGeneration(current);
      record("pair.stopped", { exitCode });
      process.exit(exitCode);
    } finally {
      clearTimeout(timer);
    }
  })();
  return stopPromise;
}

function childEnded(target, name) {
  if (stopping) return;
  if (target === retiring) {
    if ([...target.children.values()].every((child) => child.settled)) {
      record("pair.retired", { generation: target.id, current: current.id });
      retiring = undefined;
    }
    return;
  }
  if (target === next) {
    record("pair.next_failed", { generation: target.id, name });
    next = undefined;
    void stopGeneration(target);
    return;
  }
  if (target === current) void stop(1, `${name}_exit`);
}

function startChild(target, name, entry) {
  const childProcess = spawn(
    path.join(target.prefix, "bin", entry),
    [
      "--config",
      target.config,
      ...(target.hasWorker && workerTokenFile ? ["--worker-token-file", workerTokenFile] : []),
      "--profile",
      "production",
    ],
    {
      env: target.standby ? { ...process.env, HIMAWARI_AGENT_STANDBY: "1" } : process.env,
      stdio: ["ignore", "inherit", "inherit"],
    },
  );
  let finish;
  const child = {
    process: childProcess,
    settled: false,
    finished: new Promise((resolve) => {
      finish = resolve;
    }),
  };
  target.children.set(name, child);
  childProcess.once("exit", (code, signal) => {
    child.settled = true;
    finish();
    record("pair.child_exit", {
      name,
      generation: target.id,
      pid: childProcess.pid ?? null,
      code,
      signal,
    });
    childEnded(target, name);
  });
  childProcess.once("error", (error) => {
    child.settled = true;
    finish();
    record("pair.child_error", {
      name,
      generation: target.id,
      code: error.code ?? "PAIR_CHILD_ERROR",
    });
    childEnded(target, name);
  });
  return new Promise((resolve, reject) => {
    childProcess.once("spawn", () => {
      record("pair.child_spawned", {
        name,
        generation: target.id,
        prefix: target.prefix,
        pid: childProcess.pid,
      });
      resolve();
    });
    childProcess.once("error", reject);
  });
}

function runtimeDirectoryIn(config) {
  try {
    const configuration = JSON.parse(readFileSync(config, "utf8"));
    const directory = configuration?.runtimeDirectory;
    return typeof directory === "string" && path.isAbsolute(directory) ? directory : undefined;
  } catch {
    return undefined;
  }
}

function announcedWaitMs(directory) {
  if (!directory) return 0;
  try {
    const plan = JSON.parse(
      readFileSync(path.join(directory, "agent-service.stop-plan.json"), "utf8"),
    );
    return Number.isSafeInteger(plan?.waitMs) && plan.waitMs > 0 ? plan.waitMs : 0;
  } catch {
    return 0;
  }
}

function markHandoverStop(directory, requestId) {
  if (!directory) return false;
  try {
    writeFileSync(path.join(directory, "agent-service.handover-stop"), `${requestId}\n`, {
      mode: 0o600,
    });
    return true;
  } catch {
    return false;
  }
}

async function startGeneration(target) {
  if (target.hasWorker) await startChild(target, "worker", WORKER_COMMAND);
  if (!stopping && target.children.get("worker")?.settled !== true)
    await startChild(target, "agent", "himawari-agent-service");
}

function readHandoverRequest() {
  const info = lstatSync(handoverFile);
  if (!info.isFile() || ![0, process.getuid?.()].includes(info.uid) || (info.mode & 0o022) !== 0)
    throw new Error("PAIR_HANDOVER_FILE_UNSAFE");
  const request = JSON.parse(readFileSync(handoverFile, "utf8"));
  if (
    typeof request?.requestId !== "string" ||
    !["start-next", "retire-current", "abort-next"].includes(request.action)
  )
    throw new Error("PAIR_HANDOVER_REQUEST_INVALID");
  if (request.action === "start-next")
    for (const key of ["prefix", "config"]) {
      const value = request[key];
      if (typeof value !== "string" || !path.isAbsolute(value) || path.normalize(value) !== value)
        throw new Error("PAIR_HANDOVER_REQUEST_INVALID");
    }
  return request;
}

async function handover() {
  if (stopping) return;
  let request;
  try {
    request = readHandoverRequest();
  } catch (error) {
    record("pair.handover_rejected", { code: error.message });
    return;
  }
  const { requestId, action } = request;
  record("pair.handover_received", { requestId, action });
  if (action === "start-next") {
    if (next || retiring) {
      record("pair.handover_rejected", { requestId, code: "PAIR_HANDOVER_BUSY" });
      return;
    }
    next = { ...generation(request.prefix, request.config), standby: true };
    const target = next;
    try {
      await startGeneration(target);
      target.started = next === target;
      if (target.started)
        record("pair.next_started", { requestId, generation: target.id, current: current.id });
    } catch {
      if (next === target) {
        next = undefined;
        record("pair.next_failed", { requestId, generation: target.id, name: "spawn" });
        await stopGeneration(target);
      }
    }
    return;
  }
  if (action === "abort-next") {
    const target = next;
    next = undefined;
    if (target) await stopGeneration(target);
    record("pair.next_aborted", { requestId, generation: target?.id ?? null });
    return;
  }
  if (!next?.started || retiring) {
    record("pair.handover_rejected", { requestId, code: "PAIR_HANDOVER_NO_NEXT" });
    return;
  }
  retiring = current;
  current = next;
  next = undefined;
  const target = retiring;
  const directory = target.runtimeDirectory;
  const handoverStop = markHandoverStop(directory, requestId);
  record("pair.retiring", {
    requestId,
    generation: target.id,
    current: current.id,
    handoverStop,
  });
  let timer;
  const arm = (delayMs, extended) => {
    timer = setTimeout(() => {
      const waitMs = extended ? 0 : announcedWaitMs(directory);
      if (waitMs > 0) {
        record("pair.retire_extended", { generation: target.id, waitMs });
        arm(waitMs, true);
        return;
      }
      record("pair.retire_timeout", { generation: target.id, timeoutMs: STOP_TIMEOUT_MS });
      killGeneration(target);
    }, delayMs);
  };
  arm(STOP_TIMEOUT_MS, false);
  try {
    await stopGeneration(target);
  } finally {
    clearTimeout(timer);
  }
}

process.once("SIGTERM", () => void stop(0, "SIGTERM"));
process.once("SIGINT", () => void stop(0, "SIGINT"));
if (handoverFile) process.on("SIGUSR2", () => void handover());

try {
  await startGeneration(current);
  if (!stopping) record("pair.processes_started", { generation: current.id });
} catch {
  await stop(1, "PAIR_START_FAILED");
}
