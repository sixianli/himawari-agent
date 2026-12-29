import { spawn } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { connect, createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UserComputerClient } from "../src/user-computer/client.ts";
import { parseUserComputerConfig } from "../src/user-computer/config.ts";
import { KEPT_COMMANDS_DIRECTORY } from "../src/user-computer/kept-commands.ts";
import { UserComputerManager } from "../src/user-computer/manager.ts";
import { serveUserComputers } from "../src/user-computer/protocol.ts";
import type { UserComputerExecInput } from "../src/user-computer/types.ts";

const MIB = 1024 * 1024;
const EVERY_PROCESS = "/proc/[0-9]*";
const HOST_PROGRAM = fileURLToPath(new URL("../src/user-computer/host-main.ts", import.meta.url));

function fakeDocker(directory: string): string {
  return `#!/usr/bin/env node
const fs = require("node:fs");
const { spawn } = require("node:child_process");
const directory = ${JSON.stringify(directory)};
const args = process.argv.slice(2);
const file = directory + "/container.json";
const read = () => { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; } };
const write = (container) => {
  const draft = file + "." + process.pid;
  fs.writeFileSync(draft, JSON.stringify(container));
  fs.renameSync(draft, file);
};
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
  args.forEach((value, index) => {
    if (value !== "--label") return;
    const [name, ...rest] = args[index + 1].split("=");
    labels[name] = rest.join("=");
  });
  write({ Id: "computer-" + Date.now(), State: { Running: false }, Config: { Labels: labels } });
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
if (group === "container" && (verb === "start" || verb === "stop")) {
  const current = read();
  current.State.Running = verb === "start";
  write(current);
  process.exit(0);
}
if (group === "exec") {
  let index = 1;
  while (args[index].startsWith("--")) index += args[index] === "--interactive" ? 1 : 2;
  const current = read();
  if (!current?.State.Running || args[index] !== current.Id) {
    process.stderr.write("Error response from daemon: No such container: " + args[index] + "\\n");
    process.exit(1);
  }
  const childrenFirst = fs.existsSync(directory + "/children-first");
  const [program, ...rest] = args.slice(index + 1).map((part) => {
    const script = part.replaceAll(${JSON.stringify(KEPT_COMMANDS_DIRECTORY)}, directory + "/commands");
    if (!childrenFirst || !script.includes(${JSON.stringify(EVERY_PROCESS)})) return script;
    fs.appendFileSync(directory + "/children-first", "listed\\n");
    return script.replaceAll(${JSON.stringify(EVERY_PROCESS)}, "$(ls -d /proc/[0-9]* | sort -t / -k 3 -n -r)");
  });
  const inner = spawn(program, rest, { stdio: ["ignore", "pipe", "pipe"], detached: true });
  inner.stdout.pipe(process.stdout);
  inner.stderr.pipe(process.stderr);
  fs.appendFileSync(directory + "/clients", process.pid + "\\n");
  inner.on("close", (code) => process.exit(code ?? 137));
} else process.exit(0);
`;
}

const cleanups: (() => Promise<void> | void)[] = [];

beforeEach(async () => {
  const programs = await mkdtemp(path.join(tmpdir(), "computer-programs-"));
  cleanups.push(() => rm(programs, { recursive: true, force: true }));
  for (const name of ["mount", "umount", "iptables"]) {
    await writeFile(path.join(programs, name), "#!/bin/sh\nexit 0\n");
    await chmod(path.join(programs, name), 0o755);
  }
  vi.stubEnv("PATH", `${programs}:${process.env["PATH"] ?? ""}`);
});

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.unstubAllEnvs();
});

