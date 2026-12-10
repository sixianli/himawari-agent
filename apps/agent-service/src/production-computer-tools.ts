import { realpathSync } from "node:fs";
import path from "node:path";
import {
  type ClockPort,
  HOST_READ_ONLY_ERROR_CODES,
  type HostDirectoryGrant,
  HostReadOnlyError,
  type HostReadOnlyPort,
  type ProductConfiguration,
} from "@himawari-agent/application";
import {
  PI_CONTAINER_RUNNER_PATH,
  piContainerRunnerInputSchema,
} from "@himawari-agent/execution-contracts";
import { CapabilityDeploymentSnapshotLoader } from "@himawari-agent/platform-node";
import {
  COMPUTER_HOME,
  COMPUTER_RUNTIME,
  COMPUTER_WORKSPACE,
  UserComputerClient,
  UserComputerError,
  type UserComputers,
  type UserComputerWorkspaces,
} from "@himawari-agent/runtime-sandbox/computers";

export const COMPUTER_TOOLS = ["read", "write", "edit", "bash", "find", "grep", "ls"] as const;
export type ComputerToolName = (typeof COMPUTER_TOOLS)[number];

export function isComputerTool(tool: string): tool is ComputerToolName {
  return (COMPUTER_TOOLS as readonly string[]).includes(tool);
}

export interface ProductionComputerToolInput {
  readonly ownerId: string;
  readonly tool: ComputerToolName;
  readonly toolCallId: string;
  readonly hostId: string;
  readonly grant: HostDirectoryGrant;
  readonly parameters: Readonly<Record<string, unknown>>;
  readonly relativePath: string | null;
  readonly maximumOutputBytes: number;
  readonly deadlineAt: string;
  readonly signal?: AbortSignal;
}

export interface ProductionComputerToolResult {
  readonly modelContent: string;
  readonly isError: boolean;
  readonly errorCode: string | null;
}

export interface ProductionComputerTools {
  execute(input: ProductionComputerToolInput): Promise<ProductionComputerToolResult>;
  computerPath?(hostPath: string): string | null;
  readonly files?: ProductionComputerFiles;
}

export interface ProductionComputerChangedFile {
  readonly path: string;
  readonly sizeBytes: number;
}

export interface ProductionComputerFiles {
  changedSince(input: {
    readonly ownerId: string;
    readonly sinceEpochSeconds: number;
    readonly deadlineAt: string;
    readonly limit: number;
  }): Promise<readonly ProductionComputerChangedFile[]>;
  reader(ownerId: string, deadlineAt: string): Pick<HostReadOnlyPort, "readFile" | "inspectEntry">;
}

const CHANGED_FILE_PRUNE = [
  ".git",
  "node_modules",
  "__pycache__",
  ".cache",
  ".venv",
  ".pytest_cache",
  ".mypy_cache",
  ".next",
  ".turbo",
] as const;
const CHANGED_FILE_LISTING_BYTES = 256 * 1024;

const RESERVED_ROOTS = [COMPUTER_HOME, COMPUTER_RUNTIME, "/proc", "/sys", "/dev"];

export function computerAliasPath(displayPath: string): string | null {
  const normalized = displayPath.replace(/\/+$/, "");
  if (!normalized.startsWith("/") || normalized.split("/").length < 3) return null;
  if (normalized.split("/").some((part) => part === "." || part === "..")) return null;
  if (RESERVED_ROOTS.some((root) => normalized === root || normalized.startsWith(`${root}/`)))
    return null;
  return normalized;
}

function computerFailure(error: unknown): ProductionComputerToolResult {
  if (error instanceof UserComputerError)
    return {
      modelContent: `工具没有在你的电脑里执行：${error.code}${error.detail ? `（${error.detail}）` : ""}`,
      isError: true,
      errorCode: error.code,
    };
  return {
    modelContent: "工具没有在你的电脑里执行：COMPUTER_UNAVAILABLE",
    isError: true,
    errorCode: "COMPUTER_UNAVAILABLE",
  };
}

