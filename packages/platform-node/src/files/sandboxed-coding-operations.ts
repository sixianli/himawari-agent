import { type ChildProcess, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import path from "node:path";
import type {
  GovernedCodingOperationsPort,
  HostDirectoryGrant,
  HostFileIdentity,
} from "@himawari-agent/application";
import { firstRejectedPathComponent } from "@himawari-agent/execution-contracts";
import { waitForProcessOutput } from "../process-output.js";
import { ConstrainedHostFileSystem } from "./constrained-file-system.js";

export const COMMAND_OUTPUT_CEILING_MULTIPLIER = 64;

const SHELL_WRITE_OPERATIONS: readonly HostDirectoryGrant["operations"][number][] = [
  "create",
  "update",
];

const COMMAND_VARIABLE = "HIMAWARI_SHELL_COMMAND";
const RUN_COMMAND = `eval -- "unset ${COMMAND_VARIABLE}; $${COMMAND_VARIABLE}"`;

function killWithItsProcesses(child: ChildProcess): void {
  if (child.pid === undefined) return;
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    child.kill("SIGKILL");
  }
}

export async function createSandboxedCodingOperations(input: {
  readonly grant: HostDirectoryGrant;
  readonly targetPath?: string;
  readonly shell: string;
  readonly privateDirectory: string;
  readonly commandEnvironment: Readonly<Record<string, string | undefined>>;
  readonly commandPath: string;
  readonly maxCommandOutputBytes: number;
  readonly signal?: AbortSignal;
  readonly filesReportTheirOwnLayer?: boolean;
  readonly onVerifiedWrite?: (proof: {
    readonly path: string;
    readonly contentDigest: string;
    readonly byteLength: number;
  }) => void | Promise<void>;
}): Promise<GovernedCodingOperationsPort> {
  const platform = new ConstrainedHostFileSystem({
    filesReportTheirOwnLayer: input.filesReportTheirOwnLayer ?? false,
  });
  const grant = structuredClone(input.grant);
  const fixedTarget = input.targetPath === undefined ? undefined : path.resolve(input.targetPath);
  const baseline = new Map<string, { identity: HostFileIdentity; bytes: Uint8Array } | null>();
  const check = () => {
    input.signal?.throwIfAborted();
    if (grant.revokedAt !== null || grant.expiresAt <= new Date().toISOString())
      throw new Error("PI_DIRECTORY_GRANT_EXPIRED");
  };
  const relative = (absolute: string) => {
    check();
    if (fixedTarget !== undefined && path.resolve(absolute) !== fixedTarget)
      throw new Error("PI_FIXED_TARGET_CHANGED");
    const value = path.relative(grant.displayPath, absolute);
    if (!value || value === ".." || value.startsWith(`..${path.sep}`) || path.isAbsolute(value))
      throw new Error("PI_PATH_OUTSIDE_GRANT");
    if (firstRejectedPathComponent(value.split(path.sep)) !== undefined)
      throw new Error("PI_PROTECTED_PATH");
    return value;
  };
  const capture = async (absolute: string) => {
    const name = relative(absolute);
    if (!baseline.has(name)) {
      const identity = await platform.inspect(grant, name);
      if (identity && !grant.operations.includes("read"))
        throw new Error("PI_DIRECTORY_OPERATION_DENIED");
      baseline.set(
        name,
        identity
          ? {
              identity,
              bytes: await platform.read(grant, name, 16 * 1024 * 1024, identity),
            }
          : null,
      );
    }
    return name;
  };
  if (fixedTarget) await capture(fixedTarget);
  return {
    async access(absolute, mode) {
      if (!grant.operations.includes(mode === "read" ? "read" : "update"))
        throw new Error("PI_DIRECTORY_OPERATION_DENIED");
      const name = await capture(absolute);
      if (!baseline.get(name)) throw new Error("PI_FILE_MISSING");
    },
    async readFile(absolute) {
      if (!grant.operations.includes("read")) throw new Error("PI_DIRECTORY_OPERATION_DENIED");
      const name = await capture(absolute);
      const previous = baseline.get(name);
      if (!previous) throw new Error("PI_FILE_MISSING");
      const bytes = await platform.read(
        grant,
        name,
        16 * 1024 * 1024,
        previous.identity,
        "opened_version",
      );
      const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      if (text.includes("\0")) throw new Error("PI_TEXT_READ_REJECTED");
      return bytes;
    },
    async makeDirectory(absolute) {
      check();
      if (fixedTarget !== undefined) {
        if (path.resolve(absolute) !== path.dirname(fixedTarget))
          throw new Error("PI_FIXED_TARGET_CHANGED");
      } else if (absolute !== grant.displayPath) relative(absolute);
    },
    async writeFile(absolute, content) {
      const name = relative(absolute);
      if (!baseline.has(name)) throw new Error("PI_WRITE_BASELINE_MISSING");
      const previous = baseline.get(name);
      if (!grant.operations.includes(previous ? "update" : "create"))
        throw new Error("PI_DIRECTORY_OPERATION_DENIED");
      const bytes = new TextEncoder().encode(content);
      if (bytes.length > 16 * 1024 * 1024) throw new Error("PI_WRITE_LIMIT");
      const storage = await platform.storageObservation(grant);
      if (storage.availableBytes < bytes.length + 64 * 1024 * 1024)
        throw new Error("PI_STORAGE_RESERVE");
      const hooks = {
        beforePublish: async () => check(),
        assertCurrentAuthority: async () => check(),
      };
      if (previous)
        await platform.replaceAtomic(grant, name, previous.identity, bytes, previous.bytes, hooks);
      else await platform.createExclusive(grant, name, bytes, hooks);
      const observed = await platform.read(grant, name, Math.max(1, bytes.length));
      if (!Buffer.from(observed).equals(bytes)) throw new Error("PI_WRITE_VERIFICATION_FAILED");
      await input.onVerifiedWrite?.({
        path: absolute,
        contentDigest: createHash("sha256").update(observed).digest("hex"),
        byteLength: observed.byteLength,
      });
    },
    async executeCommand(command) {
      check();
      if (fixedTarget !== undefined) throw new Error("PI_FIXED_FILE_COMMAND_DENIED");
      if (command.cwd !== grant.displayPath) throw new Error("PI_COMMAND_CWD_CHANGED");
      if (
        grant.operations.some((operation) => operation !== "read") &&
        !SHELL_WRITE_OPERATIONS.every((operation) => grant.operations.includes(operation))
      )
        throw new Error("PI_SHELL_EFFECT_SCOPE_INCOMPLETE");
      const child = spawn(input.shell, ["--noprofile", "--norc", "-c", RUN_COMMAND], {
        cwd: grant.displayPath,
        env: {
          ...input.commandEnvironment,
          PATH: input.commandPath,
          TMPDIR: input.privateDirectory,
          CLAUDE_CODE_TMPDIR: input.privateDirectory,
          PI_OFFLINE: "1",
          [COMMAND_VARIABLE]: command.command,
        },
        stdio: ["ignore", "pipe", "pipe"],
        detached: true,
      });
      let failure: Error | undefined;
      let count = 0;
      const interruption = new AbortController();
      const stop = (error: Error) => {
        failure ??= error;
        killWithItsProcesses(child);
        interruption.abort();
      };
      const abort = () => stop(new Error("PI_COMMAND_ABORTED"));
      const grantRemainingMs = Date.parse(grant.expiresAt) - Date.now();
      const commandLimited =
        command.timeoutMs !== undefined && command.timeoutMs <= grantRemainingMs;
      const timer = setTimeout(
        () => stop(new Error(commandLimited ? "PI_COMMAND_TIMEOUT" : "PI_COMMAND_GRANT_EXPIRED")),
        Math.max(1, commandLimited ? (command.timeoutMs ?? 1) : grantRemainingMs),
      );
      const data = (bytes: Buffer) => {
        count += bytes.length;
        if (count > input.maxCommandOutputBytes) stop(new Error("PI_COMMAND_OUTPUT_LIMIT"));
        else if (!failure) {
          try {
            command.onData(bytes);
          } catch {
            stop(new Error("PI_COMMAND_OUTPUT_REJECTED"));
          }
        }
      };
      child.stdout.on("data", data);
      child.stderr.on("data", data);
      const completion = waitForProcessOutput(child, interruption.signal);
      command.signal?.addEventListener("abort", abort, { once: true });
      if (command.signal?.aborted) abort();
      try {
        const { exitCode, outputOpen } = await completion;
        if (failure) throw failure;
        if (exitCode === null) throw new Error("PI_COMMAND_SIGNALLED");
        if (outputOpen) {
          try {
            command.onData(
              Buffer.from(
                "\n\n仍有后台程序占用这次命令的输出，它之后的输出不会显示在这次结果里；如果它继续往这里写输出，会被系统结束。需要长期运行的程序，请把输出重定向到文件，例如 `npm run dev > dev.log 2>&1 &`。\n",
              ),
            );
          } catch {
            throw new Error("PI_COMMAND_OUTPUT_REJECTED");
          }
        }
        if (failure) throw failure;
        return { exitCode };
      } finally {
        clearTimeout(timer);
        command.signal?.removeEventListener("abort", abort);
        child.stdout.off("data", data);
        child.stderr.off("data", data);
      }
    },
  };
}
