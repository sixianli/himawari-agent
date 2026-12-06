import { execFileSync, spawn } from "node:child_process";
import { closeSync, openSync, readFileSync } from "node:fs";

const SIGNAL_PROGRAM = [
  "tracepoint:signal:signal_generate",
  "/args->sig == 6 || args->sig == 7 || args->sig == 9 || args->sig == 11 || args->sig == 15/",
  '{ printf("SIGNAL sig=%d from=%d(%s) to=%d(%s) code=%d\\n", args->sig, pid, comm, args->pid, args->comm, args->code); }',
  "tracepoint:oom:mark_victim",
  '{ printf("OOM_VICTIM to=%d(%s)\\n", args->pid, args->comm); }',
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
      const target = /\bto=(\d+)\(/u.exec(line);
      return target !== null && wanted.has(target[1]);
    })
    .slice(-limit);
}

export function signalTraceSummary(text) {
  const lines = text.split("\n").filter(Boolean);
  const signals = lines.filter((line) => line.startsWith("SIGNAL ")).length;
  const oom = lines.filter((line) => line.startsWith("OOM_VICTIM ")).length;
  const other = lines.find((line) => !/^(SIGNAL|OOM_VICTIM) /u.test(line));
  return `CI_SIGNAL_TRACE signals=${signals} oom_victims=${oom}${other ? ` first_other_line=${other.slice(0, 200)}` : ""}`;
}

export function startSignalTrace(
  file,
  {
    enabled = process.env.HIMAWARI_CI_SIGNAL_TRACE === "1" && process.platform === "linux",
    launch = spawn,
  } = {},
) {
  if (!enabled) return { stop: async () => "off", read: () => "" };
  let child;
  let descriptor;
  try {
    descriptor = openSync(file, "w");
    child = launch("sudo", ["-n", "bpftrace", "-q", "-e", SIGNAL_PROGRAM], {
      stdio: ["ignore", descriptor, descriptor],
      detached: true,
    });
    child.on("error", () => {});
    child.unref();
  } catch {
    if (descriptor !== undefined) closeSync(descriptor);
    return { stop: async () => "unavailable", read: () => "" };
  }
  return {
    read: () => {
      try {
        return readFileSync(file, "utf8");
      } catch {
        return "";
      }
    },
    stop: async () => {
      try {
        execFileSync("sudo", ["-n", "pkill", "-INT", "-x", "bpftrace"], { timeout: 10_000 });
      } catch {}
      await new Promise((resolve) => setTimeout(resolve, 1500));
      closeSync(descriptor);
      return "stopped";
    },
  };
}
