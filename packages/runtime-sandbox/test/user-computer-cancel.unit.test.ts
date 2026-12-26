import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import type { Server } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { Duplex } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import { UserComputerClient } from "../src/user-computer/client.ts";
import { parseUserComputerConfig } from "../src/user-computer/config.ts";
import { UserComputerManager } from "../src/user-computer/manager.ts";
import { serveUserComputers } from "../src/user-computer/protocol.ts";
import {
  UserComputerError,
  type UserComputerExecInput,
  type UserComputers,
  type UserComputerWorkspaces,
} from "../src/user-computer/types.ts";

const MIB = 1024 * 1024;

function fakeDocker(directory: string): string {
  return `#!/usr/bin/env node
const fs = require("node:fs");
const { spawn } = require("node:child_process");
const directory = ${JSON.stringify(directory)};
const args = process.argv.slice(2);
const log = (entry) => fs.appendFileSync(directory + "/log.jsonl", JSON.stringify(entry) + "\\n");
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
  args.forEach((value, index) => {
    if (value === "--label") {
      const [name, ...rest] = args[index + 1].split("=");
      labels[name] = rest.join("=");
    }
  });
  fs.writeFileSync(file, JSON.stringify({ Id: "computer-1", State: { Running: false }, Config: { Labels: labels } }));
  process.exit(0);
}
if (group === "container" && verb === "ls") {
  const current = read();
  if (current) process.stdout.write(current.Id + "\\n");
  process.exit(0);
}
if (group === "container" && verb === "start") {
  const current = read();
  current.State.Running = true;
  fs.writeFileSync(file, JSON.stringify(current));
  process.exit(0);
}
if (group === "exec" && args[args.length - 1] === "live") {
  let head = "";
  process.stdin.on("data", (chunk) => {
    if (head.includes("\\n")) return;
    head += chunk;
    if (!head.includes("\\n")) return;
    log({ kind: "live", execId: process.env.HIMAWARI_EXEC_ID, request: JSON.parse(head.split("\\n")[0]) });
    process.stdout.write(JSON.stringify({ type: "ready" }) + "\\n");
  });
  process.stdin.on("end", () => process.exit(0));
} else if (group === "exec" && verb === "--interactive") {
  const inner = spawn("sleep", ["30"], { stdio: "ignore" });
  log({ kind: "run", execId: process.env.HIMAWARI_EXEC_ID, pid: inner.pid });
  inner.on("exit", (code) => process.exit(code ?? 137));
} else if (group === "exec") {
  const execId = args[args.length - 1];
  log({ kind: "stop", execId, script: args[args.length - 2] });
  for (const line of fs.readFileSync(directory + "/log.jsonl", "utf8").split("\\n").filter(Boolean)) {
    const entry = JSON.parse(line);
    if (entry.kind === "run" && entry.execId === execId) {
      try { process.kill(entry.pid, "SIGKILL"); } catch {}
    }
  }
  process.exit(0);
}
`;
}

interface LogEntry {
  readonly kind: "run" | "stop" | "live";
  readonly execId: string;
  readonly pid?: number;
  readonly script?: string;
  readonly request?: unknown;
}

async function readLog(directory: string): Promise<LogEntry[]> {
  const text = await readFile(path.join(directory, "log.jsonl"), "utf8").catch(() => "");
  return text
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as LogEntry);
}