async function host() {
  const directory = await mkdtemp(path.join(tmpdir(), "computer-kept-"));
  cleanups.push(() =>
    rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }),
  );
  const executable = path.join(directory, "docker");
  await writeFile(executable, fakeDocker(directory));
  await chmod(executable, 0o755);
  const releases = path.join(directory, "releases");
  for (const release of ["old", "new"])
    await mkdir(path.join(releases, release), { recursive: true });
  const socketPath = path.join(directory, "computers.sock");
  const settings = {
    schemaVersion: "user-computers.v1",
    docker: { executable, host: null },
    runtime: "runc",
    image: { reference: null, digest: `sha256:${"a".repeat(64)}` },
    stateDirectory: path.join(directory, "state"),
    socket: { path: socketPath, groupId: 0 },
    disk: { mode: "directory", sizeBytes: 64 * MIB, draftSizeBytes: 64 * MIB },
    resources: { memoryBytes: 256 * MIB, cpus: 1, maxProcesses: 64 },
    admission: { startBytes: MIB, reserveBytes: MIB, waitMs: 1000, pollMs: 100 },
    idle: {
      stopAfterMs: 1,
      browserStopAfterMs: 259_200_000,
      checkIntervalMs: 60_000,
      staleAfterMs: 2_592_000_000,
      draftAbandonAfterMs: 86_400_000,
    },
    commandTimeoutMs: 10_000,
    stopGraceSeconds: 1,
    beforeStop: null,
    hostPaths: { runtimeRoots: [releases], seedRoots: [] },
  };
  const config = parseUserComputerConfig(settings);
  const start = async () => {
    const manager = new UserComputerManager(config, {
      availableMemoryBytes: async () => 64 * 1024 * MIB,
    });
    const adopted = await manager.adoptCommands();
    await rm(socketPath, { force: true });
    const server = await serveUserComputers(manager, socketPath);
    const sockets = new Set<{ destroy(): void }>();
    server.on("connection", (socket) => {
      sockets.add(socket);
      socket.once("close", () => sockets.delete(socket));
    });
    let running = true;
    const crash = async () => {
      if (!running) return;
      running = false;
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      const clients = await readFile(path.join(directory, "clients"), "utf8").catch(() => "");
      for (const pid of clients.split("\n").filter(Boolean))
        try {
          process.kill(Number(pid), "SIGKILL");
        } catch {}
      await manager.close();
    };
    cleanups.push(crash);
    return { manager, adopted, crash };
  };
  const startInstalled = async () => {
    const file = path.join(directory, "computers.json");
    await writeFile(
      file,
      JSON.stringify({
        ...settings,
        socket: { path: socketPath, groupId: null },
        idle: { ...settings.idle, checkIntervalMs: 50 },
      }),
    );
    const child = spawn(process.execPath, [HOST_PROGRAM, "--config", file], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    const crash = async () => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      const exited = new Promise((resolve) => child.once("exit", resolve));
      child.kill("SIGKILL");
      await exited;
    };
    cleanups.push(crash);
    let events = "";
    child.stderr.on("data", (chunk: Buffer) => {
      events += chunk.toString("utf8");
    });
    await new Promise<void>((resolve, reject) => {
      child.once("exit", (code) => reject(new Error(`HOST_EXITED:${code}:${events}`)));
      child.stdout.on("data", (chunk: Buffer) => {
        if (chunk.toString("utf8").includes("USER_COMPUTER_HOST_READY")) resolve();
      });
    });
    return { crash, events: () => events };
  };
  const container = async () =>
    JSON.parse(await readFile(path.join(directory, "container.json"), "utf8")) as {
      Id: string;
      State: { Running: boolean };
      Config: { Labels: Record<string, string> };
    };
  return {
    directory,
    releases,
    start,
    startInstalled,
    container,
    client: new UserComputerClient(socketPath),
    socketPath,
  };
}

const command = (script: string, more: Partial<UserComputerExecInput> = {}) => ({
  ownerId: "owner-1",
  draft: "run-1",
  keep: "call-1",
  argv: ["sh", "-c", script],
  cwd: "/",
  allowedDomains: [],
  deadlineAt: new Date(Date.now() + 60_000).toISOString(),
  maxOutputBytes: 4096,
  ...more,
});

const again = (more: { keep?: string } = {}) => ({
  ownerId: "owner-1",
  draft: "run-1",
  keep: "call-1",
  deadlineAt: new Date(Date.now() + 60_000).toISOString(),
  maxOutputBytes: 4096,
  ...more,
});

const STOPPED = /^COMPUTER_(?:COMMAND_UNKNOWN|CANCELLED)$/;

const codeOf = (error: { code?: string }) => error.code;

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

const gate = (directory: string) => {
  const file = path.join(directory, "gate");
  return {
    wait: `while [ -d ${directory} ] && [ ! -e ${file} ]; do sleep 0.05; done`,
    open: () => writeFile(file, ""),
  };
};

const settle = () => new Promise((resolve) => setTimeout(resolve, 500));

const lines = async (file: string) =>
  (await readFile(file, "utf8").catch(() => "")).split("\n").filter(Boolean);

