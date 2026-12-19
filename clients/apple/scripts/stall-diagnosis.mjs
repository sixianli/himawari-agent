#!/usr/bin/env node
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const graphLine = /^(\s*[+!:| ]*?)(\d+)\s+(\S.*)$/u;
const frameImage = /\(in ([^)]+)\)/u;

function frameName(text) {
  return text
    .replace(/\s+\[0x[0-9a-f,]+\].*$/u, "")
    .replace(/\s+\+\s+\d+\s*$/u, "")
    .replace(/\s+\(in [^)]+\)/u, "")
    .trim();
}

export function readSample(text) {
  const lines = text.split("\n");
  const start = lines.findIndex((line) => line.startsWith("Call graph:"));
  const interval = /every (\d+) millisecond/u.exec(text);
  const at = /^Date\/Time:\s+(\S+ \S+) ([+-]\d{4})/mu.exec(text);
  const result = {
    state: "empty",
    samples: 0,
    intervalMilliseconds: interval ? Number(interval[1]) : null,
    startedAt: at ? new Date(`${at[1].replace(" ", "T")}${at[2]}`).getTime() : null,
    leaf: null,
    harnessShare: null,
  };
  if (start < 0) return result;
  let mainThread = null;
  const nodes = [];
  for (const line of lines.slice(start + 1)) {
    if (!line.trim() || line.startsWith("Total number in stack")) break;
    const match = graphLine.exec(line);
    if (!match) continue;
    const depth = match[1].length;
    const count = Number(match[2]);
    const rest = match[3];
    if (/^Thread_/u.test(rest)) {
      if (mainThread && nodes.length > 0) break;
      mainThread =
        rest.includes("com.apple.main-thread") || rest.includes("Main Thread")
          ? { depth, count }
          : null;
      continue;
    }
    if (mainThread && depth > mainThread.depth) nodes.push({ depth, count, rest });
  }
  if (!mainThread) return result;
  result.samples = mainThread.count;
  const ancestors = [];
  let harness = 0;
  for (const node of nodes) {
    while (ancestors.length > 0 && ancestors[ancestors.length - 1].depth >= node.depth)
      ancestors.pop();
    const inHarness = frameImage.exec(node.rest)?.[1]?.startsWith("XCTAutomationSupport") ?? false;
    if (inHarness && !ancestors.some((ancestor) => ancestor.inHarness)) harness += node.count;
    ancestors.push({ depth: node.depth, inHarness });
  }
  result.harnessShare = mainThread.count > 0 ? harness / mainThread.count : null;
  const leaves = nodes.filter((node, index) => {
    const next = nodes[index + 1];
    return !next || next.depth <= node.depth;
  });
  if (leaves.length === 0) return result;
  const top = leaves.reduce((best, node) => (node.count > best.count ? node : best), leaves[0]);
  const image = frameImage.exec(top.rest)?.[1] ?? "unknown";
  result.leaf = { name: frameName(top.rest), image };
  result.state = image === "libsystem_kernel.dylib" ? "waiting" : "running";
  return result;
}

function cpuSeconds(text) {
  const match = /^(?:(\d+):)?(\d+):(\d+(?:\.\d+)?)$/u.exec(text);
  if (!match) return null;
  return Number(match[1] ?? 0) * 3600 + Number(match[2]) * 60 + Number(match[3]);
}

