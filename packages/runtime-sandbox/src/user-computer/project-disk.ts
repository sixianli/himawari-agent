import { type ExecFileException, execFile } from "node:child_process";
import {
  chmod,
  chown,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import type { DockerCommandResult } from "../execution-backend/docker-command.ts";
import type { ComputerDisk } from "./disk.ts";
import { isMountpoint } from "./disk-room.ts";

const run = promisify(execFile);

export const PROJECT_SYSTEM_DIRECTORIES = ["usr", "etc", "var", "opt", "root"] as const;
export const DISK_COPY_MS = 10 * 60 * 1000;
const HOME_DIRECTORY = "home";
const TEMPORARY_DIRECTORY = "tmp";
const SYSTEM_DIRECTORY = "system";
const SYSTEM_VOLUME_PREFIX = "himawari-computer-system";

export interface ProjectSystem {
  readonly image: string;
  readonly directories: Readonly<Record<string, string>>;
}

export interface ProjectMount {
  readonly source: string;
  readonly target: string;
  readonly readOnly?: true;
}

export type ProjectDocker = (
  args: readonly string[],
  timeoutMs?: number,
) => Promise<DockerCommandResult>;

const systemKey = (image: string) => image.replace(/^sha256:/u, "").slice(0, 24);

const volumeName = (image: string, directory: string) =>
  `${SYSTEM_VOLUME_PREFIX}-${systemKey(image)}-${directory}`;

const systemHolder = (image: string) => `${SYSTEM_VOLUME_PREFIX}-${systemKey(image)}`;

const systemFile = (stateDirectory: string, image: string) =>
  path.join(stateDirectory, "systems", `${systemKey(image)}.json`);

async function writeJson(file: string, value: unknown): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  await writeFile(`${file}.partial`, `${JSON.stringify(value)}\n`, { mode: 0o600 });
  await rename(`${file}.partial`, file);
}

async function readSystem(stateDirectory: string, image: string): Promise<ProjectSystem | null> {
  const text = await readFile(systemFile(stateDirectory, image), "utf8").catch(() => null);
  if (text === null) return null;
  const system = JSON.parse(text) as ProjectSystem;
  for (const directory of PROJECT_SYSTEM_DIRECTORIES) {
    const source = system.directories[directory];
    if (!source || !(await stat(source).catch(() => null))) return null;
  }
  return system;
}

export async function prepareProjectSystem(input: {
  readonly stateDirectory: string;
  readonly image: string;
  readonly imageRef: string;
  readonly docker: ProjectDocker;
  readonly timeoutMs: number;
}): Promise<ProjectSystem> {
  const ready = await readSystem(input.stateDirectory, input.image);
  if (ready) return ready;
  const succeed = async (args: readonly string[], timeoutMs?: number) => {
    const result = await input.docker(args, timeoutMs);
    if (result.exitCode !== 0) throw new Error(result.stderr.trim().slice(0, 500));
    return result.stdout.trim();
  };
  const volumes = PROJECT_SYSTEM_DIRECTORIES.map((name) => volumeName(input.image, name));
  const holder = systemHolder(input.image);
  await input.docker(["container", "rm", "--force", holder]);
  await input.docker(["volume", "rm", ...volumes]);
  await succeed(
    [
      "container",
      "create",
      "--name",
      holder,
      "--network",
      "none",
      ...PROJECT_SYSTEM_DIRECTORIES.flatMap((name) => [
        "--mount",
        `type=volume,source=${volumeName(input.image, name)},target=/${name}`,
      ]),
      input.imageRef,
      "true",
    ],
    input.timeoutMs,
  );
  const directories: Record<string, string> = {};
  for (const name of PROJECT_SYSTEM_DIRECTORIES)
    directories[name] = await succeed([
      "volume",
      "inspect",
      "--format",
      "{{.Mountpoint}}",
      volumeName(input.image, name),
    ]);
  const system: ProjectSystem = { image: input.image, directories };
  await writeJson(systemFile(input.stateDirectory, input.image), system);
  return system;
}

export async function dropUnusedProjectSystems(input: {
  readonly stateDirectory: string;
  readonly keep: ReadonlySet<string>;
  readonly docker: ProjectDocker;
}): Promise<readonly string[]> {
  const dropped: string[] = [];
  const root = path.join(input.stateDirectory, "systems");
  for (const name of await readdir(root).catch(() => [] as string[])) {
    if (!name.endsWith(".json")) continue;
    const file = path.join(root, name);
    const { image } = JSON.parse(await readFile(file, "utf8")) as ProjectSystem;
    if (input.keep.has(image)) continue;
    await input.docker(["container", "rm", "--force", systemHolder(image)]);
    const removed = await input.docker([
      "volume",
      "rm",
      ...PROJECT_SYSTEM_DIRECTORIES.map((directory) => volumeName(image, directory)),
    ]);
    if (removed.exitCode !== 0) continue;
    await rm(file, { force: true });
    dropped.push(image);
  }
  return dropped;
}

