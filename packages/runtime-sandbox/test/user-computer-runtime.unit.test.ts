import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseUserComputerConfig } from "../src/user-computer/config.ts";
import { UserComputerManager } from "../src/user-computer/manager.ts";

const MIB = 1024 * 1024;
const DOCKER_DEFAULT_CPU_SHARES = 1024;
const DOCKER_DEFAULT_SHARED_MEMORY = 64 * MIB;

function fakeDocker(directory: string): string {
  return `#!/usr/bin/env node
const fs = require("node:fs");
const directory = ${JSON.stringify(directory)};
const given = process.argv.slice(2);
const args = given[0] === "--host" ? given.slice(2) : given;
fs.appendFileSync(directory + "/calls", args.slice(0, 2).join(" ") + "\\n");
const file = directory + "/container.json";
const read = () => { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; } };
const [group, verb] = args;
if (group === "network" && verb === "inspect") {
  process.stdout.write(JSON.stringify({ Internal: true, IPAM: { Config: [{ Gateway: "127.0.0.1", Subnet: "127.0.0.0/8" }] } }));
  process.exit(0);
}
if (group === "image") process.exit(0);
if (group === "container" && verb === "inspect") {
  const current = read();
  if (!current) process.exit(1);
  process.stdout.write(JSON.stringify(current));
  process.exit(0);
}
if (group === "container" && verb === "create") {
  const labels = {};
  const binds = [];
  args.forEach((value, index) => {
    if (value === "--label") {
      const [name, ...rest] = args[index + 1].split("=");
      labels[name] = rest.join("=");
    }
    if (value === "--mount") {
      const source = args[index + 1].split(",").find((part) => part.startsWith("source="));
      if (source) binds.push(source.slice("source=".length));
    }
  });
  const shares = args.indexOf("--cpu-shares");
  const cpuShares = shares === -1 ? ${DOCKER_DEFAULT_CPU_SHARES} : Number(args[shares + 1]);
  const shared = args.indexOf("--shm-size");
  const sharedMemory = shared === -1 ? ${DOCKER_DEFAULT_SHARED_MEMORY} : Number(args[shared + 1]);
  fs.writeFileSync(file, JSON.stringify({ Id: "computer-1", State: { Running: false }, Config: { Labels: labels }, Binds: binds, CpuShares: cpuShares, ShmSize: sharedMemory }));
  process.exit(0);
}
if (group === "container" && verb === "rm") {
  fs.rmSync(file, { force: true });
  process.exit(0);
}
if (group === "container" && verb === "ls") {
  const current = read();
  if (current) process.stdout.write(current.Id + "\\n");
  process.exit(0);
}
if (group === "container" && verb === "start") {
  const current = read();
  const missing = current.Binds.find((source) => !fs.existsSync(source));
  if (missing) {
    process.stderr.write('Error response from daemon: invalid mount config for type "bind": bind source path does not exist: ' + missing + "\\n");
    process.exit(1);
  }
  current.State.Running = true;
  fs.writeFileSync(file, JSON.stringify(current));
  process.exit(0);
}
if (group === "exec" && verb === "--interactive") {
  process.stdout.write(args.includes("env") ? JSON.stringify(process.env) : "ran");
  process.exit(0);
}
process.exit(0);
`;
}

const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function answerOnSocket(directory: string): Promise<string> {
  const socket = path.join(directory, "docker.sock");
  const server = createServer((request, response) => {
    const answer = (status: number, body: string) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(body);
    };
    if (request.url?.startsWith("/networks/")) {
      answer(
        200,
        JSON.stringify({
          Internal: true,
          IPAM: { Config: [{ Gateway: "127.0.0.1", Subnet: "127.0.0.0/8" }] },
        }),
      );
      return;
    }
    readFile(path.join(directory, "container.json"), "utf8").then(
      (current) => answer(200, current),
      () => answer(404, JSON.stringify({ message: "No such container" })),
    );
  });
  await new Promise<void>((resolve) => server.listen(socket, resolve));
  cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
  return `unix://${socket}`;
}

