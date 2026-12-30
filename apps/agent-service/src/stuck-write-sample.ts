import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

export interface StuckWriteSample {
  readonly waitingIn: readonly string[];
  readonly ioPressure10s: number | "unknown";
  readonly dirtyKb: number | "unknown";
  readonly writebackKb: number | "unknown";
}

const IDLE_WAIT = /futex|epoll|^0$/u;

const readOr = (file: string) => readFile(file, "utf8").catch(() => "");

const numberIn = (text: string, pattern: RegExp) => {
  const found = pattern.exec(text)?.[1];
  return found === undefined ? "unknown" : Number(found);
};

async function threadWait(directory: string): Promise<string | null> {
  const [stat, wchan] = await Promise.all([
    readOr(path.join(directory, "stat")),
    readOr(path.join(directory, "wchan")),
  ]);
  const state = stat.slice(stat.lastIndexOf(")") + 2, stat.lastIndexOf(")") + 3);
  if (!state || (state !== "D" && IDLE_WAIT.test(wchan))) return null;
  return `${state} ${wchan}`;
}

export async function sampleStuckWrite(proc = "/proc"): Promise<StuckWriteSample> {
  const tasks = path.join(proc, "self", "task");
  const [threads, pressure, memory] = await Promise.all([
    readdir(tasks)
      .catch(() => [])
      .then((ids) => Promise.all(ids.map((id) => threadWait(path.join(tasks, id))))),
    readOr(path.join(proc, "pressure", "io")),
    readOr(path.join(proc, "meminfo")),
  ]);
  const counted = new Map<string, number>();
  for (const wait of threads) if (wait) counted.set(wait, (counted.get(wait) ?? 0) + 1);
  return {
    waitingIn: [...counted].sort().map(([wait, count]) => `${wait} x${count}`),
    ioPressure10s: numberIn(pressure, /^some avg10=([\d.]+)/mu),
    dirtyKb: numberIn(memory, /^Dirty:\s+(\d+) kB/mu),
    writebackKb: numberIn(memory, /^Writeback:\s+(\d+) kB/mu),
  };
}
