import { execFile } from "node:child_process";
import { mkdir, stat, statfs } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const BLOCK_BYTES = 512;
const FILLS_WITHIN_MS = 24 * 60 * 60_000;

export interface DiskRoom {
  readonly neededBytes: number;
  readonly roomBytes: number;
  readonly enough: boolean;
}

export function decideDiskRoom(input: {
  readonly freeBytes: number;
  readonly reserveBytes: number;
  readonly startBytes: number;
  readonly ownBytes: number;
  readonly copyBytes: number;
  readonly runningLineBytes: readonly number[];
}): DiskRoom {
  const promisedBytes = input.runningLineBytes.reduce(
    (sum, used) => sum + Math.max(0, input.startBytes - used),
    0,
  );
  const neededBytes = Math.max(0, input.startBytes - input.ownBytes, input.copyBytes);
  const roomBytes = input.freeBytes - input.reserveBytes - promisedBytes;
  return { neededBytes, roomBytes, enough: roomBytes >= neededBytes };
}

export interface DiskSample {
  readonly atMs: number;
  readonly bytes: ReadonlyMap<string, number>;
}

export function fillingTheDisk(input: {
  readonly before: DiskSample;
  readonly now: DiskSample;
  readonly freeBytes: number;
  readonly sampledEveryMs: number;
}): string | null {
  const { before, now, freeBytes, sampledEveryMs } = input;
  const elapsedMs = Math.max(now.atMs - before.atMs, sampledEveryMs);
  const grownToFill = (freeBytes * elapsedMs) / FILLS_WITHIN_MS;
  let fastest: { readonly key: string; readonly grown: number } | null = null;
  for (const [key, bytes] of now.bytes) {
    const grown = bytes - (before.bytes.get(key) ?? bytes);
    if (grown > 0 && grown >= grownToFill && grown > (fastest?.grown ?? 0))
      fastest = { key, grown };
  }
  return fastest?.key ?? null;
}

export async function hostFreeDiskBytes(directory: string): Promise<number> {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const disk = await statfs(directory);
  return disk.bavail * disk.bsize;
}

export async function allocatedBytes(image: string): Promise<number> {
  const file = await stat(image).catch(() => null);
  return file ? file.blocks * BLOCK_BYTES : 0;
}

export async function isMountpoint(directory: string): Promise<boolean> {
  const [self, parent] = await Promise.all([
    stat(directory).catch(() => null),
    stat(path.dirname(directory)).catch(() => null),
  ]);
  return self !== null && parent !== null && self.dev !== parent.dev;
}

export async function returnFreedSpace(mountpoint: string, timeoutMs: number): Promise<void> {
  if (!(await isMountpoint(mountpoint))) return;
  await run("sync", ["--file-system", mountpoint], { timeout: timeoutMs });
  await run("fstrim", [mountpoint], { timeout: timeoutMs });
}
