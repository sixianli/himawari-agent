import { mkdtemp, writeFile } from "node:fs/promises";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import * as runtimeSandbox from "../src/index.ts";
import { BROWSER_PROGRAM, readLine } from "../src/user-computer/client.ts";
import { parseUserComputerConfig } from "../src/user-computer/config.ts";
import {
  ANY_PUBLIC_SITE,
  CallAllowlist,
  normalizeAllowedDomains,
} from "../src/user-computer/egress.ts";
import {
  computerKey,
  computerOwnerKey,
  UserComputerManager,
} from "../src/user-computer/manager.ts";
import { decideAdmission, hostAvailableMemoryBytes } from "../src/user-computer/memory.ts";
import { UserComputerError } from "../src/user-computer/types.ts";

const MIB = 1024 * 1024;

function validConfig(): Record<string, unknown> {
  return {
    schemaVersion: "user-computers.v1",
    docker: { executable: "/usr/bin/docker", host: null },
    runtime: "runsc",
    image: { reference: "ghcr.io/example/computer", digest: `sha256:${"a".repeat(64)}` },
    stateDirectory: "/var/lib/himawari-computers",
    socket: { path: "/run/himawari-computers/computers.sock", groupId: 998 },
    disk: { mode: "loop", sizeBytes: 10 * 1024 * MIB, draftSizeBytes: 4 * 1024 * MIB },
    resources: { memoryBytes: 2048 * MIB, cpus: 1, maxProcesses: 512 },
    admission: { startBytes: 512 * MIB, reserveBytes: 4096 * MIB, waitMs: 120_000, pollMs: 2000 },
    idle: {
      stopAfterMs: 900_000,
      checkIntervalMs: 60_000,
      staleAfterMs: 2_592_000_000,
      draftAbandonAfterMs: 86_400_000,
    },
    commandTimeoutMs: 60_000,
    stopGraceSeconds: 5,
    beforeStop: { argv: ["himawari-browser", "stop"], timeoutSeconds: 10 },
    hostPaths: { runtimeRoots: ["/opt/himawari-agent"], seedRoots: ["/srv/himawari"] },
  };
}

describe("电脑配置", () => {
  it("完整配置原样读出", () => {
    expect(parseUserComputerConfig(validConfig()).disk).toEqual({
      mode: "loop",
      sizeBytes: 10 * 1024 * MIB,
      draftSizeBytes: 4 * 1024 * MIB,
    });
  });

  it.each([
    ["多出字段", { ...validConfig(), extra: true }],
    ["缺字段", { ...validConfig(), idle: { stopAfterMs: 1, checkIntervalMs: 1 } }],
    ["镜像没锁摘要", { ...validConfig(), image: { reference: "x", digest: "latest" } }],
    ["相对路径", { ...validConfig(), stateDirectory: "state" }],
    [
      "程序目录不是绝对路径",
      { ...validConfig(), hostPaths: { runtimeRoots: ["releases"], seedRoots: [] } },
    ],
    ["未知磁盘方式", { ...validConfig(), disk: { mode: "tmpfs", sizeBytes: 1 } }],
    [
      "空闲时长为 0",
      { ...validConfig(), idle: { ...(validConfig()["idle"] as object), stopAfterMs: 0 } },
    ],
  ])("拒绝：%s", (_name, input) => {
    expect(() => parseUserComputerConfig(input)).toThrow(/USER_COMPUTER_CONFIG_INVALID/);
  });
});

describe("开机名额", () => {
  it("剩余内存够就直接开", () => {
    expect(
      decideAdmission({
        availableBytes: 6000 * MIB,
        startBytes: 512 * MIB,
        reserveBytes: 4096 * MIB,
        running: [],
      }),
    ).toEqual({ kind: "start" });
  });

  it("不够时关最久没用的空闲电脑，正在用的不关", () => {
    expect(
      decideAdmission({
        availableBytes: 4200 * MIB,
        startBytes: 512 * MIB,
        reserveBytes: 4096 * MIB,
        running: [
          { ownerKey: "busy", activeCalls: 1, lastActivityMs: 1 },
          { ownerKey: "newer", activeCalls: 0, lastActivityMs: 30 },
          { ownerKey: "older", activeCalls: 0, lastActivityMs: 20 },
        ],
      }),
    ).toEqual({ kind: "evict", ownerKey: "older" });
  });

  it("都在用就排队，并写明在等什么", () => {
    const decision = decideAdmission({
      availableBytes: 4200 * MIB,
      startBytes: 512 * MIB,
      reserveBytes: 4096 * MIB,
      running: [{ ownerKey: "busy", activeCalls: 2, lastActivityMs: 1 }],
    });
    expect(decision).toEqual({
      kind: "wait",
      detail: "等内存：开一台电脑要 512 MiB，东京机现在可用 104 MiB，开着的 1 台电脑都正在用",
    });
  });

  it("从 /proc/meminfo 读当前可用内存", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "meminfo-"));
    const file = path.join(directory, "meminfo");
    await writeFile(file, "MemTotal:       24000000 kB\nMemAvailable:    1024 kB\n");
    expect(await hostAvailableMemoryBytes(file)).toBe(1024 * 1024);
  });
});