export function createProductionComputerFiles(options: {
  readonly computers: UserComputers;
}): ProductionComputerFiles {
  const run = (
    ownerId: string,
    deadlineAt: string,
    argv: readonly string[],
    maxOutputBytes: number,
  ) =>
    options.computers.exec({
      ownerId,
      argv,
      cwd: COMPUTER_WORKSPACE,
      allowedDomains: [],
      deadlineAt,
      maxOutputBytes,
    });
  return {
    async changedSince(input) {
      const prune = CHANGED_FILE_PRUNE.flatMap((name, index) =>
        index === 0 ? ["-name", name] : ["-o", "-name", name],
      );
      const executed = await run(
        input.ownerId,
        input.deadlineAt,
        [
          "find",
          ".",
          "(",
          ...prune,
          ")",
          "-prune",
          "-o",
          "-type",
          "f",
          "-newermt",
          `@${Math.max(0, Math.floor(input.sinceEpochSeconds))}`,
          "-printf",
          "%s\\t%P\\0",
        ],
        CHANGED_FILE_LISTING_BYTES,
      );
      if (executed.exitCode !== 0) return [];
      const found: ProductionComputerChangedFile[] = [];
      for (const entry of new TextDecoder().decode(executed.stdout).split("\0")) {
        const tab = entry.indexOf("\t");
        if (tab < 1) continue;
        const sizeBytes = Number(entry.slice(0, tab));
        const path = entry.slice(tab + 1);
        if (!Number.isSafeInteger(sizeBytes) || path === "") continue;
        found.push({ path, sizeBytes });
        if (found.length >= input.limit) break;
      }
      return found;
    },
    reader(ownerId, deadlineAt) {
      return {
        async readFile({ relativePath, maximumBytes }) {
          const executed = await run(
            ownerId,
            deadlineAt,
            ["cat", "--", relativePath],
            maximumBytes + 1,
          );
          if (executed.truncated || executed.stdout.byteLength > maximumBytes)
            throw new HostReadOnlyError(HOST_READ_ONLY_ERROR_CODES.LENGTH_EXCEEDED);
          if (executed.exitCode !== 0)
            throw new HostReadOnlyError(HOST_READ_ONLY_ERROR_CODES.TARGET_MISSING);
          return executed.stdout;
        },
        async inspectEntry({ relativePath }) {
          const executed = await run(
            ownerId,
            deadlineAt,
            [
              "sh",
              "-c",
              'if [ -d "$1" ]; then echo directory; elif [ -f "$1" ]; then echo file; elif [ -e "$1" ]; then echo other; fi',
              "himawari-inspect",
              relativePath,
            ],
            64,
          );
          const kind = new TextDecoder().decode(executed.stdout).trim();
          return kind === "directory" || kind === "file" || kind === "other" ? kind : null;
        },
      };
    },
  };
}

export function computerRuntimePath(runtimeRoot: string, hostPath: string): string | null {
  const root = path.resolve(runtimeRoot);
  const target = path.resolve(hostPath);
  const relative = path.relative(root, target);
  if (relative === "") return COMPUTER_RUNTIME;
  if (relative.startsWith("..") || path.isAbsolute(relative)) return null;
  return path.posix.join(COMPUTER_RUNTIME, ...relative.split(path.sep));
}

