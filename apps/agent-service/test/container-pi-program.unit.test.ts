import {
  PI_COMPUTER_WORKSPACE,
  PI_CONTAINER_RUNNER_INPUT_VARIABLE,
  type PiContainerRunnerInput,
} from "@himawari-agent/execution-contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const boundary = vi.hoisted(() => ({
  process: {
    ...process,
    argv: [] as string[],
    env: { ...process.env },
    stdout: { write: vi.fn() },
    stderr: { write: vi.fn() },
    exitCode: undefined as number | undefined,
  },
  metadata: vi.fn(),
  open: vi.fn(),
  operations: vi.fn(),
  execute: vi.fn(),
  exportFile: vi.fn(),
  fitOutput: vi.fn(),
  command: vi.fn(),
}));
vi.mock("node:process", () => ({ default: boundary.process }));
vi.mock("node:fs/promises", async (original) => ({
  ...(await original<object>()),
  lstat: boundary.metadata,
  open: boundary.open,
}));
vi.mock("@himawari-agent/platform-node", async (original) => ({
  ...(await original<object>()),
  createSandboxedCodingOperations: boundary.operations,
}));
vi.mock("../../../packages/platform-node/src/files/pi-output-export.ts", () => ({
  exportPiOutputFile: boundary.exportFile,
}));
vi.mock("@himawari-agent/runtime-pi", () => ({
  executeSandboxedPiCodingTool: boundary.execute,
  fitPiResultOutput: boundary.fitOutput,
}));

await Promise.all([
  vi.importActual("@himawari-agent/application"),
  vi.importActual("@himawari-agent/platform-node"),
]);
const SYSTEM_PATH = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin";

function input(tool: PiContainerRunnerInput["tool"] = "read"): PiContainerRunnerInput {
  return {
    schemaVersion: "pi-container-runner.v1",
    tool,
    toolCallId: "tool-program",
    workspace: PI_COMPUTER_WORKSPACE,
    canonicalRootId: "root-program",
    hostId: "host-program",
    grantRef: "directory-program",
    grantRevision: 1,
    authorizationRef: "directory-grant",
    access: "write",
    expiresAt: "2999-01-01T00:00:00.000Z",
    maxOutputBytes: 65536,
    parametersJson: '{"path":"README.md"}',
  };
}
async function run(...args: readonly unknown[]) {
  const [first, ...extra] = args.map((value) =>
    typeof value === "string" ? value : JSON.stringify(value),
  );
  boundary.process.argv = ["node", "container-pi-main", ...extra];
  if (first !== undefined) boundary.process.env[PI_CONTAINER_RUNNER_INPUT_VARIABLE] = first;
  await import("../src/capability-programs/container-pi-main.ts");
}
function failed() {
  expect(boundary.process.exitCode).toBe(1);
  expect(boundary.process.stderr.write).toHaveBeenCalledWith("PI_RUNNER_EXECUTION_FAILED\n");
}
function output() {
  return JSON.parse(
    boundary.process.stdout.write.mock.calls.map(([value]) => String(value)).join(""),
  );
}
beforeEach(() => {
  vi.resetModules();
  vi.resetAllMocks();
  boundary.process.env = { PATH: "/initial" };
  boundary.process.exitCode = undefined;
  boundary.metadata.mockResolvedValue({
    dev: 1,
    ino: 2,
    isDirectory: () => true,
    isSymbolicLink: () => false,
  });
  boundary.open.mockRejectedValue(new Error("ENOENT"));
  boundary.operations.mockResolvedValue({ executeCommand: boundary.command });
  boundary.command.mockResolvedValue({ exitCode: 0 });
  boundary.execute.mockResolvedValue({
    content: [{ type: "text", text: "Authorized result" }],
    details: {},
    isError: false,
  });
  boundary.exportFile.mockResolvedValue({ text: "Complete output", byteLength: 15 });
  boundary.fitOutput.mockImplementation((json: string, maxBytes: number) =>
    Buffer.byteLength(json, "utf-8") <= maxBytes ? json : null,
  );
});
afterEach(() => vi.restoreAllMocks());

