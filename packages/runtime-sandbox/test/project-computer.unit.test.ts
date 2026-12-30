import { chmod, mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingHttpHeaders, request, type Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { Worker } from "node:worker_threads";
import { afterEach, describe, expect, it } from "vitest";
import { parseUserComputerConfig } from "../src/user-computer/config.ts";
import { computerDiskPaths } from "../src/user-computer/disk.ts";
import { openEgressAuthority } from "../src/user-computer/egress-authority.ts";
import {
  computerKey,
  computerNames,
  computerOwnerKey,
  UserComputerManager,
} from "../src/user-computer/manager.ts";
import { decideAdmission } from "../src/user-computer/memory.ts";
import {
  decodeProjectLine,
  encodeProjectLine,
  PROJECT_LINE_HEADER,
  PROJECT_RELAY_HOST,
  projectKey,
  projectLineKey,
} from "../src/user-computer/project-line.ts";
import { projectSubnets } from "../src/user-computer/project-network.ts";
import { projectRelay } from "../src/user-computer/project-relay.ts";
import { openReviewedEgress } from "../src/user-computer/reviewed-egress.ts";
import { trafficLogClosedAfterTest } from "./traffic-log.ts";

const MIB = 1024 * 1024;
const LINE = { ownerId: "owner-1", project: "shop", line: "one" };
const cleanups: (() => Promise<unknown>)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function directory() {
  const made = await mkdtemp(path.join(tmpdir(), "project-computer-"));
  cleanups.push(() => rm(made, { recursive: true, force: true }));
  return made;
}

function computerConfig(stateDirectory: string, projects: unknown) {
  return {
    schemaVersion: "user-computers.v1",
    docker: { executable: "/nonexistent/docker", host: null },
    runtime: "runsc",
    image: { reference: null, digest: `sha256:${"a".repeat(64)}` },
    stateDirectory,
    socket: { path: "/run/himawari-computers/computers.sock", groupId: 998 },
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
    commandTimeoutMs: 1000,
    stopGraceSeconds: 1,
    beforeStop: null,
    hostPaths: { runtimeRoots: [], seedRoots: [] },
    ...(projects === undefined ? {} : { projects }),
  };
}

const projectSettings = {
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
};

const call = (change: object) => ({
  ownerId: "owner-1",
  argv: ["true"],
  allowedDomains: ["*"],
  deadlineAt: new Date(Date.now() + 60_000).toISOString(),
  maxOutputBytes: 1024,
  project: { project: "shop", line: "one" },
  ...change,
});

describe("项目电脑的配置和请求", () => {
  it("没写 projects 的旧配置照样能读，读出来是没有项目电脑", () => {
    expect(parseUserComputerConfig(computerConfig("/var/lib/x", undefined)).projects).toBeNull();
    expect(parseUserComputerConfig(computerConfig("/var/lib/x", projectSettings)).projects).toEqual(
      projectSettings,
    );
  });

  it.each([
    [
      "网段不是内网",
      { ...projectSettings, network: { pool: "8.8.0.0/16", proxyPort: 3128, reviewWaitMs: 1000 } },
    ],
    ["镜像没锁摘要", { ...projectSettings, image: { reference: null, digest: "latest" } }],
    ["多出字段", { ...projectSettings, privileged: true }],
    ["套接字是相对路径", { ...projectSettings, relaySocket: "models.sock" }],
  ])("拒绝：%s", (_name, projects) => {
    expect(() => parseUserComputerConfig(computerConfig("/var/lib/x", projects))).toThrow(
      /USER_COMPUTER_CONFIG_INVALID/,
    );
  });

  it("项目电脑不能和浏览器、草稿、程序目录混用，也不能只放行几个网站、换掉出口的证书；没配置就直接拒绝", async () => {
    const state = await directory();
    const manager = new UserComputerManager(
      parseUserComputerConfig(computerConfig(state, projectSettings)),
    );
    cleanups.push(() => manager.close());
    for (const change of [
      { allowedDomains: [] },
      { allowedDomains: ["example.com"] },
      { computer: "browser" as const },
      { draft: "run-1" },
      { runtime: "/opt/himawari/releases/x" },
      { project: { project: " ", line: "one" } },
      { env: { SSL_CERT_FILE: "/srv/work/mine.pem" } },
      { env: { NODE_EXTRA_CA_CERTS: "/srv/work/mine.pem" } },
    ])
      await expect(manager.exec(call(change))).rejects.toMatchObject({
        code: "COMPUTER_REQUEST_INVALID",
      });
    const without = new UserComputerManager(
      parseUserComputerConfig(computerConfig(state, undefined)),
    );
    cleanups.push(() => without.close());
    await expect(without.exec(call({}))).rejects.toMatchObject({
      code: "COMPUTER_REQUEST_INVALID",
    });
    await expect(without.closeProjectLine(LINE)).rejects.toMatchObject({
      code: "COMPUTER_REQUEST_INVALID",
    });
  });
});

describe("[ADR-0376] 放了文件的线只能连同意过的网站", () => {
  it("限定以后记在这台电脑上，管理程序重开也还在；只能减少，不能加，也不能放开成全部", async () => {
    const config = parseUserComputerConfig({
      ...computerConfig(await directory(), projectSettings),
      disk: { mode: "directory", sizeBytes: 64 * MIB, draftSizeBytes: 64 * MIB },
    });
    const opened = () => {
      const manager = new UserComputerManager(config);
      cleanups.push(() => manager.close());
      return manager;
    };
    const both = ["data.example.com:443", "data.example.com:80", "www.example.org:443"];
    expect(
      await opened().limitProjectLine({
        ...LINE,
        sites: ["Data.Example.com", "www.example.org:443"],
      }),
    ).toEqual({ sites: both });
    const reopened = opened();
    for (const sites of [
      ["*"],
      ["data.example.com", "evil.example"],
      ["https://data.example.com/x"],
      "data.example.com" as never,
    ])
      await expect(reopened.limitProjectLine({ ...LINE, sites })).rejects.toMatchObject({
        code: "COMPUTER_REQUEST_INVALID",
      });
    expect(await reopened.limitProjectLine({ ...LINE, sites: ["www.example.org:443"] })).toEqual({
      sites: ["www.example.org:443"],
    });
    expect(await reopened.limitProjectLine({ ...LINE, sites: [] })).toEqual({ sites: [] });
  });
});

describe("[ADR-0414-D11] 量到的内存用在后面开的电脑上", () => {
  const roomAfterOpening = async (learned: Record<string, number>) => {
    const root = await directory();
    const executable = path.join(root, "docker");
    const containers = path.join(root, "containers.json");
    const key = projectLineKey(computerOwnerKey(LINE.ownerId), LINE.project, LINE.line);
    await writeFile(
      executable,
      `#!/bin/sh\ncase "$2" in ls) echo line ;; inspect) cat '${containers}' ;; *) exit 1 ;; esac\n`,
    );
    await chmod(executable, 0o755);
    await writeFile(
      containers,
      JSON.stringify({
        Id: "line",
        State: { Running: true },
        Config: { Labels: { "io.himawari.computer": key } },
      }),
    );
    const config = computerConfig(root, projectSettings);
    const manager = new UserComputerManager(
      parseUserComputerConfig({
        ...config,
        docker: { executable, host: null },
        disk: { ...config.disk, mode: "directory" },
      }),
      { availableMemoryBytes: async () => 8193 * MIB },
    );
    cleanups.push(() => manager.close());
    for (const [project, lineBytes] of Object.entries(learned)) {
      const kept = path.join(root, "projects", projectKey(computerOwnerKey(LINE.ownerId), project));
      await mkdir(kept, { recursive: true });
      await writeFile(path.join(kept, "memory.json"), JSON.stringify({ lineBytes }));
    }
    await manager.limitProjectLine({ ...LINE, sites: [] });
    return (await manager.roomForMore({ drafts: [] })).more;
  };

  it("同一个项目后面开的线按量到的给，也按这么多替它留着；反向：没量过的、别的项目量到的，还是平常那么大", async () => {
    expect(await roomAfterOpening({})).toBe(28);
    expect(await roomAfterOpening({ other: 2048 * MIB })).toBe(28);
    expect(await roomAfterOpening({ [LINE.project]: 2048 * MIB })).toBe(24);
  });
});

describe("每条线自己的名字和网段", () => {
  it("不同的人、项目、线各不相同，也不和平时的电脑重名", () => {
    const owner = computerOwnerKey("owner-1");
    const keys = [
      computerKey("owner-1"),
      computerKey("owner-1", "browser"),
      projectLineKey(owner, "shop", "one"),
      projectLineKey(owner, "shop", "two"),
      projectLineKey(owner, "blog", "one"),
      projectLineKey(computerOwnerKey("owner-2"), "shop", "one"),
    ];
    expect(new Set(keys).size).toBe(keys.length);
    expect(projectLineKey(owner, "shop", "one").startsWith(`${projectKey(owner, "shop")}-`)).toBe(
      true,
    );
  });

  it("网段都落在给定的内网里、互不重叠，被占了就给下一个", () => {
    const subnets = [...projectSubnets("10.231.0.0/16", "line")];
    expect(subnets).toHaveLength(4096);
    expect(new Set(subnets.map(({ subnet }) => subnet)).size).toBe(4096);
    for (const { subnet, gateway } of subnets) {
      const last = Number(/^10\.231\.\d{1,3}\.(\d{1,3})\/28$/.exec(subnet)?.[1]);
      expect(last % 16).toBe(0);
      expect(gateway).toBe(subnet.replace(/\d+\/28$/, String(last + 1)));
    }
    expect([...projectSubnets("10.231.0.0/16", "other")][0]).not.toEqual(subnets[0]);
  });

  it("写进请求头的线读回来一样；坏的、缺字段的都不认", () => {
    expect(decodeProjectLine(encodeProjectLine(LINE))).toEqual(LINE);
    for (const wrong of [
      undefined,
      "",
      "not json",
      Buffer.from("{}").toString("base64url"),
      Buffer.from('{"ownerId":"a","project":"","line":"b"}').toString("base64url"),
    ])
      expect(decodeProjectLine(wrong)).toBeNull();
  });
});

describe("开项目电脑要不要等内存", () => {
  const input = { availableBytes: 10_000 * MIB, startBytes: 4096 * MIB, reserveBytes: 4096 * MIB };

  it("算上已经开着的线以后还会用到的内存；反向：没有别的线就直接开", () => {
    expect(decideAdmission({ ...input, running: [] })).toEqual({ kind: "start" });
    expect(decideAdmission({ ...input, promisedBytes: 3000 * MIB, running: [] })).toMatchObject({
      kind: "wait",
    });
  });
});

describe("模型请求从出口转给 Himawari", () => {
  async function egress(socketPath: string) {
    let active = 0;
    const { authority } = await openEgressAuthority(await directory(), Date.now());
    const proxy = await openReviewedEgress({
      host: "127.0.0.1",
      port: 0,
      token: "a".repeat(64),
      line: LINE,
      authority,
      allows: () => false,
      review: async () => ({ action: "deny", reason: "NOT_JUDGED" }),
      traffic: await trafficLogClosedAfterTest(
        path.join(await directory(), "traffic.jsonl"),
        cleanups,
      ),
      relay: projectRelay({
        line: LINE,
        socketPath,
        onRequest: () => {
          active++;
          return () => {
            active--;
          };
        },
      }),
    });
    cleanups.push(() => proxy.close());
    const endpoint = new URL(proxy.proxyUrl);
    const send = (headers: Record<string, string>, authorized = true) =>
      new Promise<{ status: number; body: string; headers: IncomingHttpHeaders }>(
        (resolve, reject) => {
          const sent = request(
            {
              host: endpoint.hostname,
              port: endpoint.port,
              method: "POST",
              path: `http://${PROJECT_RELAY_HOST}/v1/messages`,
              headers: {
                ...headers,
                ...(authorized
                  ? {
                      "Proxy-Authorization": `Basic ${Buffer.from(`${endpoint.username}:${endpoint.password}`).toString("base64")}`,
                    }
                  : {}),
              },
            },
            (response) => {
              let body = "";
              response.on("data", (data) => {
                body += data;
              });
              response.on("end", () =>
                resolve({
                  status: response.statusCode ?? 0,
                  body,
                  headers: response.headers,
                }),
              );
            },
          );
          sent.on("error", reject);
          sent.end("{}");
        },
      );
    return { send, active: () => active };
  }

  it("带上真正的那条线，请求里自己写的线名和出口口令都不往后传；没有出口口令的进不来", async () => {
    const socketPath = path.join(await directory(), "models.sock");
    const seen: IncomingHttpHeaders[] = [];
    const service: Server = createServer((incoming, response) => {
      seen.push(incoming.headers);
      incoming.resume();
      response.end("answered");
    });
    await new Promise<void>((resolve) => service.listen(socketPath, resolve));
    cleanups.push(() => new Promise((resolve) => service.close(resolve)));
    const { send, active } = await egress(socketPath);
    const forged = encodeProjectLine({ ...LINE, line: "someone-else" });
    expect(await send({ [PROJECT_LINE_HEADER]: forged })).toMatchObject({
      status: 200,
      body: "answered",
    });
    expect(decodeProjectLine(seen[0]?.[PROJECT_LINE_HEADER])).toEqual(LINE);
    expect(seen[0]).not.toHaveProperty("proxy-authorization");
    expect((await send({}, false)).status).toBe(407);
    expect(seen).toHaveLength(1);
    expect(active()).toBe(0);
  });

  it("Himawari 回得再快也原样带回，不会变成“稍后重试”", async () => {
    const socketPath = path.join(await directory(), "models.sock");
    const service = new Worker(
      `const { createServer } = require("node:http");
       const { parentPort, workerData } = require("node:worker_threads");
       createServer((incoming, response) => {
         incoming.resume().once("end", () => response.end("answered"));
       }).listen(workerData, () => parentPort.postMessage("listening"));`,
      { eval: true, workerData: socketPath },
    );
    cleanups.push(() => service.terminate());
    await new Promise((resolve) => service.once("message", resolve));
    const { send } = await egress(socketPath);
    const statuses: number[] = [];
    for (let asked = 0; asked < 300; asked++) statuses.push((await send({})).status);
    expect(statuses.filter((status) => status !== 200)).toEqual([]);
  });

  it("Himawari 正在换版本时回“稍后重试”，不是断开", async () => {
    const { send } = await egress(path.join(await directory(), "gone.sock"));
    const answer = await send({});
    expect(answer.status).toBe(503);
    expect(answer.headers["retry-after"]).toBe("2");
  });
});

describe("[I-261223-ff65] 磁盘快满时看守停哪一台", () => {
  const keyOf = (line: string) => projectLineKey(computerOwnerKey("owner-1"), "disk", line);

  async function watched() {
    const state = await directory();
    const running = path.join(state, "running");
    await mkdir(running);
    const docker = path.join(state, "docker");
    await writeFile(
      docker,
      `#!/bin/sh
for last; do :; done
case "$2" in
  ls) ls ${running} ;;
  inspect) cat ${running}/$last ;;
  stop) rm ${running}/$last ;;
esac
`,
    );
    await chmod(docker, 0o755);
    const settings = computerConfig(state, {
      ...projectSettings,
      disk: { ...projectSettings.disk, reserveBytes: 1024 * MIB },
    });
    const room = { bytes: 1023 * MIB };
    const manager = new UserComputerManager(
      parseUserComputerConfig({ ...settings, docker: { executable: docker, host: null } }),
      { now: () => 0, freeDiskBytes: async () => room.bytes },
    );
    cleanups.push(() => manager.close());
    const holds = async (line: string, bytes: number) => {
      const { image } = computerDiskPaths(state, keyOf(line));
      await mkdir(path.dirname(image), { recursive: true });
      await writeFile(image, Buffer.alloc(bytes, 1), { flush: true });
      const { container } = computerNames(keyOf(line));
      const labels = { "io.himawari.computer": keyOf(line) };
      await writeFile(
        path.join(running, container),
        JSON.stringify({ Id: container, State: { Running: true }, Config: { Labels: labels } }),
      );
    };
    return { manager, room, holds, left: () => readdir(running) };
  }

  it("停真的在写的那台，腾出地方就不停；反向：安静的那台晚落盘多占一个块，不跟着停", async () => {
    const { manager, room, holds, left } = await watched();
    await holds("quiet", MIB);
    await holds("growing", MIB);
    expect(await manager.relieveDisk()).toBeNull();
    await holds("growing", 9 * MIB);
    room.bytes = 1025 * MIB;
    expect(await manager.relieveDisk()).toBeNull();
    room.bytes = 1023 * MIB;
    await holds("growing", 17 * MIB);
    expect(await manager.relieveDisk()).toBe(keyOf("growing"));
    await holds("quiet", MIB + 4096);
    expect(await manager.relieveDisk()).toBeNull();
    expect(await left()).toEqual([computerNames(keyOf("quiet")).container]);
  });

  it("反向：刚开起来的那台，磁盘里原来就有的不算新涨的", async () => {
    const { manager, holds, left } = await watched();
    expect(await manager.relieveDisk()).toBeNull();
    await holds("reopened", 32 * MIB);
    expect(await manager.relieveDisk()).toBeNull();
    expect(await left()).toHaveLength(1);
  });
});
