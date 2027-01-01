import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import {
  PI_COMPUTER_SCRATCH,
  PI_CONTAINER_RUNNER_INPUT_VARIABLE,
  piContainerRunnerInputSchema,
} from "@himawari-agent/execution-contracts";
import {
  COMMAND_OUTPUT_CEILING_MULTIPLIER,
  createSandboxedCodingOperations,
  PICTURE_SIGNATURE_BYTES,
  pictureKind,
} from "@himawari-agent/platform-node";
import { writeForegroundPiResult } from "./pi-foreground-result.js";

const inputJson = process.env[PI_CONTAINER_RUNNER_INPUT_VARIABLE];
delete process.env[PI_CONTAINER_RUNNER_INPUT_VARIABLE];
const COMPUTER_ENVIRONMENT = Object.freeze({ ...process.env });
const CONTAINER_COMMAND_PATH =
  process.env["HIMAWARI_COMMAND_PATH"] ||
  "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin";
const PRIVATE_DIRECTORY = PI_COMPUTER_SCRATCH;
const WRITE_OPERATIONS = [
  "read",
  "create",
  "update",
  "move",
  "trash",
  "restore",
  "permanent_delete",
] as const;

async function isPicture(file: string): Promise<boolean> {
  try {
    const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const head = Buffer.alloc(PICTURE_SIGNATURE_BYTES);
      const { bytesRead } = await handle.read(head, 0, head.byteLength, 0);
      return pictureKind(head.subarray(0, bytesRead)) !== undefined;
    } finally {
      await handle.close();
    }
  } catch {
    return false;
  }
}

try {
  if (!inputJson || process.argv.length > 2) throw new Error("PI_RUNNER_INPUT_INVALID");
  const input = piContainerRunnerInputSchema.parse(JSON.parse(inputJson));
  if (input.expiresAt <= new Date().toISOString()) throw new Error("PI_RUNNER_SCOPE_EXPIRED");
  process.env["PI_OFFLINE"] = "1";
  process.env["PI_CODING_AGENT_DIR"] = path.join(PRIVATE_DIRECTORY, ".pi");
  process.env["PATH"] = CONTAINER_COMMAND_PATH;
  const parameters: unknown = JSON.parse(input.parametersJson);
  if (!parameters || typeof parameters !== "object" || Array.isArray(parameters))
    throw new Error("PI_ARGUMENTS_INVALID");
  const args = parameters as Record<string, unknown>;
  const target =
    typeof args["path"] === "string" ? path.resolve(input.workspace, args["path"]) : undefined;
  if (
    target &&
    target !== input.workspace &&
    (!target.startsWith(`${input.workspace}/`) ||
      target
        .split("/")
        .some((part) => part === ".git" || part === ".env" || part.startsWith(".himawari-")))
  )
    throw new Error("PI_PATH_OUTSIDE_SCOPE");
  const root = await lstat(input.workspace);
  if (!root.isDirectory() || root.isSymbolicLink()) throw new Error("PI_WORKSPACE_UNSAFE");
  let verifiedWrite: { path: string; contentDigest: string; byteLength: number } | null = null;
  const operations = await createSandboxedCodingOperations({
    onVerifiedWrite: (proof) => {
      if (verifiedWrite) throw new Error("PI_MULTIPLE_WRITES_UNSUPPORTED");
      verifiedWrite = proof;
    },
    grant: {
      id: input.grantRef,
      revision: input.grantRevision,
      hostId: input.hostId,
      canonicalRootId: `${root.dev}:${root.ino}`,
      displayPath: input.workspace,
      operations: input.access === "write" ? [...WRITE_OPERATIONS] : ["read"],
      authorizationRef: input.authorizationRef,
      expiresAt: input.expiresAt,
      revokedAt: null,
      dataClassification: "private",
      disclosure: "worker",
      pathPolicy: "same_filesystem_no_links",
      mountPolicy: "fixed_device",
    },
    ...(["read", "edit", "write"].includes(input.tool) && target ? { targetPath: target } : {}),
    filesReportTheirOwnLayer: input.workspace === PI_COMPUTER_SCRATCH,
    shell: "/bin/bash",
    privateDirectory: PRIVATE_DIRECTORY,
    commandEnvironment: COMPUTER_ENVIRONMENT,
    commandPath: CONTAINER_COMMAND_PATH,
    maxCommandOutputBytes: input.maxOutputBytes * COMMAND_OUTPUT_CEILING_MULTIPLIER,
  });
  const { executeSandboxedPiCodingTool, fitPiResultOutput } = await import(
    "@himawari-agent/runtime-pi"
  );
  let commandExitCode: number | null = null;
  const result =
    input.tool === "read" && target && (await isPicture(target))
      ? { content: [], details: { picture: true }, isError: false }
      : await executeSandboxedPiCodingTool({
          name: input.tool,
          toolCallId: input.toolCallId,
          cwd: input.workspace,
          parameters,
          operations: {
            ...operations,
            async executeCommand(command) {
              const completed = await operations.executeCommand(command);
              commandExitCode = completed.exitCode;
              return completed;
            },
          },
        });
  await writeForegroundPiResult({
    tool: input.tool,
    result,
    commandExitCode,
    verifiedWrite,
    privateDirectory: PRIVATE_DIRECTORY,
    maxOutputBytes: input.maxOutputBytes,
    fitOutput: fitPiResultOutput,
    source: {
      workspace: input.workspace,
      toolCallId: input.toolCallId,
      directoryGrantRef: input.grantRef,
      directoryGrantRevision: input.grantRevision,
      parameters,
    },
  });
} catch {
  process.stderr.write("PI_RUNNER_EXECUTION_FAILED\n");
  process.exitCode = 1;
}