describe("出口放行清单", () => {
  it("只写主机名时放行 443 和 80，写端口时只放行那个端口", () => {
    expect(normalizeAllowedDomains(["Example.com", "api.example.com:8443"])).toEqual([
      "api.example.com:8443",
      "example.com:443",
      "example.com:80",
    ]);
  });

  it.each(["", "http://example.com", "exa mple.com", "example.com:0", "example.com:70000"])(
    "拒绝不合格的网址 %s",
    (entry) => {
      expect(() => normalizeAllowedDomains([entry])).toThrow(/COMPUTER_DOMAIN_INVALID/);
    },
  );

  it("放行的是正在跑的调用的并集，调用结束就收回", () => {
    const allowlist = new CallAllowlist();
    expect(allowlist.allows("example.com:443")).toBe(false);
    const first = allowlist.open(["example.com:443"]);
    const second = allowlist.open(["other.com:443"]);
    expect(allowlist.allows("example.com:443")).toBe(true);
    expect(allowlist.allows("other.com:443")).toBe(true);
    first();
    expect(allowlist.allows("example.com:443")).toBe(false);
    second();
    expect(allowlist.allows("other.com:443")).toBe(false);
  });
});

describe("主人接手浏览器时的出网", () => {
  it("接手期间放行任意网站的网页端口，交还后收回；反向：别的端口照样拒绝", () => {
    const allowlist = new CallAllowlist();
    expect(allowlist.allows("passport.bilibili.com:443")).toBe(false);
    const release = allowlist.open([ANY_PUBLIC_SITE]);
    expect(allowlist.allows("passport.bilibili.com:443")).toBe(true);
    expect(allowlist.allows("static.geetest.com:80")).toBe(true);
    expect(allowlist.allows("db.example.com:5432")).toBe(false);
    expect(allowlist.allows("example.com:22")).toBe(false);
    release();
    expect(allowlist.allows("passport.bilibili.com:443")).toBe(false);
  });

  it("[ADR-0350] 任意公网网站只能整项写成 *，混进网址里照样拒绝", () => {
    expect(normalizeAllowedDomains([ANY_PUBLIC_SITE])).toEqual([ANY_PUBLIC_SITE]);
    for (const entry of ["*.example.com", "*:443", "example.*"])
      expect(() => normalizeAllowedDomains([entry])).toThrow(/COMPUTER_DOMAIN_INVALID/);
  });
});

describe("用户键", () => {
  it("同一个人永远同一台，不同的人不同", () => {
    expect(computerOwnerKey("owner-a")).toBe(computerOwnerKey("owner-a"));
    expect(computerOwnerKey("owner-a")).not.toBe(computerOwnerKey("owner-b"));
    expect(computerOwnerKey("owner-a")).toMatch(/^[a-f0-9]{24}$/);
  });
});