export function readSnapshots(text) {
  const snapshots = [];
  let current = null;
  let section = null;
  for (const line of text.split("\n")) {
    const head = /^SNAPSHOT label=(\S+) at=(\S+) pid=(\d+)/u.exec(line);
    if (head) {
      current = {
        label: head[1],
        at: Date.parse(head[2]),
        pid: head[3],
        host: {},
        process: null,
        threads: [],
      };
      snapshots.push(current);
      section = null;
      continue;
    }
    if (!current) continue;
    const host = /^HOST ncpu=(\S+) memsize=(\S+) loadavg=(.*)$/u.exec(line);
    if (host) {
      current.host.ncpu = Number(host[1]) || null;
      const load = host[3].trim().split(/\s+/u).map(Number);
      current.host.load1 =
        Number.isFinite(load[0]) && host[3].trim() !== "unknown" ? load[0] : null;
      continue;
    }
    const free = /^HOST_MEMORY_FREE_PERCENT (\S+)/u.exec(line);
    if (free) {
      current.host.memoryFreePercent = Number.isFinite(Number(free[1])) ? Number(free[1]) : null;
      continue;
    }
    const processLine = /^PROCESS (.*)$/u.exec(line);
    if (processLine) {
      const fields = processLine[1].trim().split(/\s+/u);
      current.process =
        fields.length >= 7
          ? { state: fields[2], cpuTime: cpuSeconds(fields[4]) }
          : { state: "exited", cpuTime: null };
      continue;
    }
    if (/^[A-Z_]+$/u.test(line)) {
      section = line;
      continue;
    }
    if (section === "TOP") {
      const cpu = /CPU usage:.*?(\d+(?:\.\d+)?)% idle/u.exec(line);
      if (cpu) current.host.cpuIdlePercent = Number(cpu[1]);
    }
    if (section === "PROCESS_THREADS" && /^\s+\S+\s+\d+\s/u.test(line)) {
      const columns = line.trim().split(/\s+/u);
      if (/^\d+$/u.test(columns[1] ?? "")) current.threads.push(line.trim());
    }
  }
  return snapshots;
}

const logStamp = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}(?:\.\d+)?)/u;
const busyLine =
  /Himawari\[(\d+):\w+\].*?(?:main thread was busy for|process main thread busy for) (\d+(?:\.\d+)?) ?s/u;

function logTime(text) {
  const match = logStamp.exec(text);
  return match ? Date.parse(`${match[1]}T${match[2]}Z`) : null;
}

export function heldUpSeconds(heartbeatText, startMs, endMs, lateAfterMs = 2000) {
  const beats = heartbeatText
    .split("\n")
    .map(logTime)
    .filter((time) => time !== null);
  let held = 0;
  for (let index = 1; index < beats.length; index += 1) {
    const from = beats[index - 1];
    const to = beats[index];
    if (to - from <= lateAfterMs) continue;
    const overlap = Math.min(to, endMs) - Math.max(from, startMs);
    if (overlap > 0) held += overlap;
  }
  return held / 1000;
}

export function stallsAgainstHeartbeat(appLog, heartbeatText, minimumSeconds = 5) {
  const rows = [];
  for (const line of appLog.split("\n")) {
    const busy = busyLine.exec(line);
    const end = logTime(line);
    if (!busy || end === null || Number(busy[2]) < minimumSeconds) continue;
    const seconds = Number(busy[2]);
    rows.push({
      pid: busy[1],
      seconds,
      at: line.slice(0, 23),
      heldUp: heldUpSeconds(heartbeatText, end - seconds * 1000, end),
    });
  }
  return rows;
}

const canaryRow = /^(\S+ \S+) cpu_ms=(\d+) touch_ms=(\d+) fsync_ms=(\d+)/u;

function median(values) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

export function canaryAgainstStalls(appLog, canaryText, minimumSeconds = 5) {
  const rows = canaryText
    .split("\n")
    .map((line) => {
      const match = canaryRow.exec(line);
      return match
        ? {
            time: logTime(match[1]),
            cpu: Number(match[2]),
            touch: Number(match[3]),
            fsync: Number(match[4]),
          }
        : null;
    })
    .filter((row) => row && row.time !== null);
  const typical = {
    cpu: median(rows.map((row) => row.cpu)),
    touch: median(rows.map((row) => row.touch)),
    fsync: median(rows.map((row) => row.fsync)),
  };
  const stalls = [];
  for (const line of appLog.split("\n")) {
    const busy = busyLine.exec(line);
    const end = logTime(line);
    if (!busy || end === null || Number(busy[2]) < minimumSeconds) continue;
    const seconds = Number(busy[2]);
    const inside = rows.filter((row) => row.time >= end - seconds * 1000 && row.time <= end);
    const slowest = (key) =>
      inside.length === 0 ? null : Math.max(...inside.map((row) => row[key]));
    stalls.push({
      pid: busy[1],
      seconds,
      at: line.slice(0, 23),
      readings: inside.length,
      cpu: slowest("cpu"),
      touch: slowest("touch"),
      fsync: slowest("fsync"),
      typical,
      silent: heldUpSeconds(canaryText, end - seconds * 1000, end, 4000),
    });
  }
  return stalls;
}