async function waitFor<T>(probe: () => Promise<T | undefined>, ms = 10_000): Promise<T> {
  const until = Date.now() + ms;
  for (;;) {
    const found = await probe();
    if (found !== undefined) return found;
    if (Date.now() > until) throw new Error("WAIT_TIMED_OUT");
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function execInput(signal: AbortSignal): UserComputerExecInput {
  return {
    ownerId: "owner-1",
    argv: ["sleep", "30"],
    allowedDomains: [],
    deadlineAt: new Date(Date.now() + 60_000).toISOString(),
    maxOutputBytes: 4096,
    signal,
  };
}

const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function managerWithFakeDocker() {
  const directory = await mkdtemp(path.join(tmpdir(), "computer-cancel-"));
  cleanups.push(() => rm(directory, { recursive: true, force: true }));
  const executable = path.join(directory, "docker");
  await writeFile(executable, fakeDocker(directory));
  await chmod(executable, 0o755);
  const config = parseUserComputerConfig({
    schemaVersion: "user-computers.v1",
    docker: { executable, host: null },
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
    hostPaths: { runtimeRoots: [], seedRoots: [] },
  });
  const manager = new UserComputerManager(config, {
    availableMemoryBytes: async () => 64 * 1024 * MIB,
  });
  cleanups.push(() => manager.close());
  return { manager, directory };
}

describe("点停时停掉电脑里正在跑的命令", () => {
  it("管理器按这次执行的标记停掉电脑里的进程，并报取消", async () => {
    const { manager, directory } = await managerWithFakeDocker();
    const controller = new AbortController();
    const started = Date.now();
    const running = manager.exec(execInput(controller.signal));
    const run = await waitFor(async () =>
      (await readLog(directory)).find((entry) => entry.kind === "run"),
    );
    controller.abort();
    await expect(running).rejects.toMatchObject({ code: "COMPUTER_CANCELLED" });
    expect(Date.now() - started).toBeLessThan(10_000);
    const stops = (await readLog(directory)).filter((entry) => entry.kind === "stop");
    expect(stops.map((entry) => entry.execId)).toEqual([run.execId]);
    expect(run.execId).toMatch(/^[0-9a-f-]{36}$/);
    expect(stops[0]?.script).toContain("HIMAWARI_EXEC_ID=");
    await waitFor(async () => (alive(run.pid ?? 0) ? undefined : true));
  }, 20_000);

  it("已经点停就不再开始执行", async () => {
    const { manager, directory } = await managerWithFakeDocker();
    const controller = new AbortController();
    controller.abort();
    await expect(manager.exec(execInput(controller.signal))).rejects.toMatchObject({
      code: "COMPUTER_CANCELLED",
    });
    expect((await readLog(directory)).filter((entry) => entry.kind === "run")).toEqual([]);
  }, 20_000);
});

describe("[ADR-0381] 手机来看浏览器画面时，浏览器电脑已经关机", () => {
  const PICTURE = { ownerId: "owner-1", profile: "public", session: "thread-1" } as const;
  const SIZE = {
    maxWidth: 640,
    maxHeight: 480,
    quality: 50,
    controlLimitMs: 600_000,
    controlWarnMs: 60_000,
    maxFileBytes: MIB,
  } as const;
  const OPENING = {
    url: "https://shop.example.com/cart",
    run: "run-1",
    task: "0123456789abcdef",
    place: { locale: "ja-JP", timeZone: "Asia/Tokyo" },
    timeoutMs: 30_000,
    navigationTimeoutMs: 20_000,
    actionTimeoutMs: 5_000,
    settleMs: 500,
    slowAfterMs: 5_000,
    reopenAfterMs: 10_000,
    giveUpAfterMs: 20_000,
    maxTextChars: 20_000,
  } as const;

  function phone() {
    const seen: string[] = [];
    const connection = new Duplex({
      read: () => undefined,
      write(chunk: Buffer, _encoding, done) {
        seen.push(chunk.toString("utf8"));
        done();
      },
    });
    return { connection, hangUp: () => connection.destroy(), seen: () => seen.join("") };
  }

  it("从卡片点开的网页会先开机，再把网址交给浏览器程序", async () => {
    const { manager, directory } = await managerWithFakeDocker();
    const { connection, hangUp, seen } = phone();
    const watching = manager.live({ ...PICTURE, ...SIZE, open: OPENING }, connection);
    const live = await waitFor(async () =>
      (await readLog(directory)).find((entry) => entry.kind === "live"),
    );
    expect(live.request).toMatchObject({ session: "thread-1", open: OPENING });
    await waitFor(async () => (seen().includes('"ready"') ? true : undefined));
    hangUp();
    await watching;
  }, 20_000);

  it("只是来看画面、没有要打开的网页，就不开机，说现在没有网页", async () => {
    const { manager, directory } = await managerWithFakeDocker();
    const { connection, seen } = phone();
    await manager.live({ ...PICTURE, ...SIZE }, connection);
    await waitFor(async () => (seen().includes("BROWSER_NO_PAGE") ? true : undefined));
    expect(await readLog(directory)).toEqual([]);
    expect(await readFile(path.join(directory, "container.json"), "utf8").catch(() => null)).toBe(
      null,
    );
  }, 20_000);
});

describe("点停经过客户端和服务端传到电脑", () => {
  async function serve(computers: UserComputers & UserComputerWorkspaces) {
    const directory = await mkdtemp(path.join(tmpdir(), "computer-socket-"));
    const socketPath = path.join(directory, "computers.sock");
    const unused = async (): Promise<never> => {
      throw new UserComputerError("COMPUTER_REQUEST_INVALID", "method");
    };
    const server: Server = await serveUserComputers(
      {
        ...computers,
        settleDraft: unused,
        closeDraft: unused,
        readDraftNews: unused,
        applyDraftChange: unused,
        dropDraftChange: unused,
        readDraftChange: unused,
        inspectTrialDraft: unused,
        readTrialDraftFile: unused,
        dropTrialDraft: unused,
      },
      socketPath,
    );
    cleanups.push(async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await rm(directory, { recursive: true, force: true });
    });
    return new UserComputerClient(socketPath);
  }

  it("客户端点停后马上报取消，服务端那边的执行也收到取消", async () => {
    let serverSignal: AbortSignal | undefined;
    let reached = () => {};
    const arrived = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const client = await serve({
      exec: (input) => {
        serverSignal = input.signal;
        reached();
        return new Promise((_resolve, reject) => {
          input.signal?.addEventListener("abort", () =>
            reject(new UserComputerError("COMPUTER_CANCELLED")),
          );
        });
      },
      seedWorkspace: async () => ({ copied: false, seededFrom: null, seededAt: null }),
    });
    const controller = new AbortController();
    const running = client.exec(execInput(controller.signal));
    await arrived;
    expect(serverSignal?.aborted).toBe(false);
    controller.abort();
    await expect(running).rejects.toMatchObject({ code: "COMPUTER_CANCELLED" });
    await waitFor(async () => (serverSignal?.aborted ? true : undefined), 5000);
  }, 20_000);

  it("已经点停的调用不发出去", async () => {
    let calls = 0;
    const client = await serve({
      exec: async () => {
        calls++;
        return {
          exitCode: 0,
          stdout: new Uint8Array(),
          stderr: new Uint8Array(),
          truncated: false,
        };
      },
      seedWorkspace: async () => ({ copied: false, seededFrom: null, seededAt: null }),
    });
    const controller = new AbortController();
    controller.abort();
    await expect(client.exec(execInput(controller.signal))).rejects.toMatchObject({
      code: "COMPUTER_CANCELLED",
    });
    expect(calls).toBe(0);
  });
});