describe("浏览器电脑", () => {
  it("同一个人的浏览器电脑和跑命令的电脑不是同一台", () => {
    expect(computerKey("owner-a")).toBe(computerOwnerKey("owner-a"));
    expect(computerKey("owner-a", "browser")).not.toBe(computerKey("owner-a"));
    expect(computerKey("owner-a", "browser")).not.toBe(computerKey("owner-b", "browser"));
  });

  it("浏览器电脑有自己的磁盘，浏览器路由只调浏览器程序", () => {
    const state = path.join(tmpdir(), "computers-state");
    const browserDisk = runtimeSandbox.computerDiskPaths(
      state,
      runtimeSandbox.computerKey("owner-a", "browser"),
    );
    const mainDisk = runtimeSandbox.computerDiskPaths(state, runtimeSandbox.computerKey("owner-a"));
    expect(browserDisk.home).not.toBe(mainDisk.home);
    expect(browserDisk.image).not.toBe(mainDisk.image);
    expect(BROWSER_PROGRAM).toBe("himawari-browser");
  });

  async function watchLive(input: Record<string, unknown>) {
    const root = await mkdtemp(path.join(tmpdir(), "himawari-live-"));
    const socketPath = path.join(root, "computers.sock");
    const manager = new UserComputerManager(
      parseUserComputerConfig({
        ...validConfig(),
        docker: { executable: "/nonexistent/docker", host: null },
      }),
    );
    const server = await runtimeSandbox.serveUserComputers(manager, socketPath);
    try {
      const channel = new runtimeSandbox.UserComputerClient(socketPath).live(input as never);
      const messages: unknown[] = [];
      channel.onMessage((message) => messages.push(message));
      await new Promise<void>((resolve) => channel.onClose(resolve));
      return messages;
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await manager.close();
    }
  }

  it.each(["owner", "public", "himawari"])(
    "实时画面 %s：请求对了才去问 Docker，Docker 用不了就说电脑不可用",
    async (profile) => {
      expect(
        await watchLive({
          ownerId: "owner-a",
          profile,
          maxWidth: 800,
          maxHeight: 600,
          quality: 60,
          controlLimitMs: 600_000,
          controlWarnMs: 60_000,
          maxFileBytes: 1_000_000,
        }),
      ).toEqual([{ type: "end", reason: "COMPUTER_UNAVAILABLE" }]);
    },
  );

  it("反向：实时画面不带接手时限就拒绝，不去问 Docker", async () => {
    expect(
      await watchLive({
        ownerId: "owner-a",
        profile: "owner",
        maxWidth: 800,
        maxHeight: 600,
        quality: 60,
      }),
    ).toEqual([{ type: "end", reason: "COMPUTER_REQUEST_INVALID" }]);
  });

  it("反向：实时画面不带选文件的大小上限就拒绝，不去问 Docker", async () => {
    expect(
      await watchLive({
        ownerId: "owner-a",
        profile: "owner",
        maxWidth: 800,
        maxHeight: 600,
        quality: 60,
        controlLimitMs: 600_000,
        controlWarnMs: 60_000,
      }),
    ).toEqual([{ type: "end", reason: "COMPUTER_REQUEST_INVALID" }]);
  });

  it("反向：实时画面的请求不对就拒绝", async () => {
    expect(
      await watchLive({
        ownerId: "owner-a",
        profile: "someone-else",
        maxWidth: 800,
        maxHeight: 600,
        quality: 60,
        controlLimitMs: 600_000,
        controlWarnMs: 60_000,
        maxFileBytes: 1_000_000,
      }),
    ).toEqual([{ type: "end", reason: "COMPUTER_REQUEST_INVALID" }]);
  });

  async function answerTo(bytes: number) {
    const root = await mkdtemp(path.join(tmpdir(), "himawari-request-"));
    const socketPath = path.join(root, "computers.sock");
    const manager = new UserComputerManager(parseUserComputerConfig(validConfig()));
    const server = await runtimeSandbox.serveUserComputers(manager, socketPath);
    const socket = createConnection(socketPath);
    socket.on("error", () => undefined);
    try {
      const request = (padding: string) => JSON.stringify({ method: "none", padding });
      socket.write(`${request("x".repeat(bytes - request("").length))}\n`);
      return JSON.parse(await readLine(socket, MIB)) as unknown;
    } finally {
      socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await manager.close();
    }
  }

  it("一条请求刚好到上限时照常处理，多一个字节就说太大", async () => {
    const limit = runtimeSandbox.USER_COMPUTER_REQUEST_BYTES;
    expect(await answerTo(limit)).toMatchObject({ error: { code: "COMPUTER_REQUEST_INVALID" } });
    expect(await answerTo(limit + 1)).toMatchObject({
      error: { code: "COMPUTER_UNAVAILABLE", detail: "COMPUTER_MESSAGE_TOO_LARGE" },
    });
  });

  it.each([
    ["跑 shell", { argv: ["sh", "-c", "cat ~/.himawari/browser/profile/Default/Cookies"] }],
    ["浏览器程序多带参数", { argv: ["himawari-browser", "stop"] }],
    ["带工作目录", { argv: ["himawari-browser"], cwd: "/home/himawari" }],
    ["带环境变量", { argv: ["himawari-browser"], env: { NODE_OPTIONS: "--inspect" } }],
    ["挂程序目录", { argv: ["himawari-browser"], runtime: "/opt/himawari-agent/v1" }],
    ["不认识的电脑", { argv: ["himawari-browser"], computer: "other" }],
    [
      "跑命令的电脑要放行所有公网网站",
      { argv: ["true"], computer: undefined, allowedDomains: [ANY_PUBLIC_SITE] },
    ],
  ])("反向：%s 在碰 Docker 之前就拒绝", async (_name, change) => {
    const manager = new UserComputerManager(
      parseUserComputerConfig({
        ...validConfig(),
        docker: { executable: "/nonexistent/docker", host: null },
      }),
    );
    const rejected = await manager
      .exec({
        ownerId: "owner-a",
        allowedDomains: [],
        deadlineAt: new Date(Date.now() + 60_000).toISOString(),
        maxOutputBytes: 1024,
        computer: "browser",
        ...change,
      } as never)
      .catch((error: unknown) => error);
    expect(rejected).toBeInstanceOf(UserComputerError);
    expect((rejected as UserComputerError).code).toBe("COMPUTER_REQUEST_INVALID");
    await manager.close();
  });
});