const readings = {
  empty:
    "the sample returned no thread at all: the process could not be sampled while the app said its main thread was stuck; compare app_state, app_cpu_share and the host numbers to tell a process the system held back from a machine that was too busy",
  waiting:
    "the main thread was parked in a kernel wait, not running app code, while the app reported it stuck: the app's own code did not hold it; in_xctest_automation is the share of samples spent serving the test's own accessibility queries, and the host numbers say whether the whole machine was starved",
  running: "the main thread was running code: the stack is in the sample file's Call graph",
  skipped:
    "no sample was taken because the previous one was still running or was stopped at its cap: sample itself costs hundreds of MB and minutes on a starved machine; read the host numbers and the canary lines instead",
};

export function cpuOverRun(rows) {
  const times = [];
  const totals = new Map();
  const last = new Map();
  const add = (series, key, value) => {
    if (value === null) return;
    const id = `${series}\u0000${key}`;
    const previous = last.get(id);
    const step = previous === undefined ? 0 : value >= previous ? value - previous : value;
    last.set(id, value);
    totals.set(series, (totals.get(series) ?? 0) + step);
  };
  for (const row of rows) {
    const at = /^at=(\S+)/u.exec(row);
    if (!at) continue;
    times.push(Date.parse(at[1]));
    const app = /app_pid=(\d+) app=[^,\s]*,([^,\s]+),/u.exec(row);
    if (app) add("app", app[1], cpuSeconds(app[2]));
    else if (!totals.has("app")) totals.set("app", 0);
    const render = /render_cpu=(\S+)/u.exec(row);
    for (const part of render ? render[1].split(",") : []) {
      const [name, value] = part.split(":");
      if (name && value !== undefined) add(name, name, Number(value));
    }
  }
  const wallSeconds = times.length > 1 ? (times.at(-1) - times[0]) / 1000 : 0;
  const cores = {};
  for (const [series, seconds] of totals)
    cores[series] = wallSeconds > 0 ? seconds / wallSeconds : null;
  return { wallSeconds, cores };
}

function format(value, digits = 2) {
  return value === null || value === undefined || Number.isNaN(value)
    ? "unknown"
    : Number(value.toFixed(digits));
}