async function until(probe: () => Promise<boolean>) {
  const limit = Date.now() + 10_000;
  while (!(await probe())) {
    if (Date.now() > limit) throw new Error("WAIT_TIMED_OUT");
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

describe("电脑服务重启时，正在跑的命令不断", () => {
  it("电脑服务在命令跑到一半时重启：命令照样做完，结果由同一次调用收到，只跑了一遍", async () => {
    const { directory, start, client } = await host();
    const first = await start();
    const steps = path.join(directory, "steps");
    const { wait, open } = gate(directory);
    const running = client.exec(
      command(
        `echo begin >>${steps}; echo out; echo err >&2; ${wait}; echo end >>${steps}; exit 7`,
      ),
    );
    await until(async () => (await lines(steps)).includes("begin"));
    await first.crash();
    const second = await start();
    expect(second.adopted).toBe(1);
    await open();
    const result = await running;
    expect(result.exitCode).toBe(7);
    expect(text(result.stdout)).toBe("out\n");
    expect(text(result.stderr)).toBe("err\n");
    expect(await lines(steps)).toEqual(["begin", "end"]);
  }, 30_000);

  it("换了新的主程序也能按编号接回；命令做完以后再来取，结果还在", async () => {
    const { directory, start, client, socketPath } = await host();
    const first = await start();
    const steps = path.join(directory, "steps");
    const { wait, open } = gate(directory);
    const abandoned = client
      .exec(command(`echo begin >>${steps}; ${wait}; echo finished`))
      .catch(() => null);
    await until(async () => (await lines(steps)).includes("begin"));
    await first.crash();
    await start();
    const newer = new UserComputerClient(socketPath);
    const attached = newer.attach(again());
    await open();
    expect(text((await attached).stdout)).toBe("finished\n");
    expect(text((await newer.attach(again())).stdout)).toBe("finished\n");
    await abandoned;
    expect(await lines(steps)).toEqual(["begin"]);
  }, 30_000);

  it("重启后命令还在跑的电脑不会因为空闲被关掉；命令做完以后照常关", async () => {
    const { directory, start, client, container } = await host();
    const first = await start();
    const steps = path.join(directory, "steps");
    const { wait, open } = gate(directory);
    void client.exec(command(`echo begin >>${steps}; ${wait}`)).catch(() => undefined);
    await until(async () => (await lines(steps)).includes("begin"));
    await first.crash();
    const { manager } = await start();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(await manager.stopIdle()).toEqual([]);
    expect((await container()).State.Running).toBe(true);
    await open();
    await until(async () => (await manager.stopIdle()).length === 1);
    expect((await container()).State.Running).toBe(false);
  }, 30_000);

  it("上线时真正启动的电脑服务程序也这样：没人连着的命令照跑，它的电脑不被当成空闲关掉", async () => {
    const { directory, startInstalled, client, container, socketPath } = await host();
    const first = await startInstalled();
    expect(first.events()).toBe("");
    const steps = path.join(directory, "steps");
    const { wait, open } = gate(directory);
    const gone = connect(socketPath);
    gone.on("error", () => undefined);
    gone.write(
      `${JSON.stringify({
        method: "exec",
        params: command(`echo begin >>${steps}; ${wait}; echo finished`),
      })}\n`,
    );
    await until(async () => (await lines(steps)).includes("begin"));
    await first.crash();
    gone.destroy();
    const second = await startInstalled();
    await until(async () => second.events().includes("\n"));
    expect(JSON.parse(second.events())).toEqual({
      component: "user-computers",
      event: "computer.commands_adopted",
      commands: 1,
    });
    await settle();
    expect((await container()).State.Running).toBe(true);
    const attached = client.attach(again());
    await open();
    expect(text((await attached).stdout)).toBe("finished\n");
    expect(await lines(steps)).toEqual(["begin"]);
    await until(async () => !(await container()).State.Running);
  }, 30_000);

  it("电脑已经关机时来取做完的结果，先开机再取", async () => {
    const { start, client, container } = await host();
    const { manager } = await start();
    await client.exec(command("echo kept"));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(await manager.stopIdle()).toHaveLength(1);
    expect((await container()).State.Running).toBe(false);
    expect(text((await client.attach(again())).stdout)).toBe("kept\n");
  }, 30_000);
});

describe("换版本时，旧版本留下的命令还在跑", () => {
  it("新版本的调用先用原来的电脑，命令做完以后才换成新版本的程序目录", async () => {
    const { directory, releases, start, client, container } = await host();
    await start();
    const steps = path.join(directory, "steps");
    const label = "io.himawari.computer.runtime";
    const old = path.join(releases, "old");
    const next = path.join(releases, "new");
    const { wait, open } = gate(directory);
    const running = client.exec(
      command(`echo begin >>${steps}; ${wait}; echo finished`, { runtime: old }),
    );
    await until(async () => (await lines(steps)).includes("begin"));
    const kept = await container();
    const beside = await client.exec(command("echo beside", { keep: "call-2", runtime: next }));
    expect(text(beside.stdout)).toBe("beside\n");
    expect((await container()).Id).toBe(kept.Id);
    await open();
    expect(text((await running).stdout)).toBe("finished\n");
    await client.exec(command("true", { keep: "call-3", runtime: next }));
    expect((await container()).Config.Labels[label]).toBe(next);
  }, 30_000);

  it("反向：旧版本的程序目录已经删掉时，新版本的调用报用不了，不去动正在跑的命令", async () => {
    const { directory, releases, start, client } = await host();
    await start();
    const steps = path.join(directory, "steps");
    const old = path.join(releases, "old");
    const { wait, open } = gate(directory);
    const running = client.exec(
      command(`echo begin >>${steps}; ${wait}; echo finished`, { runtime: old }),
    );
    await until(async () => (await lines(steps)).includes("begin"));
    await rm(old, { recursive: true, force: true });
    await expect(
      client.exec(command("true", { keep: "call-2", runtime: path.join(releases, "new") })),
    ).rejects.toMatchObject({ code: "COMPUTER_UNAVAILABLE" });
    await open();
    expect(text((await running).stdout)).toBe("finished\n");
  }, 30_000);
});

describe("明确叫停才停命令", () => {
  it("点停后命令马上停掉，再来接就说不知道有没有做完", async () => {
    const { directory, start, client } = await host();
    await start();
    const steps = path.join(directory, "steps");
    const { wait, open } = gate(directory);
    const controller = new AbortController();
    const running = client.exec(
      command(`echo begin >>${steps}; ${wait}; echo end >>${steps}`, {
        signal: controller.signal,
      }),
    );
    await until(async () => (await lines(steps)).includes("begin"));
    controller.abort();
    await expect(running).rejects.toMatchObject({ code: "COMPUTER_CANCELLED" });
    expect(await client.attach(again()).catch(codeOf)).toMatch(STOPPED);
    await open();
    await settle();
    expect(await lines(steps)).toEqual(["begin"]);
    await expect(client.attach(again())).rejects.toMatchObject({
      code: "COMPUTER_COMMAND_UNKNOWN",
    });
  }, 30_000);

  it("电脑服务重启以后点停，同样停得掉", async () => {
    const { directory, start, client } = await host();
    const first = await start();
    const steps = path.join(directory, "steps");
    const { wait, open } = gate(directory);
    const controller = new AbortController();
    const running = client.exec(
      command(`echo begin >>${steps}; ${wait}; echo end >>${steps}`, {
        signal: controller.signal,
      }),
    );
    await until(async () => (await lines(steps)).includes("begin"));
    await first.crash();
    controller.abort();
    await expect(running).rejects.toMatchObject({ code: "COMPUTER_CANCELLED" });
    await start();
    expect(await client.attach(again()).catch(codeOf)).toMatch(STOPPED);
    await open();
    await settle();
    expect(await lines(steps)).toEqual(["begin"]);
  }, 30_000);

  it("子进程排在父进程前面被停时，命令后面的步骤也不会被放出来跑，更不会报成做完了", async () => {
    const { directory, start, client } = await host();
    const { manager } = await start();
    const steps = path.join(directory, "steps");
    const order = path.join(directory, "children-first");
    const running = client
      .exec(command(`echo begin >>${steps}; sleep 60; echo end >>${steps}`))
      .catch(codeOf);
    await until(async () => (await lines(steps)).includes("begin"));
    await writeFile(order, "");
    await manager.stopCommand({ ownerId: "owner-1", draft: "run-1", keep: "call-1" });
    expect(await running).toBe("COMPUTER_CANCELLED");
    await settle();
    expect(await lines(order)).toContain("listed");
    expect(await lines(steps)).toEqual(["begin"]);
    await expect(client.attach(again())).rejects.toMatchObject({
      code: "COMPUTER_COMMAND_UNKNOWN",
    });
  }, 30_000);
});

describe("没人接手的一轮，它的命令一起停", () => {
  it("不报是哪条命令就停掉那一轮还在跑的全部；做完的不受影响，没有在跑的就什么也不做", async () => {
    const { directory, start, client } = await host();
    const first = await start();
    const steps = path.join(directory, "steps");
    expect(text((await client.exec(command("echo done", { keep: "call-0" }))).stdout)).toBe(
      "done\n",
    );
    const { wait, open } = gate(directory);
    const running = ["call-1", "call-2"].map((keep) =>
      client
        .exec(command(`echo ${keep} >>${steps}; ${wait}; echo end >>${steps}`, { keep }))
        .catch(codeOf),
    );
    await until(async () => (await lines(steps)).length === 2);
    await first.crash();
    await start();
    await client.stopCommand({ ownerId: "owner-1", draft: "run-1" });
    for (const code of await Promise.all(running)) expect(code).toMatch(STOPPED);
    await open();
    await settle();
    expect((await lines(steps)).sort()).toEqual(["call-1", "call-2"]);
    expect(text((await client.attach(again({ keep: "call-0" }))).stdout)).toBe("done\n");
    await expect(
      client.stopCommand({ ownerId: "owner-1", draft: "run-1" }),
    ).resolves.toBeUndefined();
  }, 30_000);
});

describe("接不回来时如实说", () => {
  it("从没跑过的编号、电脑已经没了，都报不知道有没有做完，不重跑", async () => {
    const { directory, start, client } = await host();
    await start();
    await expect(client.attach(again())).rejects.toMatchObject({
      code: "COMPUTER_COMMAND_UNKNOWN",
    });
    await client.exec(command("echo first"));
    await expect(client.attach(again({ keep: "call-9" }))).rejects.toMatchObject({
      code: "COMPUTER_COMMAND_UNKNOWN",
    });
    await rm(path.join(directory, "container.json"));
    await expect(client.attach(again())).rejects.toMatchObject({
      code: "COMPUTER_COMMAND_UNKNOWN",
    });
  }, 30_000);

  it("命令把跑它的程序也一起杀掉时，当场交回“中途被结束”，不说不知道有没有做完", async () => {
    const { directory, start, client } = await host();
    await start();
    const steps = path.join(directory, "steps");
    const result = await client.exec(
      command(
        `echo begin >>${steps}; pkill -KILL -f "^(sh|timeout) .*${steps}"; echo end >>${steps}`,
      ),
    );
    expect(result).toMatchObject({ exitCode: 137, truncated: false });
    expect(text(result.stdout)).toBe("");
    expect(await lines(steps)).toEqual(["begin"]);
  }, 30_000);

  it("电脑服务退回到不会接命令的旧版本时，也报不知道，不把命令再发一遍", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "computer-older-"));
    cleanups.push(() => rm(directory, { recursive: true, force: true }));
    const socketPath = path.join(directory, "computers.sock");
    const methods: string[] = [];
    const server: Server = createServer((socket) => {
      socket.on("error", () => undefined);
      socket.once("data", (chunk) => {
        const { method } = JSON.parse(chunk.toString("utf8")) as { method: string };
        methods.push(method);
        if (method === "exec") socket.destroy();
        else
          socket.end(
            `${JSON.stringify({ ok: false, error: { code: "COMPUTER_REQUEST_INVALID", detail: "method" } })}\n`,
          );
      });
    });
    await new Promise<void>((resolve) => server.listen(socketPath, resolve));
    cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
    await expect(
      new UserComputerClient(socketPath).exec(command("echo once")),
    ).rejects.toMatchObject({ code: "COMPUTER_COMMAND_UNKNOWN" });
    expect(methods).toEqual(["exec", "attach"]);
  }, 30_000);

  it("输出超过上限时照实标出截断，和不保留的命令一样", async () => {
    const { start, client } = await host();
    await start();
    const result = await client.exec(
      command("head -c 5000 /dev/zero | tr '\\0' x", { maxOutputBytes: 100 }),
    );
    expect(result.truncated).toBe(true);
    expect(text(result.stdout)).toBe("x".repeat(100));
  }, 30_000);

  it("反向：不在草稿里的命令不能要求保留", async () => {
    const { start, client } = await host();
    await start();
    const { draft: _draft, ...outside } = command("true");
    await expect(client.exec(outside)).rejects.toMatchObject({ code: "COMPUTER_REQUEST_INVALID" });
  }, 30_000);
});
