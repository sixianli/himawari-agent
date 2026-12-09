import { execFileSync, spawn } from "node:child_process";
import { closeSync, openSync, readFileSync } from "node:fs";

export const signalTraceVariable = "HIMAWARI_CI_SIGNAL_TRACE";

const SIGNAL_PROGRAM = [
  "tracepoint:signal:signal_generate",
  "/args->sig != 17 && args->sig != 18 && args->sig != 23 && args->sig != 28/",
  '{ printf("SIGNAL sig=%d from=%d(%s) to=%d(%s) code=%d\\n", args->sig, pid, comm, args->pid, args->comm, args->code); }',
].join(" ");

const OOM_PROGRAM = [
  "tracepoint:oom:mark_victim",
  '{ printf("OOM_VICTIM to=%d(%s)\\n", args->pid, str(args->comm)); }',
].join(" ");

const EXIT_PROGRAM = [
  "tracepoint:sched:sched_process_exit",
  '/pid == tid && comm == "node"/',
  '{ printf("EXIT pid=%d(%s) code=%d\\n", pid, comm, ((struct task_struct *)curtask)->exit_code); }',
].join(" ");

const KERNEL_LINE =
  /segfault|general protection|trap invalid|Out of memory|oom-kill|Killed process|invoked oom|SIGSEGV|SIGBUS|SIGKILL|apparmor.*DENIED.*signal|audit.*signal/iu;

export function oomKillCount(read = () => readFileSync("/proc/vmstat", "utf8")) {
  try {
    const found = /^oom_kill (\d+)$/mu.exec(read());
    return found ? Number(found[1]) : undefined;
  } catch {
    return undefined;
  }
}

export function kernelLines(text, limit = 6) {
  return text
    .split("\n")
    .filter((line) => KERNEL_LINE.test(line))
    .slice(-limit)
    .map((line) => line.trim().slice(0, 220));
}

export function readKernelLog(
  run = () =>
    execFileSync("sudo", ["-n", "dmesg", "--ctime"], { encoding: "utf8", timeout: 10_000 }),
) {
  try {
    return kernelLines(run());
  } catch {
    return undefined;
  }
}

export function signalsReaching(trace, pids, limit = 8) {
  const wanted = new Set(pids.map(String));
  return trace
    .split("\n")
    .filter((line) => {
      const target = /\b(?:to|pid)=(\d+)\(/u.exec(line);
      return target !== null && wanted.has(target[1]);
    })
    .slice(-limit);
}

export function signalTraceSummary(text) {
  const lines = text.split("\n").filter(Boolean);
  const signals = lines.filter((line) => line.startsWith("SIGNAL ")).length;
  const oom = lines.filter((line) => line.startsWith("OOM_VICTIM ")).length;
  const exits = lines.filter((line) => line.startsWith("EXIT ")).length;
  const other = lines.find((line) => !/^(SIGNAL|OOM_VICTIM|EXIT) /u.test(line));
  return `CI_SIGNAL_TRACE signals=${signals} oom_victims=${oom} exits=${exits}${other ? ` first_other_line=${other.slice(0, 200)}` : ""}`;
}

export function traceError(text) {
  const line = text
    .split("\n")
    .find(
      (entry) =>
        /^(?:stdin:\d+:|ERROR\b|Attaching\b.*fail)/u.test(entry) || /\bERROR:/u.test(entry),
    );
  return line ? line.slice(0, 200) : "";
}

export function startSignalTrace(
  file,
  {
    enabled = process.env[signalTraceVariable] === "1" && process.platform === "linux",
    launch = spawn,
  } = {},
) {
  if (!enabled) return { stop: async () => "off", read: () => "" };
  const programs = [SIGNAL_PROGRAM, OOM_PROGRAM, EXIT_PROGRAM];
  const files = [file, `${file}.oom`, `${file}.exit`];
  const descriptors = [];
  try {
    for (const [index, program] of programs.entries()) {
      const descriptor = openSync(files[index], "w");
      descriptors.push(descriptor);
      const child = launch("sudo", ["-n", "bpftrace", "-q", "-e", program], {
        stdio: ["ignore", descriptor, descriptor],
        detached: true,
      });
      child.on("error", () => {});
      child.unref();
    }
  } catch {
    for (const descriptor of descriptors) closeSync(descriptor);
    return { stop: async () => "unavailable", read: () => "" };
  }
  return {
    read: () =>
      files
        .map((name) => {
          try {
            return readFileSync(name, "utf8");
          } catch {
            return "";
          }
        })
        .join(""),
    stop: async () => {
      try {
        execFileSync("sudo", ["-n", "pkill", "-INT", "-x", "bpftrace"], { timeout: 10_000 });
      } catch {}
      await new Promise((resolve) => setTimeout(resolve, 1500));
      for (const descriptor of descriptors) closeSync(descriptor);
      return "stopped";
    },
  };
}
