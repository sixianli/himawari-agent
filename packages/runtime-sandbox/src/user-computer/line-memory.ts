import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { computerCgroups } from "./memory.ts";

const STEP_BYTES = 256 * 1024 * 1024;
const ROOM_TO_SPARE = 1.5;

export interface LineMemoryUse {
  readonly usedBytes: number;
  readonly ranOut: boolean;
}

export interface LineMemoryBounds {
  readonly usualBytes: number;
  readonly mostBytes: number;
}

const amount = (text: string, name: string) =>
  Number(new RegExp(`^${name} (\\d+)$`, "mu").exec(text)?.[1] ?? 0);

export async function readLineMemory(
  containerId: string,
  directories: readonly string[] = computerCgroups(containerId),
): Promise<LineMemoryUse | null> {
  for (const directory of directories) {
    const [stat, events] = await Promise.all(
      ["memory.stat", "memory.events"].map((file) =>
        readFile(path.join(directory, file), "utf8").catch(() => null),
      ),
    );
    if (!stat) continue;
    return {
      usedBytes: amount(stat, "anon") + amount(stat, "shmem"),
      ranOut: amount(events ?? "", "oom_kill") > 0,
    };
  }
  return null;
}

export function lineMemoryNeeded(
  use: LineMemoryUse,
  limitBytes: number,
  { usualBytes, mostBytes }: LineMemoryBounds,
): number {
  const wanted = Math.max(use.usedBytes * ROOM_TO_SPARE, use.ranOut ? limitBytes * 2 : 0);
  const rounded = Math.ceil(wanted / STEP_BYTES) * STEP_BYTES;
  return Math.max(usualBytes, Math.min(rounded, mostBytes));
}

export class ProjectMemory {
  readonly #file: string;
  readonly #bounds: LineMemoryBounds;

  constructor(file: string, bounds: LineMemoryBounds) {
    this.#file = file;
    this.#bounds = bounds;
  }

  async bytes(): Promise<number> {
    const kept = await readFile(this.#file, "utf8")
      .then((text) => Number(JSON.parse(text).lineBytes))
      .catch(() => 0);
    const { usualBytes, mostBytes } = this.#bounds;
    return Math.max(usualBytes, Math.min(kept || 0, mostBytes));
  }

  async learn(use: LineMemoryUse, limitBytes: number): Promise<number> {
    const before = await this.bytes();
    const lineBytes = Math.max(before, lineMemoryNeeded(use, limitBytes, this.#bounds));
    if (lineBytes === before) return before;
    await mkdir(path.dirname(this.#file), { recursive: true, mode: 0o700 });
    await writeFile(`${this.#file}.partial`, `${JSON.stringify({ lineBytes })}\n`, { mode: 0o600 });
    await rename(`${this.#file}.partial`, this.#file);
    return lineBytes;
  }
}
