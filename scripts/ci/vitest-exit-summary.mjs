import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const unhandledErrorsReporter = fileURLToPath(
  new URL("./vitest-unhandled-reporter.mjs", import.meta.url),
);

export function workerExits(directory, root = process.cwd()) {
  if (!existsSync(directory)) return [];
  const exits = [];
  for (const name of readdirSync(directory)
    .filter((entry) => entry.endsWith(".log"))
    .sort()) {
    const open = new Set();
    let code = null;
    for (const line of readFileSync(path.join(directory, name), "utf8").split("\n")) {
      const [kind, ...rest] = line.split(" ");
      const value = rest.join(" ");
      if (kind === "start" || kind === "boot") open.add(value);
      else if (kind === "done") open.delete(value);
      else if (kind === "exit") code = value;
    }
    for (const file of open)
      exits.push({
        file: path.relative(root, file).split(path.sep).join("/"),
        exit: code ?? "none",
        pid: name.slice(0, -".log".length),
      });
  }
  return exits;
}

const WORKER_DEATH_LINE =
  /\bworker\b.*\bexit|exited unexpectedly|emitted error|\bTimeout (?:calling|starting|waiting)|\bSIG(?:KILL|TERM|SEGV|ABRT|BUS|HUP|INT|PIPE|QUIT)\b|segmentation fault|\babort(?:ed)?\b|FATAL ERROR|out of memory|heap limit|\bKilled\b|\bERR_[A-Z_]+\b/u;

export function workerDeathEvidence(logText) {
  return logText
    .split("\n")
    .filter((line) => WORKER_DEATH_LINE.test(line))
    .slice(-8)
    .map((line) => line.trim().slice(0, 200))
    .join(" | ");
}

export function forkExits(directory) {
  const file = path.join(directory, "forks.jsonl");
  if (!existsSync(file)) return new Map();
  const exits = new Map();
  for (const line of readFileSync(file, "utf8").split("\n").filter(Boolean)) {
    try {
      const { pid, code, signal, at } = JSON.parse(line);
      exits.set(String(pid), `code=${code},signal=${signal},at=${at}`);
    } catch {}
  }
  return exits;
}