const viewRoot = (disk: ComputerDisk) => path.join(path.dirname(disk.home), SYSTEM_DIRECTORY);

export async function mountProjectSystem(input: {
  readonly disk: ComputerDisk;
  readonly system: ProjectSystem;
  readonly timeoutMs: number;
}): Promise<readonly ProjectMount[]> {
  const { disk, system } = input;
  const mounts: ProjectMount[] = [];
  for (const name of PROJECT_SYSTEM_DIRECTORIES) {
    const lower = system.directories[name];
    if (!lower) throw new Error(`PROJECT_SYSTEM_INCOMPLETE: ${name}`);
    const view = path.join(viewRoot(disk), name);
    await mkdir(view, { recursive: true, mode: 0o755 });
    if (!(await isMountpoint(view))) {
      const layer = path.join(disk.home, SYSTEM_DIRECTORY, name);
      const upper = path.join(layer, "upper");
      const work = path.join(layer, "work");
      if (!(await stat(upper).catch(() => null))) {
        await mkdir(upper, { recursive: true });
        const original = await stat(lower);
        await chown(upper, original.uid, original.gid);
        await chmod(upper, original.mode & 0o7777);
      }
      await mkdir(work, { recursive: true, mode: 0o700 });
      await run(
        "mount",
        [
          "-t",
          "overlay",
          "overlay",
          "-o",
          `nosuid,nodev,lowerdir=${lower},upperdir=${upper},workdir=${work},redirect_dir=off,index=off,metacopy=off`,
          view,
        ],
        { timeout: input.timeoutMs },
      );
    }
    mounts.push({ source: view, target: `/${name}` });
  }
  const home = path.join(disk.home, HOME_DIRECTORY);
  await mkdir(home, { recursive: true, mode: 0o755 });
  const temporary = path.join(disk.home, TEMPORARY_DIRECTORY);
  await mkdir(temporary, { recursive: true });
  await chmod(temporary, 0o1777);
  mounts.push({ source: temporary, target: "/tmp" });
  return mounts;
}

export function projectHome(disk: ComputerDisk): string {
  return path.join(disk.home, HOME_DIRECTORY);
}

export async function unmountProjectSystem(disk: ComputerDisk, timeoutMs: number): Promise<void> {
  for (const name of PROJECT_SYSTEM_DIRECTORIES) {
    const view = path.join(viewRoot(disk), name);
    if (await isMountpoint(view)) await run("umount", [view], { timeout: timeoutMs });
  }
}

export async function copyFrozenDisk(input: {
  readonly mountpoint: string;
  readonly image: string;
  readonly target: string;
  readonly freezeTimeoutMs: number;
}): Promise<void> {
  await mkdir(path.dirname(input.target), { recursive: true, mode: 0o700 });
  const partial = `${input.target}.partial`;
  await run("fsfreeze", ["--freeze", input.mountpoint], { timeout: input.freezeTimeoutMs });
  try {
    await copyDisk(input.image, partial);
  } finally {
    await run("fsfreeze", ["--unfreeze", input.mountpoint], { timeout: input.freezeTimeoutMs });
  }
  await rename(partial, input.target);
}

export async function copyDisk(source: string, target: string): Promise<void> {
  try {
    await run("cp", ["--sparse=always", "--reflink=auto", "--", source, target], {
      timeout: DISK_COPY_MS,
    });
  } catch (cause) {
    await rm(target, { force: true });
    const { killed, signal, code, stderr } = cause as ExecFileException;
    const why = killed
      ? `${DISK_COPY_MS / 60_000} 分钟没复制完`
      : signal
        ? `被 ${signal} 停掉`
        : `退出码 ${code}`;
    throw new Error(`复制磁盘没做成：${why} ${stderr?.trim() ?? ""}`.trim(), { cause });
  }
}

export async function thawProjectDisk(disk: ComputerDisk, timeoutMs: number): Promise<void> {
  if (await isMountpoint(disk.home))
    await run("fsfreeze", ["--unfreeze", disk.home], { timeout: timeoutMs }).catch(() => undefined);
}
