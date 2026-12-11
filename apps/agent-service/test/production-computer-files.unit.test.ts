import {
  HOST_READ_ONLY_ERROR_CODES,
  type HostDirectoryGrant,
  HostReadOnlyError,
} from "@himawari-agent/application";
import type {
  UserComputerExecInput,
  UserComputers,
} from "@himawari-agent/runtime-sandbox/computers";
import { describe, expect, it, vi } from "vitest";
import {
  createConfiguredComputerTools,
  createProductionComputerFiles,
  createProductionComputerTools,
} from "../src/production-computer-tools.js";

const bytes = (text: string) => new TextEncoder().encode(text);

function computers(
  respond: (input: UserComputerExecInput) => {
    exitCode: number;
    stdout: Uint8Array;
    truncated?: boolean;
  },
) {
  const exec = vi.fn(async (input: UserComputerExecInput) => {
    const result = respond(input);
    return { stderr: new Uint8Array(), truncated: false, ...result };
  });
  return { exec, port: { exec } as UserComputers };
}

describe("电脑里的文件", () => {
  it("列出某个时间之后改过的文件，大小和相对路径从 find 的输出里取", async () => {
    const { exec, port } = computers(() => ({
      exitCode: 0,
      stdout: bytes("18\tsnake.html\u0000120\t游戏/说明.md\u0000bad\u0000x\tnope\u0000"),
    }));
    const files = createProductionComputerFiles({ computers: port });
    const found = await files.changedSince({
      ownerId: "owner",
      sinceEpochSeconds: 1000.9,
      deadlineAt: "2026-11-29T16:20:00.000Z",
      limit: 10,
    });
    expect(found).toEqual([
      { path: "snake.html", sizeBytes: 18 },
      { path: "游戏/说明.md", sizeBytes: 120 },
    ]);
    const argv = exec.mock.calls[0]?.[0].argv ?? [];
    expect(argv).toContain("-newermt");
    expect(argv).toContain("@1000");
    expect(argv).toContain("node_modules");
    expect(exec.mock.calls[0]?.[0].allowedDomains).toEqual([]);
  });

  it("反向：find 失败时当作没有改动，不抛错", async () => {
    const { port } = computers(() => ({ exitCode: 1, stdout: new Uint8Array() }));
    const files = createProductionComputerFiles({ computers: port });
    expect(
      await files.changedSince({ ownerId: "o", sinceEpochSeconds: 0, deadlineAt: "x", limit: 5 }),
    ).toEqual([]);
  });

  it("读文件：原样返回内容；太大报超长；不存在报找不到", async () => {
    const files = createProductionComputerFiles({
      computers: computers((input) => {
        const path = input.argv.at(-1);
        if (path === "big.bin") return { exitCode: 0, stdout: bytes("12345"), truncated: true };
        if (path === "ok.txt") return { exitCode: 0, stdout: bytes("hello") };
        return { exitCode: 1, stdout: new Uint8Array() };
      }).port,
    });
    const reader = files.reader("owner", "x");
    const grant = {} as never;
    expect(
      new TextDecoder().decode(
        await reader.readFile({ grant, relativePath: "ok.txt", maximumBytes: 10 }),
      ),
    ).toBe("hello");
    await expect(
      reader.readFile({ grant, relativePath: "big.bin", maximumBytes: 4 }),
    ).rejects.toMatchObject({
      code: HOST_READ_ONLY_ERROR_CODES.LENGTH_EXCEEDED,
    });
    await expect(
      reader.readFile({ grant, relativePath: "none", maximumBytes: 10 }),
    ).rejects.toBeInstanceOf(HostReadOnlyError);
  });
});

describe("电脑里的工具调用", () => {
  const grant: HostDirectoryGrant = {
    id: "grant-a",
    revision: 1,
    hostId: "host-a",
    canonicalRootId: "root-a",
    displayPath: "/workspace",
    operations: ["read", "create", "update"],
    authorizationRef: "authorization-a",
    expiresAt: "2026-09-06T01:00:00.000Z",
    revokedAt: null,
    dataClassification: "private",
    disclosure: "model",
    pathPolicy: "same_filesystem_no_links",
    mountPolicy: "fixed_device",
  };
  const tools = (signalSeen: (signal: AbortSignal | undefined) => void) =>
    createProductionComputerTools({
      computers: {
        exec: async (input) => {
          signalSeen(input.signal);
          return {
            exitCode: 0,
            stdout: bytes(JSON.stringify({ isError: false })),
            stderr: new Uint8Array(),
            truncated: false,
          };
        },
        seedWorkspace: async () => ({ copied: false, seededFrom: null, seededAt: null }),
      },
      runtimeRoot: () => "/opt/himawari",
    });
  const input = {
    ownerId: "owner-a",
    tool: "bash" as const,
    toolCallId: "call-a",
    hostId: "host-a",
    grant,
    parameters: { command: "sleep 600" },
    relativePath: null,
    maximumOutputBytes: 1024,
    deadlineAt: "2026-09-06T00:30:00.000Z",
  };

  it("点停的信号原样交给电脑，电脑才能停掉正在跑的命令；反向：没有信号时不凭空造一个", async () => {
    const seen: (AbortSignal | undefined)[] = [];
    const stop = new AbortController();
    await tools((signal) => seen.push(signal)).execute({ ...input, signal: stop.signal });
    await tools((signal) => seen.push(signal)).execute(input);
    expect(seen).toEqual([stop.signal, undefined]);
  });
});

describe("computer tools configured for an installed release", () => {
  const runPolicy = {
    userComputers: { socketPath: "/run/himawari-computers/computers.sock" },
    coding: { capabilityRef: "himawari.pi-coding" },
  } as unknown as NonNullable<Parameters<typeof createConfiguredComputerTools>[0]["runPolicy"]>;
  const installed =
    "/opt/himawari/releases/2026-12-12-abc1234/lib/himawari-agent/node_modules/@himawari-agent/agent-service/dist/production-computer-tools.js";

  it("mounts the release the service itself was installed from", () => {
    const tools = createConfiguredComputerTools({ runPolicy }, installed);
    expect(
      tools?.computerPath?.(
        "/opt/himawari/releases/2026-12-12-abc1234/lib/himawari-agent/node_modules/@himawari-agent/agent-service/dist/skills/a",
      ),
    ).toBe("/opt/himawari/node_modules/@himawari-agent/agent-service/dist/skills/a");
    expect(
      tools?.computerPath?.("/opt/himawari/releases/2026-12-11-old0000/lib/himawari-agent/x"),
    ).toBeNull();
  });

  it("refuses to start computer tools from a checkout that is not an installed release", () => {
    expect(() =>
      createConfiguredComputerTools(
        { runPolicy },
        "/home/user/himawari-agent/apps/agent-service/src/production-computer-tools.ts",
      ),
    ).toThrow("COMPUTER_RUNTIME_UNAVAILABLE");
  });

  it("offers no computer tools when coding or computers are not configured", () => {
    expect(
      createConfiguredComputerTools(
        { runPolicy: { ...runPolicy, coding: undefined } as unknown as typeof runPolicy },
        installed,
      ),
    ).toBeUndefined();
  });
});