async function setup(options: { readonly onSocket?: boolean } = {}) {
  const directory = await mkdtemp(path.join(tmpdir(), "computer-runtime-"));
  cleanups.push(() => rm(directory, { recursive: true, force: true }));
  const executable = path.join(directory, "docker");
  await writeFile(executable, fakeDocker(directory));
  await chmod(executable, 0o755);
  const releases = path.join(directory, "releases");
  await mkdir(path.join(releases, "old"), { recursive: true });
  const config = parseUserComputerConfig({
    schemaVersion: "user-computers.v1",
    docker: { executable, host: options.onSocket ? await answerOnSocket(directory) : null },
    runtime: "runc",
    image: { reference: null, digest: `sha256:${"a".repeat(64)}` },
    stateDirectory: path.join(directory, "state"),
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
    hostPaths: { runtimeRoots: [releases], seedRoots: [] },
  });
  const manager = new UserComputerManager(config, {
    availableMemoryBytes: async () => 64 * 1024 * MIB,
  });
  cleanups.push(() => manager.close());
  const container = path.join(directory, "container.json");
  const readContainer = async () =>
    JSON.parse(await readFile(container, "utf8")) as {
      State: { Running: boolean };
      Binds: string[];
      CpuShares: number;
      ShmSize: number;
    };
  const powerOff = async () => {
    const current = await readContainer();
    current.State.Running = false;
    await writeFile(container, JSON.stringify(current));
  };
  const calls = path.join(directory, "calls");
  const programsStarted = async () => (await readFile(calls, "utf8")).trim().split("\n");
  const forgetCalls = () => writeFile(calls, "");
  return { manager, releases, readContainer, powerOff, programsStarted, forgetCalls };
}

const call = (runtime?: string) => ({
  ownerId: "owner-1",
  argv: ["true"],
  allowedDomains: [],
  deadlineAt: new Date(Date.now() + 60_000).toISOString(),
  maxOutputBytes: 4096,
  ...(runtime ? { runtime } : {}),
});

describe("电脑和旁边的服务抢处理器时", () => {
  it("开出来的电脑份额比没设过的容器低，跑满也让服务先用", async () => {
    const { manager, readContainer } = await setup();
    await manager.exec(call());
    const { CpuShares } = await readContainer();
    expect(CpuShares).toBeGreaterThan(0);
    expect(CpuShares).toBeLessThan(DOCKER_DEFAULT_CPU_SHARES);
  }, 20_000);
});

describe("[I-261228-mjnl] 浏览器要拿共享内存画画面", () => {
  it("给电脑一半的内存当共享内存，不用 Docker 默认的 64 MB", async () => {
    const { manager, readContainer } = await setup();
    await manager.exec(call());
    expect((await readContainer()).ShmSize).toBe(128 * MIB);
  }, 20_000);
});

describe("电脑已经开着，再跑一条命令", () => {
  it("只启动一次 docker 程序，看电脑和网络在不在直接问 Docker", async () => {
    const { manager, programsStarted, forgetCalls } = await setup({ onSocket: true });
    await manager.exec(call());
    await forgetCalls();
    const result = await manager.exec(call());
    expect(new TextDecoder().decode(result.stdout)).toBe("ran");
    expect(await programsStarted()).toEqual(["exec --interactive"]);
  }, 20_000);

  it("电脑被关掉以后，下一条命令先把它开起来", async () => {
    const { manager, powerOff, readContainer } = await setup({ onSocket: true });
    await manager.exec(call());
    await powerOff();
    await manager.exec(call());
    expect((await readContainer()).State.Running).toBe(true);
  }, 20_000);
});

describe("电脑里的命令访问自己开的本机服务时", () => {
  it("[I-COMPUTER-HOME] 本机地址不走出网代理，别的地址照走", async () => {
    const { manager } = await setup();
    const result = await manager.exec({ ...call(), argv: ["env"] });
    const environment = JSON.parse(new TextDecoder().decode(result.stdout)) as NodeJS.ProcessEnv;
    expect(environment["HTTPS_PROXY"]).toMatch(/^http:/);
    for (const name of ["NO_PROXY", "no_proxy"])
      expect(environment[name]?.split(",")).toEqual(["localhost", "127.0.0.1", "::1"]);
  }, 20_000);
});

describe("电脑挂的程序目录被删掉后", () => {
  it("不带程序目录的调用重建电脑，不再挂已删的目录 [I-261212-drea]", async () => {
    const { manager, releases, readContainer, powerOff } = await setup();
    const old = path.join(releases, "old");
    await manager.exec(call(old));
    expect((await readContainer()).Binds).toContain(old);
    await powerOff();
    await rm(old, { recursive: true, force: true });
    const result = await manager.exec(call());
    expect(new TextDecoder().decode(result.stdout)).toBe("ran");
    const rebuilt = await readContainer();
    expect(rebuilt.State.Running).toBe(true);
    expect(rebuilt.Binds).not.toContain(old);
  }, 20_000);

  it("反向：程序目录还在时，不带程序目录的调用照旧挂着它", async () => {
    const { manager, releases, readContainer, powerOff } = await setup();
    const old = path.join(releases, "old");
    await manager.exec(call(old));
    await powerOff();
    await manager.exec(call());
    expect((await readContainer()).Binds).toContain(old);
  }, 20_000);
});
