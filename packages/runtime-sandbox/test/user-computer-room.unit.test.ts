import { spawn } from "node:child_process";
import { once } from "node:events";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { UserComputerClient } from "../src/user-computer/client.ts";
import { parseUserComputerConfig } from "../src/user-computer/config.ts";
import { computerDraftKey, UserComputerManager } from "../src/user-computer/manager.ts";
import { computersThatFit } from "../src/user-computer/memory.ts";
import { serveUserComputers } from "../src/user-computer/protocol.ts";

const MIB = 1024 * 1024;
const LIMIT = 16 * MIB;
const RESERVE = 4096 * MIB;

const cleanups: (() => Promise<unknown>)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

describe("还能再开几台电脑", () => {
  const fits = (change: Partial<Parameters<typeof computersThatFit>[0]>) =>
    computersThatFit({
      availableBytes: RESERVE + 4 * LIMIT,
      reserveBytes: RESERVE,
      promisedToLinesBytes: 0,
      computerLimitBytes: LIMIT,
      usedByBusyBytes: [],
      usedByIdleBytes: [],
      ...change,
    });

  it("空着的内存去掉预留，每台按最多能用到的算，够几台就是几台", () => {
    expect(fits({})).toBe(4);
    expect(fits({ availableBytes: RESERVE + 4 * LIMIT - 1 })).toBe(3);
    expect(fits({ availableBytes: RESERVE + 20 * LIMIT })).toBe(20);
  });

  it("正在用的电脑以后还会涨，没涨到上限的部分先替它留着", () => {
    expect(fits({ usedByBusyBytes: [0] })).toBe(3);
    expect(fits({ usedByBusyBytes: [LIMIT / 2, LIMIT / 2] })).toBe(3);
    expect(fits({ usedByBusyBytes: [LIMIT] })).toBe(4);
  });

  it("所有电脑都涨到上限，也不会超过空着的内存", () => {
    const availableBytes = RESERVE + 9.5 * LIMIT;
    const usedByBusyBytes = [0, LIMIT / 4, LIMIT / 2];
    const more = fits({ availableBytes, usedByBusyBytes });
    const mayStillTake = usedByBusyBytes.reduce((total, used) => total + LIMIT - used, 0);
    expect(more).toBe(7);
    expect(mayStillTake + more * LIMIT).toBeLessThanOrEqual(availableBytes - RESERVE);
  });

  it("答应给项目线的不能再给别人", () => {
    expect(fits({ promisedToLinesBytes: 3 * LIMIT })).toBe(1);
  });

  it("闲着的电脑可以收掉，它占着的内存算进来", () => {
    expect(fits({ availableBytes: RESERVE, usedByIdleBytes: [LIMIT, LIMIT / 2] })).toBe(1);
    expect(fits({ availableBytes: RESERVE, usedByIdleBytes: [LIMIT / 4] })).toBe(0);
  });

  it("反向：内存已经低过预留时是 0，不会是负数", () => {
    expect(fits({ availableBytes: RESERVE - 9 * LIMIT })).toBe(0);
  });
});

function fakeDocker(containersFile: string): string {
  return `#!/usr/bin/env node
const fs = require("node:fs");
const [group, verb, ...rest] = process.argv.slice(2);
const containers = JSON.parse(fs.readFileSync(${JSON.stringify(containersFile)}, "utf8"));
if (group === "container" && verb === "ls") {
  process.stdout.write(containers.map(({ Id }) => Id + "\\n").join(""));
  process.exit(0);
}
if (group === "container" && verb === "inspect") {
  const found = containers.find(({ Id }) => rest.includes(Id));
  if (!found) process.exit(1);
  process.stdout.write(JSON.stringify(found));
  process.exit(0);
}
process.exit(1);
`;
}

async function sandboxProcess(containerId: string): Promise<void> {
  const child = spawn(
    process.execPath,
    [
      "-e",
      `const used = Buffer.alloc(${2 * LIMIT}, 1); process.stdout.write("up"); setInterval(() => used.at(0), 1000);`,
      containerId,
    ],
    { argv0: "runsc-sandbox", stdio: ["ignore", "pipe", "ignore"] },
  );
  cleanups.push(async () => {
    child.kill("SIGKILL");
    await once(child, "exit");
  });
  await once(child.stdout, "data");
}

