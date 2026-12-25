import { chown, lstat, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseUserComputerConfig } from "../src/user-computer/config.ts";
import { computerDiskPaths } from "../src/user-computer/disk.ts";
import { computerOwnerKey, UserComputerManager } from "../src/user-computer/manager.ts";

const MIB = 1024 * 1024;
const HOST_SERVICE_UID = 4242;
const cleanups: Array<() => Promise<unknown>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function setup() {
  const directory = await mkdtemp(path.join(tmpdir(), "computer-seed-"));
  cleanups.push(() => rm(directory, { recursive: true, force: true }));
  const seeds = path.join(directory, "seeds");
  const source = path.join(seeds, "workspace");
  await mkdir(path.join(source, "房源"), { recursive: true });
  await writeFile(path.join(source, "房源", "A01.md"), "中目黑\n");
  await mkdir(path.join(source, ".git"));
  await writeFile(path.join(source, ".git", "HEAD"), "ref: refs/heads/main\n");
  for (const name of [".himawari-recovery", ".himawari-trash"]) {
    await mkdir(path.join(source, name), { mode: 0o700 });
    await writeFile(path.join(source, name, "host-only"), "host\n");
  }
  const otherOwner = process.getuid?.() === 0;
  if (otherOwner)
    for (const entry of [
      source,
      path.join(source, "房源"),
      path.join(source, "房源", "A01.md"),
      path.join(source, ".himawari-recovery"),
    ])
      await chown(entry, HOST_SERVICE_UID, HOST_SERVICE_UID);
  const stateDirectory = path.join(directory, "state");
  const config = parseUserComputerConfig({
    schemaVersion: "user-computers.v1",
    docker: { executable: "/bin/false", host: null },
    runtime: "runc",
    image: { reference: null, digest: `sha256:${"a".repeat(64)}` },
    stateDirectory,
    socket: { path: path.join(directory, "computers.sock"), groupId: 0 },
    disk: { mode: "directory", sizeBytes: 64 * MIB, draftSizeBytes: 64 * MIB },
    resources: { memoryBytes: 256 * MIB, cpus: 1, maxProcesses: 64 },
    admission: { startBytes: MIB, reserveBytes: MIB, waitMs: 1000, pollMs: 100 },
    idle: {
      stopAfterMs: 900_000,
      browserStopAfterMs: 259_200_000,
      checkIntervalMs: 60_000,
      staleAfterMs: 2_592_000_000,
      draftAbandonAfterMs: 86_400_000,
    },
    commandTimeoutMs: 10_000,
    stopGraceSeconds: 1,
    beforeStop: null,
    hostPaths: { runtimeRoots: [], seedRoots: [seeds] },
  });
  const manager = new UserComputerManager(config, {
    availableMemoryBytes: async () => 64 * 1024 * MIB,
  });
  cleanups.push(() => manager.close());
  const workspace = path.join(
    computerDiskPaths(stateDirectory, computerOwnerKey("owner-1")).home,
    "workspace",
  );
  return { manager, source, workspace, otherOwner };
}

describe("把主机工作目录复制进电脑 [I-261208-fzrs]", () => {
  it("不复制主机自己的 .himawari- 目录，用户的文件和 .git 照样复制", async () => {
    const { manager, source, workspace } = await setup();
    const seeded = await manager.seedWorkspace({ ownerId: "owner-1", source });
    expect(seeded.copied).toBe(true);
    expect((await readdir(workspace)).sort()).toEqual([".git", "房源"]);
    expect(await readFile(path.join(workspace, "房源", "A01.md"), "utf8")).toBe("中目黑\n");
    expect(await readFile(path.join(workspace, ".git", "HEAD"), "utf8")).toBe(
      "ref: refs/heads/main\n",
    );
  });

  it("复制进去的文件归复制它的账号（电脑里跑命令的账号），不带主机服务账号的属主", async () => {
    const { manager, source, workspace, otherOwner } = await setup();
    await manager.seedWorkspace({ ownerId: "owner-1", source });
    const expected = process.getuid?.();
    for (const entry of [
      workspace,
      path.join(workspace, "房源"),
      path.join(workspace, "房源", "A01.md"),
    ])
      expect((await lstat(entry)).uid).toBe(expected);
    if (otherOwner) expect((await lstat(source)).uid).toBe(HOST_SERVICE_UID);
  });
});
