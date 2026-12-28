import {
  PI_COMPUTER_WORKSPACE,
  PI_CONTAINER_RUNNER_INPUT_VARIABLE,
} from "@himawari-agent/execution-contracts";
import { expect, it, vi } from "vitest";

const boundary = vi.hoisted(() => ({
  process: {
    ...process,
    argv: [] as string[],
    env: {} as Record<string, string>,
    stdout: { write: vi.fn() },
    stderr: { write: vi.fn() },
    exitCode: undefined as number | undefined,
  },
  operations: vi.fn(),
  execute: vi.fn(),
}));
vi.mock("node:process", () => ({ default: boundary.process }));
vi.mock("node:fs/promises", async (original) => ({
  ...(await original<object>()),
  lstat: async () => ({ dev: 1, ino: 2, isDirectory: () => true, isSymbolicLink: () => false }),
}));
vi.mock("@himawari-agent/platform-node", async (original) => ({
  ...(await original<object>()),
  createSandboxedCodingOperations: boundary.operations,
}));
vi.mock("@himawari-agent/runtime-pi", () => ({
  executeSandboxedPiCodingTool: boundary.execute,
  fitPiResultOutput: (json: string) => json,
}));

it("[I-COMPUTER-HOME] hands commands the computer's whole environment, without the runner's own settings", async () => {
  const computer = {
    HOME: "/home/himawari",
    PATH: "/initial",
    HIMAWARI_COMMAND_PATH: "/home/himawari/.local/bin:/usr/bin",
    HIMAWARI_EXEC_ID: "exec-1",
    NPM_CONFIG_PREFIX: "/home/himawari/.local",
    PIP_BREAK_SYSTEM_PACKAGES: "1",
  };
  boundary.process.argv = ["node", "container-pi-main"];
  boundary.process.env = {
    ...computer,
    [PI_CONTAINER_RUNNER_INPUT_VARIABLE]: JSON.stringify({
      schemaVersion: "pi-container-runner.v1",
      tool: "bash",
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
      parametersJson: '{"command":"cd ~/workspace"}',
    }),
  };
  boundary.operations.mockResolvedValue({ executeCommand: vi.fn() });
  boundary.execute.mockResolvedValue({ content: [], details: {}, isError: false });
  await import("../src/capability-programs/container-pi-main.ts");
  expect(boundary.process.stderr.write).not.toHaveBeenCalled();
  expect(boundary.operations).toHaveBeenCalledWith(
    expect.objectContaining({
      commandEnvironment: computer,
      commandPath: computer.HIMAWARI_COMMAND_PATH,
      privateDirectory: "/tmp",
    }),
  );
});