export function createProductionComputerTools(options: {
  readonly computers: UserComputers & UserComputerWorkspaces;
  readonly runtimeRoot: () => string;
  readonly networkDomains: (tool: ComputerToolName) => readonly string[];
}): ProductionComputerTools {
  const files = createProductionComputerFiles({ computers: options.computers });
  const seeded = new Map<string, Promise<void>>();
  const seed = (ownerId: string, grant: HostDirectoryGrant) => {
    const key = `${ownerId}\0${grant.id}`;
    let pending = seeded.get(key);
    if (!pending) {
      pending = options.computers
        .seedWorkspace({ ownerId, source: grant.displayPath })
        .then(() => undefined);
      pending.catch(() => seeded.delete(key));
      seeded.set(key, pending);
    }
    return pending;
  };
  return {
    files,
    computerPath(hostPath) {
      const root = options.runtimeRoot();
      let resolved = root;
      try {
        resolved = realpathSync(root);
      } catch {
        resolved = root;
      }
      return computerRuntimePath(resolved, hostPath);
    },
    async execute(input) {
      try {
        await seed(input.ownerId, input.grant);
      } catch (error) {
        return computerFailure(error);
      }
      const parameters =
        input.relativePath === null
          ? input.parameters
          : { ...input.parameters, path: input.relativePath === "" ? "." : input.relativePath };
      const runnerInput = piContainerRunnerInputSchema.parse({
        schemaVersion: "pi-container-runner.v1",
        tool: input.tool,
        toolCallId: input.toolCallId,
        hostId: input.hostId,
        canonicalRootId: input.grant.canonicalRootId,
        workspace: COMPUTER_WORKSPACE,
        grantRef: input.grant.id,
        grantRevision: input.grant.revision,
        authorizationRef: input.grant.authorizationRef,
        access: input.grant.operations.some((operation) => operation !== "read") ? "write" : "read",
        expiresAt: input.deadlineAt,
        maxOutputBytes: input.maximumOutputBytes,
        parametersJson: JSON.stringify(parameters),
      });
      const alias = computerAliasPath(input.grant.displayPath);
      const argv = alias
        ? [
            "sh",
            "-c",
            'mkdir -p "$(dirname "$1")" 2>/dev/null && ln -sfn "$2" "$1" 2>/dev/null; shift 2; exec node "$@"',
            "himawari-tool",
            alias,
            COMPUTER_WORKSPACE,
            PI_CONTAINER_RUNNER_PATH,
            JSON.stringify(runnerInput),
          ]
        : ["node", PI_CONTAINER_RUNNER_PATH, JSON.stringify(runnerInput)];
      let executed: Awaited<ReturnType<UserComputers["exec"]>>;
      try {
        executed = await options.computers.exec({
          ownerId: input.ownerId,
          argv,
          cwd: COMPUTER_WORKSPACE,
          allowedDomains: options.networkDomains(input.tool),
          deadlineAt: input.deadlineAt,
          maxOutputBytes: input.maximumOutputBytes,
          runtime: options.runtimeRoot(),
          ...(input.signal ? { signal: input.signal } : {}),
        });
      } catch (error) {
        return computerFailure(error);
      }
      const output = new TextDecoder().decode(executed.stdout);
      if (executed.truncated)
        return {
          modelContent: "PI_RESULT_OUTPUT_LIMIT",
          isError: true,
          errorCode: "PI_RESULT_OUTPUT_LIMIT",
        };
      let parsed: { readonly isError?: unknown } | null = null;
      try {
        parsed = JSON.parse(output) as { readonly isError?: unknown };
      } catch {
        parsed = null;
      }
      if (!parsed || typeof parsed.isError !== "boolean")
        return {
          modelContent: "工具在你的电脑里没有返回结果：PI_RUNNER_EXECUTION_FAILED",
          isError: true,
          errorCode: "PI_RUNNER_EXECUTION_FAILED",
        };
      return {
        modelContent: output,
        isError: parsed.isError,
        errorCode: parsed.isError ? "COMPUTER_TOOL_FAILED" : null,
      };
    },
  };
}

export async function createConfiguredComputerTools(
  configuration: Pick<ProductConfiguration, "capabilityDeployment" | "runPolicy">,
  clock: ClockPort,
): Promise<ProductionComputerTools | undefined> {
  const computers = configuration.runPolicy?.userComputers;
  const coding = configuration.runPolicy?.coding;
  if (!computers || !coding) return undefined;
  if (!configuration.capabilityDeployment) throw new Error("COMPUTER_RUNTIME_UNAVAILABLE");
  const loaded = await new CapabilityDeploymentSnapshotLoader({
    ...configuration.capabilityDeployment,
    now: () => clock.now(),
  }).load();
  const entry = loaded.snapshot.capabilities.find(
    (candidate) =>
      candidate.binding.kind === "sandbox" &&
      candidate.manifest.ref === coding.capabilityRef &&
      candidate.manifest.version === coding.capabilityVersion,
  );
  if (!entry || entry.binding.kind !== "sandbox") throw new Error("COMPUTER_RUNTIME_UNAVAILABLE");
  const binding = entry.binding.value;
  const network = new Map(
    (binding.operationBindings ?? []).map((item) => [item.operation, item.network]),
  );
  return createProductionComputerTools({
    computers: new UserComputerClient(computers.socketPath),
    runtimeRoot: () => binding.runtimeRoot,
    networkDomains: (tool) =>
      network.get(tool) === "grant_targets" ? [...binding.allowedDomains] : [],
  });
}