describe("Pi program running inside the owner's computer", () => {
  it("[R2-D22] binds its existing Pi executor to the frozen grant and serializes a scoped result", async () => {
    await run(input());
    expect(boundary.process.exitCode).toBeUndefined();
    expect(boundary.operations).toHaveBeenCalledWith(
      expect.objectContaining({
        targetPath: `${PI_COMPUTER_WORKSPACE}/README.md`,
        privateDirectory: "/tmp",
        filesReportTheirOwnLayer: false,
        commandEnvironment: { PATH: "/initial" },
        commandPath: SYSTEM_PATH,
        grant: expect.objectContaining({
          hostId: "host-program",
          id: "directory-program",
          canonicalRootId: "1:2",
        }),
      }),
    );
    expect(boundary.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "read",
        toolCallId: "tool-program",
        cwd: PI_COMPUTER_WORKSPACE,
        parameters: { path: "README.md" },
      }),
    );
    expect(output()).toMatchObject({
      schemaVersion: "pi-result.v1",
      tool: "read",
      content: [{ type: "text", text: "Authorized result" }],
      verifiedWrite: null,
      source: { directoryGrantRef: "directory-program", directoryGrantRevision: 1 },
    });
    expect(boundary.process.env).toMatchObject({
      PI_OFFLINE: "1",
      PATH: SYSTEM_PATH,
      PI_CODING_AGENT_DIR: "/tmp/.pi",
    });
  });
  it("[I-270101-zb76] opens the layered scratch directory, where files report their own layer", async () => {
    await run({
      ...input(),
      workspace: "/tmp",
      parametersJson: '{"path":"/tmp/page-check/phone.png"}',
    });
    expect(boundary.process.exitCode).toBeUndefined();
    expect(boundary.operations).toHaveBeenCalledWith(
      expect.objectContaining({
        targetPath: "/tmp/page-check/phone.png",
        filesReportTheirOwnLayer: true,
        grant: expect.objectContaining({ displayPath: "/tmp" }),
      }),
    );
  });

  it("[R2-T3] runs bash commands with the computer's own shell and command path", async () => {
    boundary.execute.mockImplementation(async ({ operations }) => {
      await operations.executeCommand({ command: "ls", onData: vi.fn() });
      return { content: [], isError: false };
    });
    await run(input("bash"));
    expect(boundary.operations).toHaveBeenCalledWith(
      expect.objectContaining({
        shell: "/bin/bash",
        commandPath: SYSTEM_PATH,
      }),
    );
    expect(boundary.process.env).toMatchObject({
      PI_OFFLINE: "1",
      PATH: SYSTEM_PATH,
      PI_CODING_AGENT_DIR: "/tmp/.pi",
    });
  });
  it.each([
    ["no input", []],
    ["an extra argument", [input(), "extra"]],
    ["malformed input", ["{invalid"]],
    ["another contract version", [{ ...input(), schemaVersion: "pi-runner.v1" }]],
    ["another workspace", [{ ...input(), workspace: "/etc" }]],
    ["a write under a read grant", [{ ...input("write"), access: "read" }]],
    ["an expired grant", [{ ...input(), expiresAt: "2000-01-01T00:00:00.000Z" }]],
  ] as const)("refuses %s before creating operations", async (_kind, args) => {
    await run(...args);
    failed();
    expect(boundary.operations).not.toHaveBeenCalled();
  });
  it.each([
    ["图片", Buffer.from("89504e470d0a1a0a", "hex"), true],
    ["反向：名字像图片的文字", Buffer.from("只是一段文字"), false],
  ])("[ADR-0443] read 打开文件时按内容认图片：%s", async (_name, bytes, picture) => {
    const close = vi.fn(async () => undefined);
    boundary.open.mockResolvedValue({
      read: async (head: Buffer) => ({ bytesRead: bytes.copy(head) }),
      close,
    });
    await run({ ...input(), parametersJson: '{"path":"menu.png"}' });
    expect(boundary.open.mock.calls[0]?.[0]).toBe(`${PI_COMPUTER_WORKSPACE}/menu.png`);
    expect(close).toHaveBeenCalledOnce();
    expect(boundary.execute).toHaveBeenCalledTimes(picture ? 0 : 1);
    if (picture) expect(output()).toMatchObject({ details: { picture: true }, isError: false });
  });

  it("refuses a workspace that is a link to somewhere else", async () => {
    boundary.metadata.mockResolvedValue({
      dev: 1,
      ino: 2,
      isDirectory: () => true,
      isSymbolicLink: () => true,
    });
    await run(input());
    failed();
    expect(boundary.operations).not.toHaveBeenCalled();
  });
  it.each(["../outside", ".git/config", ".env", ".himawari-private/record"])(
    "rejects out-of-scope target %s",
    async (target) => {
      await run({ ...input(), parametersJson: JSON.stringify({ path: target }) });
      failed();
      expect(boundary.operations).not.toHaveBeenCalled();
    },
  );
  it.each(["null", "[]", '"text"', "{invalid"])(
    "refuses invalid tool arguments %s",
    async (parametersJson) => {
      await run({ ...input(), parametersJson });
      failed();
      expect(boundary.execute).not.toHaveBeenCalled();
    },
  );
  it("exports a protected full result and removes its private filesystem path", async () => {
    boundary.execute.mockResolvedValue({
      content: [{ type: "text", text: "See /tmp/output.txt" }],
      details: { fullOutputPath: "/tmp/output.txt", other: "kept" },
      isError: false,
    });
    await run(input());
    expect(boundary.exportFile).toHaveBeenCalledWith("/tmp/output.txt", "/tmp", expect.any(Number));
    expect(boundary.exportFile.mock.calls[0]?.[2]).toBeLessThanOrEqual(65536);
    expect(output()).toMatchObject({
      details: { other: "kept" },
      fullOutput: { text: "Complete output" },
    });
    expect(JSON.stringify(output())).not.toContain("/tmp/output.txt");
  });
  it("records exactly one independently verified write", async () => {
    const proof = { path: "note.txt", contentDigest: "sha256:verified", byteLength: 4 };
    boundary.operations.mockImplementation(async ({ onVerifiedWrite }) => {
      await onVerifiedWrite(proof);
      return { executeCommand: boundary.command };
    });
    await run(input("write"));
    expect(output().verifiedWrite).toEqual(proof);
  });
  it("rejects multiple write proofs instead of presenting ambiguous provenance", async () => {
    boundary.operations.mockImplementation(async ({ onVerifiedWrite }) => {
      const proof = { path: "note.txt", contentDigest: "sha256:verified", byteLength: 4 };
      await onVerifiedWrite(proof);
      await onVerifiedWrite(proof);
    });
    await run(input("write"));
    failed();
    expect(boundary.process.stdout.write).not.toHaveBeenCalled();
  });
  it("rejects concurrent write proofs before accepting either as unique provenance", async () => {
    boundary.operations.mockImplementation(async ({ onVerifiedWrite }) => {
      const proof = { path: "note.txt", contentDigest: "sha256:verified", byteLength: 4 };
      await Promise.all([onVerifiedWrite(proof), onVerifiedWrite(proof)]);
      return { executeCommand: boundary.command };
    });
    await run(input("write"));
    failed();
    expect(boundary.process.stdout.write).not.toHaveBeenCalled();
  });
  it.each([0, 7, 300])("maps tool failure to a valid process exit code (%s)", async (exitCode) => {
    boundary.command.mockResolvedValue({ exitCode });
    boundary.execute.mockImplementation(async ({ operations }) => {
      await operations.executeCommand({ command: "fixture", onData: vi.fn() });
      return { content: [], isError: true };
    });
    await run(input("bash"));
    expect(output().commandExitCode).toBe(exitCode);
    expect(boundary.process.exitCode).toBe(exitCode === 7 ? 7 : 1);
  });
  it("rejects a foreground output exceeding its granted byte ceiling", async () => {
    await run({ ...input(), maxOutputBytes: 10 });
    failed();
    expect(boundary.process.stdout.write).not.toHaveBeenCalled();
  });
});
