import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { type AddressInfo, createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { UserComputerClient } from "../src/user-computer/client.ts";
import { parseUserComputerConfig } from "../src/user-computer/config.ts";
import { connectToProgram, join } from "../src/user-computer/door.ts";
import { UserComputerManager } from "../src/user-computer/manager.ts";
import { serveUserComputers } from "../src/user-computer/protocol.ts";

const { readPrograms, serveDoor } = (await import(
  new URL("../computer-image/project-tools/project-program.mjs", import.meta.url).href
)) as {
  readonly readPrograms: (
    source: string,
    folder: string,
  ) =>
    | readonly {
        readonly name: string;
        readonly port: number;
        readonly url: string;
        readonly command: readonly string[] | null;
        readonly cwd: string;
        readonly env: Readonly<Record<string, string>>;
      }[]
    | null;
  readonly serveDoor: (port: number, host?: string) => Promise<Server>;
};

const MIB = 1024 * 1024;
const LINE = { ownerId: "owner-1", project: "shop", line: "one" };
const cleanups: (() => Promise<unknown>)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const portOf = (server: Server) => (server.address() as AddressInfo).port;
const closing = (server: Server) => () => new Promise((resolve) => server.close(resolve));

async function directory() {
  const made = await mkdtemp(path.join(tmpdir(), "project-door-"));
  cleanups.push(() => rm(made, { recursive: true, force: true }));
  return made;
}

async function program(answer: (socket: Socket) => void) {
  const server = createServer(answer);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(closing(server));
  return portOf(server);
}

async function door() {
  const server = await serveDoor(0, "127.0.0.1");
  cleanups.push(closing(server));
  return portOf(server);
}

async function everything(socket: Socket) {
  const chunks: Buffer[] = [];
  for await (const chunk of socket) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

const config = (stateDirectory: string, executable: string) =>
  parseUserComputerConfig({
    schemaVersion: "user-computers.v1",
    docker: { executable, host: null },
    runtime: "runsc",
    image: { reference: null, digest: `sha256:${"a".repeat(64)}` },
    stateDirectory,
    socket: { path: path.join(stateDirectory, "computers.sock"), groupId: null },
    disk: { mode: "loop", sizeBytes: 64 * MIB, draftSizeBytes: 64 * MIB },
    resources: { memoryBytes: 256 * MIB, cpus: 1, maxProcesses: 64 },
    admission: { startBytes: MIB, reserveBytes: MIB, waitMs: 100, pollMs: 50 },
    idle: {
      stopAfterMs: 900_000,
      browserStopAfterMs: 259_200_000,
      checkIntervalMs: 60_000,
      staleAfterMs: 2_592_000_000,
      draftAbandonAfterMs: 86_400_000,
    },
    commandTimeoutMs: 5000,
    stopGraceSeconds: 1,
    beforeStop: null,
    hostPaths: { runtimeRoots: [], seedRoots: [] },
    projects: {
      image: { reference: null, digest: `sha256:${"b".repeat(64)}` },
      resources: {
        memoryBytes: 1024 * MIB,
        maxProcesses: 512,
        cpuShares: 128,
        oomScoreAdjust: 500,
        runBytes: MIB,
        sharedMemoryBytes: MIB,
      },
      disk: { sizeBytes: 1024 * MIB, startBytes: 256 * MIB, reserveBytes: 0 },
      network: { pool: "10.231.0.0/16", proxyPort: 3128, reviewWaitMs: 1000 },
      relaySocket: "/run/himawari/project-models.sock",
      keepAfterUseMs: 1000,
    },
  });

describe("通往项目电脑里跑着的程序的那条路", () => {
  it("只听本机的程序也连得到；程序先开口说的话一个字不丢；反向：没在听的端口、电脑自己的门、乱写的端口都连不上", async () => {
    const doorPort = await door();
    const greets = await program((socket) => socket.end("hello-first"));
    const socketPath = path.join(await directory(), "computers.sock");
    const served = await serveUserComputers(
      {
        door: async (input: { port: number }, stream: Socket) => {
          const opened = await connectToProgram("127.0.0.1", input.port, 2000, doorPort);
          stream.write(`${JSON.stringify({ ok: true, result: {} })}\n`);
          await join(stream, opened);
        },
      } as unknown as UserComputerManager,
      socketPath,
    );
    cleanups.push(closing(served));
    const client = new UserComputerClient(socketPath);
    expect(await everything(await client.door({ ...LINE, port: greets }))).toBe("hello-first");
    for (const port of [1, doorPort, 0, 70_000])
      await expect(client.door({ ...LINE, port })).rejects.toMatchObject({
        code: "COMPUTER_PROGRAM_NOT_RUNNING",
      });
  });

  it("反向：电脑在休眠就说没在跑，不为了看一眼把它叫醒；端口和线写得不对直接拒绝", async () => {
    const state = await directory();
    const docker = path.join(state, "docker");
    const asked = path.join(state, "asked");
    await writeFile(docker, `#!/bin/sh\necho "$@" >> ${asked}\nexit 1\n`);
    await chmod(docker, 0o755);
    const manager = new UserComputerManager(config(state, docker));
    cleanups.push(() => manager.close());
    const socketPath = path.join(state, "computers.sock");
    const served = await serveUserComputers(manager, socketPath);
    cleanups.push(closing(served));
    const client = new UserComputerClient(socketPath);
    await expect(client.door({ ...LINE, port: 3000 })).rejects.toMatchObject({
      code: "COMPUTER_PROGRAM_NOT_RUNNING",
    });
    for (const wrong of [{ port: 0 }, { port: 1.5 }, { port: 70_000 }, { port: 3000, line: " " }])
      await expect(client.door({ ...LINE, ...wrong })).rejects.toMatchObject({
        code: "COMPUTER_REQUEST_INVALID",
      });
  });
});

describe("怎么启动写在 .claude/launch.json 里（和 Claude Code 桌面版的预览同一种格式）", () => {
  it("读得懂注释、多余的逗号、文件夹、环境变量和写明的地址", () => {
    const source = `{ // 说明里的 "引号"
      "version": "0.0.1", /* 两个程序 */
      "configurations": [
        { "name": "we//b", "runtimeExecutable": "npm", "runtimeArgs": ["run", "dev"], "cwd": "\${workspaceFolder}/web" },
        { "name": "api", "program": "server.js", "args": ["-v"], "port": 8080, "env": { "A": "b" }, },
        { "name": "secure", "url": "https://app.localhost:8443" },
      ],
    }`;
    expect(readPrograms(source, "/work")).toEqual([
      {
        name: "we//b",
        port: 3000,
        url: "http://localhost:3000",
        command: ["npm", "run", "dev"],
        cwd: "/work/web",
        env: { PORT: "3000" },
      },
      {
        name: "api",
        port: 8080,
        url: "http://localhost:8080",
        command: ["node", "server.js", "-v"],
        cwd: "/work",
        env: { PORT: "8080", A: "b" },
      },
      {
        name: "secure",
        port: 8443,
        url: "https://app.localhost:8443",
        command: null,
        cwd: "/work",
        env: { PORT: "8443" },
      },
    ]);
  });

  it.each([
    ["不是 JSON", "{"],
    ["没有程序", '{"configurations":[]}'],
    ["指到外面的网站", '{"configurations":[{"name":"x","url":"https://example.com"}]}'],
    ["端口和地址对不上", '{"configurations":[{"name":"x","port":1,"url":"http://localhost:2"}]}'],
    ["没写名字", '{"configurations":[{"port":3000}]}'],
  ])("反向：%s就说读不懂", (_name, source) => {
    expect(readPrograms(source, "/work")).toBeNull();
  });
});