export function diagnose(directory) {
  const names = readdirSync(directory);
  const output = [];
  const start = names.includes("load-start.log")
    ? readSnapshots(readFileSync(path.join(directory, "load-start.log"), "utf8"))[0]
    : null;
  if (start)
    output.push(
      `IOS_E2E_HOST_AT_START load1=${format(start.host.load1)} ncpu=${format(start.host.ncpu, 0)} cpu_idle_percent=${format(start.host.cpuIdlePercent, 1)} memory_free_percent=${format(start.host.memoryFreePercent, 0)}`,
    );
  const timeline = names.includes("load-timeline.log")
    ? readFileSync(path.join(directory, "load-timeline.log"), "utf8").split("\n").filter(Boolean)
    : [];
  const stallNames = new Set(
    names.map((entry) => /^(stall-\d+-\d+)(?:-load)?\.log$/u.exec(entry)?.[1]).filter(Boolean),
  );
  for (const stem of [...stallNames].sort()) {
    const name = `${stem}.log`;
    const sample = names.includes(name)
      ? readSample(readFileSync(path.join(directory, name), "utf8"))
      : { ...readSample(""), state: "skipped" };
    const loadName = `${stem}-load.log`;
    const snapshots = names.includes(loadName)
      ? readSnapshots(readFileSync(path.join(directory, loadName), "utf8"))
      : [];
    const during = snapshots.find((entry) => entry.label === "during");
    const after = snapshots.find((entry) => entry.label === "after");
    let share = null;
    if (during?.process?.cpuTime != null && after?.process?.cpuTime != null) {
      const wall = (after.at - during.at) / 1000;
      if (wall > 0) share = (after.process.cpuTime - during.process.cpuTime) / wall;
    }
    const requested = /^SAMPLE seconds=(\d+)/mu.exec(
      names.includes(loadName) ? readFileSync(path.join(directory, loadName), "utf8") : "",
    );
    const planned =
      requested && sample.intervalMilliseconds
        ? Math.round((Number(requested[1]) * 1000) / sample.intervalMilliseconds)
        : null;
    const host = during?.host ?? {};
    output.push(
      `IOS_E2E_STALL_DIAGNOSIS sample=${name} main_thread=${sample.state} in_xctest_automation=${format(sample.harnessShare)} leaf=${sample.leaf ? `${sample.leaf.name}(${sample.leaf.image})` : "none"} samples=${sample.samples}/${planned ?? "unknown"} app_state=${during?.process?.state ?? "unknown"} app_state_after=${after?.process?.state ?? "unknown"} app_cpu_share=${format(share)} host_load1=${format(host.load1)} ncpu=${format(host.ncpu, 0)} host_cpu_idle_percent=${format(host.cpuIdlePercent, 1)} memory_free_percent=${format(host.memoryFreePercent, 0)}`,
    );
    output.push(`IOS_E2E_STALL_DIAGNOSIS_READING ${name} ${readings[sample.state]}`);
    const reference = during?.at ?? sample.startedAt;
    if (reference && timeline.length > 0) {
      const before = timeline.filter((row) => {
        const at = /^at=(\S+)/u.exec(row);
        return at && Date.parse(at[1]) <= reference;
      });
      for (const row of before.slice(-6)) output.push(`IOS_E2E_LOAD_TIMELINE ${name} ${row}`);
    }
  }
  if (names.includes("host-heartbeat.log") && names.includes("app.log")) {
    const rows = stallsAgainstHeartbeat(
      readFileSync(path.join(directory, "app.log"), "utf8"),
      readFileSync(path.join(directory, "host-heartbeat.log"), "utf8"),
    );
    for (const row of rows)
      output.push(
        `IOS_E2E_STALL_HOST_HELD_UP pid=${row.pid} at=${row.at} stalled_seconds=${row.seconds} host_loop_held_up_seconds=${format(row.heldUp, 1)}`,
      );
  }
  if (names.includes("host-canary.log") && names.includes("app.log")) {
    const rows = canaryAgainstStalls(
      readFileSync(path.join(directory, "app.log"), "utf8"),
      readFileSync(path.join(directory, "host-canary.log"), "utf8"),
    );
    for (const row of rows)
      output.push(
        `IOS_E2E_STALL_HOST_CANARY pid=${row.pid} at=${row.at} stalled_seconds=${row.seconds} canary_readings=${row.readings} canary_silent_seconds=${format(row.silent, 1)} cpu_ms_max=${format(row.cpu, 0)} cpu_ms_typical=${format(row.typical.cpu, 0)} touch_ms_max=${format(row.touch, 0)} touch_ms_typical=${format(row.typical.touch, 0)} fsync_ms_max=${format(row.fsync, 0)} fsync_ms_typical=${format(row.typical.fsync, 0)}`,
      );
  }
  if (timeline.length > 1) {
    const usage = cpuOverRun(timeline);
    const cores = Object.entries(usage.cores)
      .map(([series, value]) => `${series}_cores=${value === null ? "unknown" : value.toFixed(2)}`)
      .join(" ");
    output.push(`IOS_E2E_CPU_OVER_RUN wall_seconds=${format(usage.wallSeconds, 0)} ${cores}`);
  }
  return output;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const directory = process.argv[2];
  if (directory && existsSync(directory)) for (const line of diagnose(directory)) console.log(line);
}