async function service(
  open: readonly { readonly key: string; readonly running: boolean; readonly used?: boolean }[],
) {
  const directory = await mkdtemp(path.join(tmpdir(), "computer-room-"));
  cleanups.push(() => rm(directory, { recursive: true, force: true }));
  const executable = path.join(directory, "docker");
  const containersFile = path.join(directory, "containers.json");
  const idOf = (index: number) => `${path.basename(directory)}-${index}`;
  for (const [index, { used }] of open.entries()) if (used) await sandboxProcess(idOf(index));
  await writeFile(executable, fakeDocker(containersFile));
  await chmod(executable, 0o755);
  await writeFile(
    containersFile,
    JSON.stringify(
      open.map(({ key, running }, index) => ({
        Id: idOf(index),
        State: { Running: running },
        Config: { Labels: { "io.himawari.computer": key } },
      })),
    ),
  );
  const manager = new UserComputerManager(
    parseUserComputerConfig({
      schemaVersion: "user-computers.v1",
      docker: { executable, host: null },
      runtime: "runc",
      image: { reference: null, digest: `sha256:${"a".repeat(64)}` },
      stateDirectory: path.join(directory, "state"),
      socket: { path: path.join(directory, "computers.sock"), groupId: 0 },
      disk: { mode: "directory", sizeBytes: 64 * MIB, draftSizeBytes: 64 * MIB },
      resources: { memoryBytes: LIMIT, cpus: 1, maxProcesses: 64 },
      admission: { startBytes: MIB, reserveBytes: RESERVE, waitMs: 1000, pollMs: 100 },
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
      hostPaths: { runtimeRoots: [], seedRoots: [] },
    }),
    { availableMemoryBytes: async () => RESERVE + 6 * LIMIT },
  );
  cleanups.push(() => manager.close());
  const socketPath = path.join(directory, "room.sock");
  return { manager, socketPath };
}

async function listen(
  computers: Parameters<typeof serveUserComputers>[0],
  socketPath: string,
): Promise<UserComputerClient> {
  const server = await serveUserComputers(computers, socketPath);
  cleanups.push(() => new Promise((resolve) => server.close(resolve)));
  return new UserComputerClient(socketPath);
}

describe("主程序问电脑服务还能再做几件", () => {
  const draft = (name: string) => ({ ownerId: "owner-1", draft: name });

  it("还没开电脑的活替它留一份；开着而且用满了的，不再另留", async () => {
    const { manager, socketPath } = await service([
      { key: computerDraftKey("owner-1", "run-open"), running: true, used: true },
      { key: computerDraftKey("owner-1", "run-just-opened"), running: true },
      { key: computerDraftKey("owner-1", "run-over"), running: false },
    ]);
    const client = await listen(manager, socketPath);
    const roomBeside = async (...names: string[]) =>
      (await client.roomForMore({ drafts: names.map(draft) })).more;
    expect(await roomBeside("run-open")).toBe(6);
    expect(await roomBeside("run-open", "run-just-opened")).toBe(5);
    expect(await roomBeside("run-open", "run-just-opened", "run-not-opened-yet")).toBe(4);
    expect(await roomBeside("run-open", "run-not-opened-yet", "run-not-opened-yet")).toBe(5);
  });

  it("开着没人用的电脑能收掉，它占的内存算进来；手上那件活自己的电脑不算", async () => {
    const { manager, socketPath } = await service([
      { key: computerDraftKey("owner-1", "run-paused"), running: true, used: true },
    ]);
    const client = await listen(manager, socketPath);
    expect((await client.roomForMore({ drafts: [] })).more).toBeGreaterThanOrEqual(8);
    await expect(client.roomForMore({ drafts: [draft("run-paused")] })).resolves.toEqual({
      more: 6,
    });
  });

  it("反向：没写是哪几件就拒绝；旧版电脑服务不认识这个问题，也是明确的失败", async () => {
    const { manager, socketPath } = await service([]);
    const client = await listen(manager, socketPath);
    await expect(client.roomForMore({} as never)).rejects.toMatchObject({
      code: "COMPUTER_REQUEST_INVALID",
    });
    const old = await listen({ exec: manager.exec.bind(manager) } as never, `${socketPath}.old`);
    await expect(old.roomForMore({ drafts: [] })).rejects.toMatchObject({
      code: "COMPUTER_REQUEST_INVALID",
    });
  });
});
