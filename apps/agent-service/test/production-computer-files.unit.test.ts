import {
  HOST_READ_ONLY_ERROR_CODES,
  type HostDirectoryGrant,
  HostReadOnlyError,
} from "@himawari-agent/application";
import type {
  UserComputerDraftInput,
  UserComputerDrafts,
  UserComputerExecInput,
  UserComputers,
} from "@himawari-agent/runtime-sandbox/computers";
import { describe, expect, it, vi } from "vitest";
import {
  createConfiguredComputerTools,
  createProductionComputerFiles,
  createProductionComputerTools,
  DRAFT_REPORTED_CHANGES,
  DRAFT_RUN_END_CALL,
} from "../src/production-computer-tools.js";
import { THREAD_ARTIFACT_COPY_LIMIT_BYTES } from "../src/production-thread-artifacts.js";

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
  return { exec, port: { exec, ...unusedDrafts } as UserComputers & UserComputerDrafts };
}

const unused = async (): Promise<never> => {
  throw new Error("UNUSED");
};

const unusedDrafts = {
  settleDraft: async () => ({ changes: [], truncated: false, pendingUntil: null }),
  closeDraft: async () => ({ changes: [], truncated: false, pendingUntil: null }),
  readDraftNews: async () => ({ latest: [], waiting: [] }),
  applyDraftChange: unused,
  dropDraftChange: unused,
  readDraftChange: unused,
};

describe("电脑里的文件", () => {
  it("收草稿：按运行号找这一轮的草稿，每次调用一个收取号，只报工作目录里的文件", async () => {
    const settled: UserComputerDraftInput[] = [];
    const closed: UserComputerDraftInput[] = [];
    const files = createProductionComputerFiles({
      computers: {
        ...unusedDrafts,
        exec: vi.fn(),
        settleDraft: async (input) => {
          settled.push(input);
          return { changes: [], truncated: false, pendingUntil: null };
        },
        closeDraft: async (input) => {
          closed.push(input);
          return { changes: [], truncated: false, pendingUntil: null };
        },
      },
    });
    await files.settle({ ownerId: "owner", runId: "run:inbox:1", settleId: "call-1" });
    await files.close({ ownerId: "owner", runId: "run:inbox:1" });
    expect(settled).toEqual([
      {
        ownerId: "owner",
        draft: "run:inbox:1",
        settleId: "call-1",
        report: {
          scope: "workspace",
          skipNames: expect.arrayContaining(["node_modules", ".git"]),
          limit: DRAFT_REPORTED_CHANGES,
          hashLimitBytes: THREAD_ARTIFACT_COPY_LIMIT_BYTES,
        },
      },
    ]);
    expect(closed).toEqual([{ ...settled[0], settleId: DRAFT_RUN_END_CALL }]);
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

describe("[I-261223-xkg9] 哪些文件被别的任务存过，告诉模型一次", () => {
  it("告诉过的不再问第二遍；同一条回复里的别的调用不算听说过，下一条回复才算；这一轮结束就忘", async () => {
    const asked: (readonly string[])[] = [];
    const files = createProductionComputerFiles({
      computers: {
        ...unusedDrafts,
        exec: vi.fn(),
        readDraftNews: async ({ heard }) => {
          asked.push(heard);
          return {
            latest: [{ path: "plan.md", id: "n-plan" }].filter(({ id }) => !heard.includes(id)),
            waiting: [{ path: "index.html", id: "n-index" }].filter(
              ({ id }) => !heard.includes(id),
            ),
          };
        },
      },
    });
    const refused = {
      path: "a.md",
      kind: "modified",
      sha256Before: null,
      sha256After: null,
      sizeBytes: 1,
      conflict: true,
      pending: false,
      newsId: "n-refused",
    } as const;
    const first = { ownerId: "owner", runId: "run", batch: "reply-1" };
    expect(
      await files.tell({
        ...first,
        settled: { changes: [refused], truncated: false, pendingUntil: null },
      }),
    ).toEqual({ latest: ["plan.md"], waiting: ["index.html"] });
    expect(await files.tell(first)).toEqual({ latest: [], waiting: [] });
    expect(asked).toEqual([["n-refused"], ["n-refused", "n-plan", "n-index"]]);
    expect(files.heardBefore("run", "reply-1")).toEqual([]);
    expect(files.heardBefore("run", "reply-2")).toEqual(["n-refused", "n-plan", "n-index"]);
    expect(files.heardBefore("another-run", "reply-2")).toEqual([]);
    await files.close({ ownerId: "owner", runId: "run" });
    expect(files.heardBefore("run", "reply-2")).toEqual([]);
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
  const tools = (signalSeen: (signal: AbortSignal | undefined, draft?: string) => void) =>
    createProductionComputerTools({
      computers: {
        ...unusedDrafts,
        exec: async (input) => {
          signalSeen(input.signal, input.draft);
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
    runId: "run-a",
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

  it("命令在这一轮自己的草稿里跑：草稿名就是运行号", async () => {
    const drafts: (string | undefined)[] = [];
    await tools((_signal, draft) => drafts.push(draft)).execute(input);
    expect(drafts).toEqual(["run-a"]);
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
