import {
  HOST_READ_ONLY_ERROR_CODES,
  type HostDirectoryGrant,
  HostReadOnlyError,
} from "@himawari-agent/application";
import { PI_CONTAINER_RUNNER_INPUT_VARIABLE } from "@himawari-agent/execution-contracts";
import {
  type UserComputerAttachInput,
  type UserComputerCommands,
  type UserComputerDraftInput,
  type UserComputerDrafts,
  UserComputerError,
  type UserComputerExecInput,
  type UserComputers,
  type UserComputerTrialDrafts,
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
  return {
    exec,
    port: { exec, ...unusedDrafts } satisfies UserComputers &
      UserComputerDrafts &
      UserComputerTrialDrafts,
  };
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
  inspectTrialDraft: unused,
  readTrialDraftFile: unused,
  dropTrialDraft: unused,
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

  it("试跑的草稿：收和关都不往工作目录里写，只能看、读、丢；反向：别的运行照常收", async () => {
    const calls: unknown[] = [];
    const files = createProductionComputerFiles({
      computers: {
        ...unusedDrafts,
        exec: vi.fn(),
        settleDraft: async ({ draft }) => {
          calls.push(["settle", draft]);
          return { changes: [], truncated: false, pendingUntil: null };
        },
        closeDraft: async ({ draft }) => {
          calls.push(["close", draft]);
          return { changes: [], truncated: false, pendingUntil: null };
        },
        inspectTrialDraft: async ({ draft, report }) => {
          calls.push(["inspect", draft, report.scope]);
          return {
            changes: [{ path: "a.txt", kind: "created", sha256: "0".repeat(64), sizeBytes: 5 }],
            truncated: false,
          };
        },
        readTrialDraftFile: async ({ draft, scope, path, maxBytes }) => {
          calls.push(["read", draft, scope, path, maxBytes]);
          if (path === "gone.txt") return { content: null, truncated: false };
          return {
            content: Buffer.from("hello").toString("base64"),
            truncated: path === "big.bin",
          };
        },
        dropTrialDraft: async ({ draft }) => {
          calls.push(["drop", draft]);
          return { dropped: true };
        },
      },
      draftOf: async (runId) => (runId === "run:tried" ? "trial:one" : runId),
    });
    const nothing = { changes: [], truncated: false, pendingUntil: null };
    const tried = { ownerId: "owner", runId: "run:tried" };
    expect(await files.settle({ ...tried, settleId: "call-1" })).toEqual(nothing);
    expect(await files.close(tried)).toEqual(nothing);
    expect(calls).toEqual([]);
    const trial = { ownerId: "owner", draft: "trial:one" };
    expect((await files.trials.inspect(trial)).changes.map(({ path }) => path)).toEqual(["a.txt"]);
    const read = (path: string) => files.trials.read({ ...trial, path, maxBytes: 5 });
    expect(new TextDecoder().decode((await read("a.txt")) ?? undefined)).toBe("hello");
    expect(await read("big.bin")).toBeNull();
    expect(await read("gone.txt")).toBeNull();
    await files.trials.drop(trial);
    await files.settle({ ownerId: "owner", runId: "run:other", settleId: "call-1" });
    expect(calls).toEqual([
      ["inspect", "trial:one", "workspace"],
      ["read", "trial:one", "workspace", "a.txt", 5],
      ["read", "trial:one", "workspace", "big.bin", 5],
      ["read", "trial:one", "workspace", "gone.txt", 5],
      ["drop", "trial:one"],
      ["settle", "run:other"],
    ]);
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
  const tools = (
    signalSeen: (signal: AbortSignal | undefined, draft?: string) => void,
    draftOf?: (runId: string) => Promise<string>,
  ) =>
    createProductionComputerTools({
      ...(draftOf ? { draftOf } : {}),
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

  it("开跑前往试跑的草稿里放文件、删文件：只动那份草稿，用的是同一套程序；放不进去就报错", async () => {
    const { exec, port } = computers((input) => ({
      exitCode: input.argv.includes("full.txt") ? 1 : 0,
      stdout: new Uint8Array(),
    }));
    const files = createProductionComputerFiles({ computers: port, runtimeRoot: () => "/release" });
    const trial = { ownerId: "owner", draft: "trial:one" };
    await files.trials.put({ ...trial, path: "out/a.txt", bytes: bytes("hello") });
    await files.trials.put({ ...trial, path: "old.txt", bytes: null });
    expect(
      exec.mock.calls.map(([input]) => [input.draft, input.runtime, input.argv.slice(-2)]),
    ).toEqual([
      ["trial:one", "/release", ["himawari-restore", "out/.a.txt.himawari-restore"]],
      ["trial:one", "/release", ["out/.a.txt.himawari-restore", "out/a.txt"]],
      ["trial:one", "/release", ["--", "old.txt"]],
    ]);
    expect(exec.mock.calls[0]?.[0].stdin).toEqual(bytes("hello"));
    await expect(files.trials.put({ ...trial, path: "full.txt", bytes: null })).rejects.toThrow();
  });

  it("试跑里的命令和技能文件都进试跑自己的草稿", async () => {
    const drafts: (string | undefined)[] = [];
    const inTrial = tools(
      (_signal, draft) => drafts.push(draft),
      async () => "trial:one",
    );
    await inTrial.execute(input);
    await inTrial.placeSkill?.({
      ownerId: "owner-a",
      runId: "run-a",
      grant,
      name: "expense-report",
      digest: "0123456789abcdef".repeat(4),
      files: [{ path: "SKILL.md", bytes: bytes("x") }],
      deadlineAt: input.deadlineAt,
    });
    expect(drafts).toEqual(["trial:one", "trial:one"]);
  });

  function kept(attach: UserComputerCommands["attach"], draftOf?: () => Promise<string>) {
    const execs: UserComputerExecInput[] = [];
    const stopped: object[] = [];
    const port = createProductionComputerTools({
      computers: {
        ...unusedDrafts,
        exec: async (command) => {
          execs.push(command);
          return {
            exitCode: 0,
            stdout: bytes(JSON.stringify({ isError: false })),
            stderr: new Uint8Array(),
            truncated: false,
          };
        },
        seedWorkspace: async () => ({ copied: false, seededFrom: null, seededAt: null }),
        attach,
        stopCommand: async (command) => {
          stopped.push(command);
        },
      },
      runtimeRoot: () => "/opt/himawari",
      ...(draftOf ? { draftOf } : {}),
    });
    return { execs, stopped, port };
  }

  it("[ADR-0369] 命令按调用编号留在电脑里，断线后按同一个编号接回；反向：读写文件不留", async () => {
    const attached: UserComputerAttachInput[] = [];
    const { execs, port } = kept(async (command) => {
      attached.push(command);
      return {
        exitCode: 1,
        stdout: bytes(JSON.stringify({ isError: true, text: "2 failed" })),
        stderr: new Uint8Array(),
        truncated: false,
      };
    });
    await port.execute(input);
    await port.execute({ ...input, tool: "read", relativePath: "a.txt", parameters: {} });
    expect(execs.map(({ keep }) => keep)).toEqual(["call-a", undefined]);
    const { ownerId, runId, toolCallId, maximumOutputBytes, deadlineAt } = input;
    const result = await port.attach?.({
      ownerId,
      runId,
      toolCallId,
      maximumOutputBytes,
      deadlineAt,
    });
    expect(attached).toEqual([
      { ownerId, draft: runId, keep: toolCallId, maxOutputBytes: maximumOutputBytes, deadlineAt },
    ]);
    expect(result).toMatchObject({ isError: true, errorCode: "COMPUTER_TOOL_FAILED" });
    expect(result?.modelContent).toContain("2 failed");
  });

  it("[ADR-0369] 一轮没人接手时，让电脑停掉它还在跑的全部命令", async () => {
    const { stopped, port } = kept(async () => {
      throw new Error("UNUSED");
    });
    await port.stopRun?.({ ownerId: input.ownerId, runId: input.runId });
    expect(stopped).toEqual([{ ownerId: input.ownerId, draft: input.runId }]);
  });

  it("命令的文字不出现在任何程序的启动参数里，按名字找程序就找不到跑它的程序", async () => {
    const { execs, port } = kept(async () => {
      throw new UserComputerError("COMPUTER_COMMAND_UNKNOWN");
    });
    await port.execute(input);
    expect(JSON.stringify(execs[0]?.argv)).not.toContain(input.parameters.command);
    expect(execs[0]?.env?.[PI_CONTAINER_RUNNER_INPUT_VARIABLE]).toContain(input.parameters.command);
  });

  it("[ADR-0369] 试跑里的命令，接回和停掉都找试跑自己的那份草稿", async () => {
    const attached: (string | undefined)[] = [];
    const { execs, stopped, port } = kept(
      async (command) => {
        attached.push(command.draft);
        throw new UserComputerError("COMPUTER_COMMAND_UNKNOWN");
      },
      async () => "trial:one",
    );
    const { ownerId, runId, toolCallId, maximumOutputBytes, deadlineAt } = input;
    await port.execute(input);
    await port.attach?.({ ownerId, runId, toolCallId, maximumOutputBytes, deadlineAt });
    await port.stopRun?.({ ownerId, runId });
    expect(execs.map(({ draft }) => draft)).toEqual(["trial:one"]);
    expect(attached).toEqual(["trial:one"]);
    expect(stopped).toEqual([{ ownerId, draft: "trial:one" }]);
  });

  it("[ADR-0369] 反向：电脑不认识这条命令时说不知道，不当成命令失败；别的错照样抛出", async () => {
    const { ownerId, runId, toolCallId, maximumOutputBytes, deadlineAt } = input;
    const request = { ownerId, runId, toolCallId, maximumOutputBytes, deadlineAt };
    const unknown = kept(async () => {
      throw new UserComputerError("COMPUTER_COMMAND_UNKNOWN");
    });
    await expect(unknown.port.attach?.(request)).resolves.toBeUndefined();
    const broken = kept(async () => {
      throw new Error("BUG");
    });
    await expect(broken.port.attach?.(request)).rejects.toThrow("BUG");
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
    const tools = createConfiguredComputerTools({ runPolicy }, { moduleFile: installed });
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
        {
          moduleFile:
            "/home/user/himawari-agent/apps/agent-service/src/production-computer-tools.ts",
        },
      ),
    ).toThrow("COMPUTER_RUNTIME_UNAVAILABLE");
  });

  it("offers no computer tools when coding or computers are not configured", () => {
    expect(
      createConfiguredComputerTools(
        { runPolicy: { ...runPolicy, coding: undefined } as unknown as typeof runPolicy },
        { moduleFile: installed },
      ),
    ).toBeUndefined();
  });
});
