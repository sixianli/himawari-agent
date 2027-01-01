import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { open } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  type ComputerFileRemoval,
  HOST_READ_ONLY_ERROR_CODES,
  type HostDirectoryGrant,
  HostReadOnlyError,
  type HostReadOnlyPort,
  type ProductConfiguration,
  type RuntimeProjectionImage,
  resolveHostFileReadPath,
} from "@himawari-agent/application";
import type { ToolFailureCode } from "@himawari-agent/application/tool-failures";
import {
  PI_COMPUTER_SCRATCH,
  PI_CONTAINER_RUNNER_INPUT_VARIABLE,
  PI_CONTAINER_RUNNER_PATH,
  piContainerRunnerInputSchema,
} from "@himawari-agent/execution-contracts";
import {
  COMPUTER_HOME,
  COMPUTER_RUNTIME,
  COMPUTER_WORKSPACE,
  isTrialDraft,
  UserComputerClient,
  type UserComputerCommands,
  type UserComputerDraftApplyResult,
  type UserComputerDraftHold,
  type UserComputerDraftNewsItem,
  type UserComputerDraftSettleResult,
  type UserComputerDrafts,
  UserComputerError,
  type UserComputerExecResult,
  type UserComputerRoom,
  type UserComputers,
  type UserComputerTrialDraftChanges,
  type UserComputerTrialDrafts,
  type UserComputerWorkspaces,
} from "@himawari-agent/runtime-sandbox/computers";
import type { ComputerCommands } from "./computer-commands.js";
import { createDataPackComputer, type DataPackComputer } from "./data-pack/pack-computer.js";
import { COMPUTER_LOOK_SCRIPT } from "./production-computer-look-script.js";
import { COMPUTER_PLACE_FILE_SCRIPT } from "./production-computer-place-script.js";
import {
  COMPUTER_CHECK_SCRIPTS_SCRIPT,
  COMPUTER_PLACE_SKILL_SCRIPT,
  COMPUTER_SKILLS_DIRECTORY,
} from "./production-computer-skill-script.js";
import { COMPUTER_TRASH_SCRIPT } from "./production-computer-trash-script.js";
import { createLockedFiles, type ProductionLockedFiles } from "./production-locked-files.js";
import {
  THREAD_ARTIFACT_COPY_LIMIT_BYTES,
  THREAD_ARTIFACT_SKIPPED_DIRECTORIES,
} from "./production-thread-artifacts.js";

export const COMPUTER_TOOLS = ["read", "write", "edit", "bash", "find", "grep", "ls"] as const;
export type ComputerToolName = (typeof COMPUTER_TOOLS)[number];

export function computerWorkspaceTarget(target: string): string {
  if (target === COMPUTER_WORKSPACE || target === `${COMPUTER_WORKSPACE}/`) return ".";
  return target.startsWith(`${COMPUTER_WORKSPACE}/`)
    ? target.slice(COMPUTER_WORKSPACE.length + 1)
    : target;
}

export type ComputerRoot = "workspace" | "scratch";

const COMPUTER_ROOTS: Readonly<Record<ComputerRoot, string>> = {
  workspace: COMPUTER_WORKSPACE,
  scratch: PI_COMPUTER_SCRATCH,
};

export interface ComputerFilePlace {
  readonly root: ComputerRoot;
  readonly relativePath: string;
}

export function computerFilePlace(grant: HostDirectoryGrant, requested: string): ComputerFilePlace {
  const written = computerWorkspaceTarget(requested);
  const target = written.replace(/\/+$/, "") || written;
  const granted = grant.displayPath.replace(/\/+$/, "") || "/";
  const within = (directory: string) => target === directory || target.startsWith(`${directory}/`);
  const root = within(PI_COMPUTER_SCRATCH) && !within(granted) ? "scratch" : "workspace";
  const scope = root === "scratch" ? { ...grant, displayPath: PI_COMPUTER_SCRATCH } : grant;
  const top = target === "." || target === (root === "scratch" ? PI_COMPUTER_SCRATCH : granted);
  return { root, relativePath: top ? "" : resolveHostFileReadPath(scope, target) };
}

export function isComputerTool(tool: string): tool is ComputerToolName {
  return (COMPUTER_TOOLS as readonly string[]).includes(tool);
}

export interface ProductionComputerToolInput {
  readonly ownerId: string;
  readonly runId: string;
  readonly tool: ComputerToolName;
  readonly toolCallId: string;
  readonly heard?: readonly string[];
  readonly hostId: string;
  readonly grant: HostDirectoryGrant;
  readonly parameters: Readonly<Record<string, unknown>>;
  readonly root?: ComputerRoot;
  readonly relativePath: string | null;
  readonly maximumOutputBytes: number;
  readonly deadlineAt: string;
  readonly signal?: AbortSignal;
}

export type ProductionComputerAttachInput = Pick<
  ProductionComputerToolInput,
  "ownerId" | "runId" | "toolCallId" | "maximumOutputBytes" | "deadlineAt" | "signal"
>;

export interface ProductionComputerToolResult {
  readonly modelContent: string;
  readonly isError: boolean;
  readonly errorCode: ToolFailureCode | null;
  readonly picture?: true;
  readonly image?: RuntimeProjectionImage;
}

export interface PictureLimits {
  readonly maxWidth: number;
  readonly maxHeight: number;
  readonly maxBytes: number;
  readonly jpegQuality: number;
}

export interface PicturePart {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly turn: number;
}

export interface ProductionComputerLookInput {
  readonly ownerId: string;
  readonly runId: string;
  readonly root?: ComputerRoot;
  readonly relativePath: string;
  readonly limits: PictureLimits;
  readonly part?: PicturePart;
  readonly deadlineAt: string;
  readonly signal?: AbortSignal;
}

export type ProductionComputerLook =
  | {
      readonly mediaType: string;
      readonly data: string;
      readonly width: number;
      readonly height: number;
      readonly shownWidth: number;
      readonly shownHeight: number;
    }
  | {
      readonly problem:
        | "broken"
        | "empty_area"
        | "missing"
        | "not_picture"
        | "outside"
        | "too_many_pixels"
        | "unavailable";
      readonly width?: number;
      readonly height?: number;
    };

export type ComputerPlaceSource = string | Uint8Array | AsyncIterable<Uint8Array>;

export interface ProductionComputerPlaceInput {
  readonly ownerId: string;
  readonly grant: HostDirectoryGrant;
  readonly uploadId: string;
  readonly directory: string;
  readonly name: string;
  readonly source: ComputerPlaceSource;
  readonly draft?: string;
  readonly inlineTokens: number;
  readonly deadlineAt: string;
  readonly reuse?: boolean;
}

export interface ProductionComputerPlacedFile {
  readonly path: string;
  readonly textPath: string | null;
  readonly kind: string;
  readonly encoding: string | null;
  readonly unreadable?: "binary" | "needs_password" | "old_office_format" | "convert_failed";
  readonly detail?: string;
  readonly lines?: number;
  readonly characters?: number;
  readonly tokens?: number;
  readonly head?: string;
  readonly outline?: readonly (readonly [number, string])[];
  readonly omittedHeadings?: number;
  readonly text?: string;
}

export interface ProductionComputerPlaceSkillInput {
  readonly ownerId: string;
  readonly runId: string;
  readonly grant: HostDirectoryGrant;
  readonly name: string;
  readonly digest: string;
  readonly files: readonly { readonly path: string; readonly bytes: Uint8Array }[];
  readonly deadlineAt: string;
}

export interface ProductionScriptProblem {
  readonly path: string;
  readonly problem: string;
}

export interface ProductionComputerTools {
  execute(input: ProductionComputerToolInput): Promise<ProductionComputerToolResult>;
  attach?(input: ProductionComputerAttachInput): Promise<ProductionComputerToolResult | undefined>;
  stopRun?(input: { readonly ownerId: string; readonly runId: string }): Promise<void>;
  placeFile?(input: ProductionComputerPlaceInput): Promise<ProductionComputerPlacedFile>;
  lookAtPicture?(input: ProductionComputerLookInput): Promise<ProductionComputerLook>;
  placeSkill?(input: ProductionComputerPlaceSkillInput): Promise<string>;
  removePlacedFiles?(input: {
    readonly ownerId: string;
    readonly paths: readonly string[];
    readonly deadlineAt: string;
  }): Promise<void>;
  checkScripts?(
    input: Pick<ProductionComputerPlaceSkillInput, "ownerId" | "files" | "deadlineAt">,
  ): Promise<readonly ProductionScriptProblem[]>;
  computerPath?(hostPath: string): string | null;
  commands?(input: {
    readonly ownerId: string;
    readonly candidates: readonly string[];
    readonly deadlineAt: string;
  }): Promise<ComputerCommands>;
  roomForMore?(
    runs: readonly { readonly ownerId: string; readonly runId: string }[],
  ): Promise<number>;
  readonly files?: ProductionComputerFiles;
  dataPack?(ownerId: string): DataPackComputer;
  readonly lockedFiles?: ProductionLockedFiles;
}

export type ProductionDraftSettled = UserComputerDraftSettleResult;

export interface ProductionDraftNews {
  readonly latest: readonly string[];
  readonly waiting: readonly string[];
}

export type ProductionDraftHold = UserComputerDraftHold;

export interface ProductionDraftPath {
  readonly ownerId: string;
  readonly runId: string;
  readonly path: string;
}

export interface ProductionTrialDraft {
  readonly ownerId: string;
  readonly draft: string;
}

export interface ProductionTrialFiles {
  inspect(input: ProductionTrialDraft): Promise<UserComputerTrialDraftChanges>;
  read(
    input: ProductionTrialDraft & { readonly path: string; readonly maxBytes: number },
  ): Promise<Uint8Array | null>;
  put(
    input: ProductionTrialDraft & { readonly path: string; readonly bytes: Uint8Array | null },
  ): Promise<void>;
  drop(input: ProductionTrialDraft): Promise<void>;
}

export type ProductionDraftOf = (runId: string) => Promise<string>;

export interface ProductionComputerFiles {
  readonly trials: ProductionTrialFiles;
  settle(input: {
    readonly ownerId: string;
    readonly runId: string;
    readonly settleId: string;
    readonly hold?: ProductionDraftHold;
  }): Promise<ProductionDraftSettled>;
  close(input: {
    readonly ownerId: string;
    readonly runId: string;
    readonly hold?: ProductionDraftHold;
  }): Promise<ProductionDraftSettled>;
  tell(input: {
    readonly ownerId: string;
    readonly runId: string;
    readonly batch: string;
    readonly settled?: ProductionDraftSettled;
  }): Promise<ProductionDraftNews>;
  heardBefore(runId: string, batch: string): readonly string[];
  apply(input: ProductionDraftPath): Promise<UserComputerDraftApplyResult>;
  drop(input: ProductionDraftPath): Promise<boolean>;
  readChange(
    input: ProductionDraftPath & { readonly maxBytes: number },
  ): Promise<Uint8Array | null>;
  reader(ownerId: string, deadlineAt: string, draft?: string): ProductionComputerFileReader;
  writer(ownerId: string, deadlineAt: string): ProductionComputerFileWriter;
  trash(ownerId: string, deadlineAt: string): ProductionComputerTrash;
}

export interface ProductionComputerTrash {
  hold(key: string, files: readonly ComputerFileRemoval[]): Promise<readonly string[]>;
  putBack(key: string): Promise<void>;
  purge(key: string): Promise<void>;
}

export interface ProductionComputerFileReader {
  readFile(input: {
    readonly relativePath: string;
    readonly maximumBytes: number;
  }): Promise<Uint8Array>;
  inspectEntry: HostReadOnlyPort["inspectEntry"];
}

export interface ProductionComputerFileWriter {
  sha256(relativePath: string): Promise<string | null>;
  write(relativePath: string, bytes: Uint8Array): Promise<void>;
  remove(relativePath: string): Promise<void>;
}

export const DRAFT_REPORTED_CHANGES = 200;
const DRAFT_NEWS_PATHS = 20;
const DRAFT_CLOSE_SETTLE_ID = "run-end";
const WRITE_CHUNK_BYTES = 4 * 1024 * 1024;
const TRIAL_PUT_MS = 120_000;

const draftReport = Object.freeze({
  scope: path.posix.relative(COMPUTER_HOME, COMPUTER_WORKSPACE),
  skipNames: [...THREAD_ARTIFACT_SKIPPED_DIRECTORIES],
  limit: DRAFT_REPORTED_CHANGES,
  hashLimitBytes: THREAD_ARTIFACT_COPY_LIMIT_BYTES,
});

export const DRAFT_RUN_END_CALL = DRAFT_CLOSE_SETTLE_ID;

const TRASH_ROOT = path.posix.join(COMPUTER_HOME, ".himawari", "chat-trash");
const TRASH_OUTPUT_BYTES = 4 * 1024 * 1024;
const PLACE_CHUNK_BYTES = 4 * 1024 * 1024;
const PLACE_CARD_SHARE = 4;
const SKILL_DIGEST_CHARACTERS = 12;
const PLACE_OUTPUT_BYTES_PER_TOKEN = 12;
const PLACE_OUTPUT_OVERHEAD_BYTES = 64 * 1024;

const LOOK_OUTPUT_OVERHEAD_BYTES = 4096;

const COMMANDS_OUTPUT_LIMIT_BYTES = 64 * 1024;
const COMMANDS_PRESENT_SCRIPT =
  'for name in "$@"; do if command -v "$name" >/dev/null 2>&1; then printf "%s\\n" "$name"; fi; done';

const RESERVED_ROOTS = [COMPUTER_HOME, COMPUTER_RUNTIME, "/proc", "/sys", "/dev"];

export function computerAliasPath(displayPath: string): string | null {
  const normalized = displayPath.replace(/\/+$/, "");
  if (!normalized.startsWith("/") || normalized.split("/").length < 3) return null;
  if (normalized.split("/").some((part) => part === "." || part === "..")) return null;
  if (RESERVED_ROOTS.some((root) => normalized === root || normalized.startsWith(`${root}/`)))
    return null;
  return normalized;
}

export class ComputerPlaceError extends Error {
  readonly code = "COMPUTER_PLACE_FAILED";
}

async function* placeChunks(source: ComputerPlaceSource): AsyncGenerator<Uint8Array> {
  if (typeof source !== "string" && !(source instanceof Uint8Array)) {
    yield* source;
    return;
  }
  if (typeof source !== "string") {
    let offset = 0;
    do {
      yield source.subarray(offset, offset + PLACE_CHUNK_BYTES);
      offset += PLACE_CHUNK_BYTES;
    } while (offset < source.byteLength);
    return;
  }
  const handle = await open(source, "r");
  try {
    const buffer = Buffer.alloc(PLACE_CHUNK_BYTES);
    let first = true;
    for (;;) {
      const { bytesRead } = await handle.read(buffer, 0, PLACE_CHUNK_BYTES, null);
      if (bytesRead === 0 && !first) return;
      yield buffer.subarray(0, bytesRead);
      first = false;
      if (bytesRead < PLACE_CHUNK_BYTES) return;
    }
  } finally {
    await handle.close();
  }
}

class ComputerCommandsUnreadable extends Error {
  readonly code = "COMPUTER_COMMANDS_UNREADABLE";
}

function placeFailure(stderr: Uint8Array): ComputerPlaceError {
  return new ComputerPlaceError(new TextDecoder().decode(stderr).trim().slice(-300));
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

const NOTHING_SETTLED: ProductionDraftSettled = Object.freeze({
  changes: Object.freeze([]),
  truncated: false,
  pendingUntil: null,
});

const ownDraft: ProductionDraftOf = async (runId) => runId;

const SIGNALLED_EXIT_CODE = 128;

function isPictureFile(details: unknown): boolean {
  return (details as { readonly picture?: unknown } | null | undefined)?.picture === true;
}

function computerToolResult(executed: UserComputerExecResult): ProductionComputerToolResult {
  const output = new TextDecoder().decode(executed.stdout);
  if (executed.truncated)
    return {
      modelContent: "PI_RESULT_OUTPUT_LIMIT",
      isError: true,
      errorCode: "PI_RESULT_OUTPUT_LIMIT",
    };
  let parsed: { readonly isError?: unknown; readonly details?: unknown } | null = null;
  try {
    parsed = JSON.parse(output) as { readonly isError?: unknown; readonly details?: unknown };
  } catch {
    parsed = null;
  }
  if (!parsed && executed.exitCode > SIGNALLED_EXIT_CODE)
    return {
      modelContent:
        "跑这一步的程序中途被结束了，没有留下结果：PI_RUNNER_ENDED。常见原因是命令里的 pkill 或 kill 把它自己也关掉了。前面的步骤可能已经生效，先看清现状，再决定要不要重做。",
      isError: true,
      errorCode: "PI_RUNNER_ENDED",
    };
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
    ...(!parsed.isError && isPictureFile(parsed.details) ? { picture: true as const } : {}),
  };
}

export function createProductionComputerFiles(options: {
  readonly computers: UserComputers & UserComputerDrafts & UserComputerTrialDrafts;
  readonly draftOf?: ProductionDraftOf;
  readonly runtimeRoot?: () => string;
}): ProductionComputerFiles {
  const draftOf = options.draftOf ?? ownDraft;
  const run = (
    ownerId: string,
    deadlineAt: string,
    argv: readonly string[],
    maxOutputBytes: number,
    stdin?: Uint8Array,
    draft?: string,
  ) =>
    options.computers.exec({
      ownerId,
      ...(draft === undefined ? {} : { draft }),
      argv,
      ...(draft !== undefined && options.runtimeRoot ? { runtime: options.runtimeRoot() } : {}),
      ...(stdin ? { stdin } : {}),
      cwd: COMPUTER_WORKSPACE,
      allowedDomains: [],
      deadlineAt,
      maxOutputBytes,
    });
  const trashed = async (
    ownerId: string,
    deadlineAt: string,
    action: "hold" | "put-back" | "purge",
    key: string,
    files: readonly ComputerFileRemoval[],
  ): Promise<readonly string[]> => {
    const folder = createHash("sha256").update(key).digest("hex").slice(0, 32);
    const executed = await run(
      ownerId,
      deadlineAt,
      [
        "python3",
        "-I",
        "-c",
        COMPUTER_TRASH_SCRIPT,
        action,
        COMPUTER_WORKSPACE,
        path.posix.join(TRASH_ROOT, folder),
      ],
      TRASH_OUTPUT_BYTES,
      Buffer.from(JSON.stringify({ files, generated: THREAD_ARTIFACT_SKIPPED_DIRECTORIES })),
    );
    if (executed.exitCode !== 0 || executed.truncated) throw placeFailure(executed.stderr);
    return (JSON.parse(new TextDecoder().decode(executed.stdout)) as { changed: string[] }).changed;
  };
  const heardByRun = new Map<string, Map<string, string>>();
  const writer = (
    ownerId: string,
    deadlineAt: string,
    draft?: string,
  ): ProductionComputerFileWriter => {
    const checked = async (argv: readonly string[], stdin?: Uint8Array, maxOutputBytes = 4096) => {
      const executed = await run(ownerId, deadlineAt, argv, maxOutputBytes, stdin, draft);
      if (executed.exitCode !== 0)
        throw new ComputerPlaceError(new TextDecoder().decode(executed.stderr).trim().slice(-300));
      return executed;
    };
    return {
      async sha256(relativePath) {
        const executed = await run(
          ownerId,
          deadlineAt,
          ["sh", "-c", 'if [ -f "$1" ]; then sha256sum -- "$1"; fi', "himawari-sha", relativePath],
          512,
        );
        if (executed.exitCode !== 0)
          throw new ComputerPlaceError(new TextDecoder().decode(executed.stderr).trim());
        const digest = new TextDecoder().decode(executed.stdout).trim().split(/\s+/)[0] ?? "";
        return /^[a-f0-9]{64}$/.test(digest) ? digest : null;
      },
      async write(relativePath, bytes) {
        const part = path.posix.join(
          path.posix.dirname(relativePath),
          `.${path.posix.basename(relativePath)}.himawari-restore`,
        );
        for (let offset = 0; offset === 0 || offset < bytes.byteLength; offset += WRITE_CHUNK_BYTES)
          await checked(
            [
              "sh",
              "-c",
              offset === 0 ? 'mkdir -p "$(dirname "$1")" && cat > "$1"' : 'cat >> "$1"',
              "himawari-restore",
              part,
            ],
            bytes.subarray(offset, offset + WRITE_CHUNK_BYTES),
          );
        await checked(["mv", "-f", "--", part, relativePath]);
      },
      async remove(relativePath) {
        await checked(["rm", "-f", "--", relativePath]);
      },
    };
  };
  return {
    trash: (ownerId, deadlineAt) => ({
      hold: (key, files) => trashed(ownerId, deadlineAt, "hold", key, files),
      async putBack(key) {
        await trashed(ownerId, deadlineAt, "put-back", key, []);
      },
      async purge(key) {
        await trashed(ownerId, deadlineAt, "purge", key, []);
      },
    }),
    trials: {
      inspect: (input) => options.computers.inspectTrialDraft({ ...input, report: draftReport }),
      async read(input) {
        const file = await options.computers.readTrialDraftFile({
          ...input,
          scope: draftReport.scope,
        });
        return file.content === null || file.truncated ? null : Buffer.from(file.content, "base64");
      },
      async put({ ownerId, draft, path: target, bytes }) {
        const until = new Date(Date.now() + TRIAL_PUT_MS).toISOString();
        const files = writer(ownerId, until, draft);
        await (bytes === null ? files.remove(target) : files.write(target, bytes));
      },
      async drop(input) {
        await options.computers.dropTrialDraft(input);
      },
    },
    async settle(input) {
      const draft = await draftOf(input.runId);
      if (isTrialDraft(draft)) return NOTHING_SETTLED;
      return options.computers.settleDraft({
        ownerId: input.ownerId,
        draft,
        settleId: input.settleId,
        report: draftReport,
        ...(input.hold ? { hold: input.hold } : {}),
      });
    },
    async close(input) {
      heardByRun.delete(input.runId);
      const draft = await draftOf(input.runId);
      if (isTrialDraft(draft)) return NOTHING_SETTLED;
      return options.computers.closeDraft({
        ownerId: input.ownerId,
        draft,
        settleId: DRAFT_CLOSE_SETTLE_ID,
        report: draftReport,
        ...(input.hold ? { hold: input.hold } : {}),
      });
    },
    async tell({ ownerId, runId, batch, settled }) {
      const heard = heardByRun.get(runId) ?? new Map<string, string>();
      heardByRun.set(runId, heard);
      for (const { newsId } of settled?.changes ?? []) if (newsId) heard.set(newsId, batch);
      const { scope, skipNames } = draftReport;
      const news = await options.computers.readDraftNews({
        ownerId,
        draft: await draftOf(runId),
        report: { scope, skipNames, limit: DRAFT_NEWS_PATHS },
        heard: [...heard.keys()],
      });
      const told = (items: readonly UserComputerDraftNewsItem[]) =>
        items.map(({ path: file, id }) => {
          heard.set(id, batch);
          return file;
        });
      return { latest: told(news.latest), waiting: told(news.waiting) };
    },
    heardBefore: (runId, batch) =>
      [...(heardByRun.get(runId) ?? [])].filter(([, toldIn]) => toldIn !== batch).map(([id]) => id),
    apply: (input) =>
      options.computers.applyDraftChange({
        ownerId: input.ownerId,
        draft: input.runId,
        scope: draftReport.scope,
        path: input.path,
        hashLimitBytes: draftReport.hashLimitBytes,
      }),
    drop: async (input) =>
      (
        await options.computers.dropDraftChange({
          ownerId: input.ownerId,
          draft: input.runId,
          scope: draftReport.scope,
          path: input.path,
        })
      ).dropped,
    async readChange(input) {
      const file = await options.computers.readDraftChange({
        ownerId: input.ownerId,
        draft: input.runId,
        scope: draftReport.scope,
        path: input.path,
        maxBytes: input.maxBytes,
      });
      return file.content === null || file.truncated ? null : Buffer.from(file.content, "base64");
    },
    reader(ownerId, deadlineAt, draft) {
      return {
        async readFile({ relativePath, maximumBytes }) {
          const executed = await run(
            ownerId,
            deadlineAt,
            ["cat", "--", relativePath],
            maximumBytes + 1,
            undefined,
            draft,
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
            undefined,
            draft,
          );
          const kind = new TextDecoder().decode(executed.stdout).trim();
          return kind === "directory" || kind === "file" || kind === "other" ? kind : null;
        },
      };
    },
    writer: (ownerId, deadlineAt) => writer(ownerId, deadlineAt),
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

const SCRIPT_CHECK_OUTPUT_BYTES = 256 * 1024;

function skillFilesInput(files: ProductionComputerPlaceSkillInput["files"]): Uint8Array {
  return new TextEncoder().encode(
    JSON.stringify({
      files: files.map((file) => ({
        path: file.path,
        base64: Buffer.from(file.bytes).toString("base64"),
      })),
    }),
  );
}

export function createProductionComputerTools(options: {
  readonly computers: UserComputers &
    UserComputerWorkspaces &
    UserComputerDrafts &
    UserComputerTrialDrafts &
    Partial<UserComputerCommands & UserComputerRoom>;
  readonly runtimeRoot: () => string;
  readonly draftOf?: ProductionDraftOf;
}): ProductionComputerTools {
  const draftOf = options.draftOf ?? ownDraft;
  const files = createProductionComputerFiles({
    computers: options.computers,
    draftOf,
    runtimeRoot: options.runtimeRoot,
  });
  const { computers } = options;
  const attach = computers.attach?.bind(computers);
  const stopCommand = computers.stopCommand?.bind(computers);
  const roomForMore = computers.roomForMore?.bind(computers);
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
    lockedFiles: createLockedFiles({ computers, workspace: COMPUTER_WORKSPACE, draftOf }),
    dataPack: (ownerId) =>
      createDataPackComputer({
        computers: options.computers,
        ownerId,
        workspace: COMPUTER_WORKSPACE,
        now: Date.now,
      }),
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
    async commands({ ownerId, candidates, deadlineAt }) {
      const executed = await options.computers.exec({
        ownerId,
        argv: ["sh", "-c", COMMANDS_PRESENT_SCRIPT, "himawari-commands", ...candidates],
        allowedDomains: [],
        deadlineAt,
        maxOutputBytes: COMMANDS_OUTPUT_LIMIT_BYTES,
      });
      if (executed.exitCode !== 0 || executed.truncated) throw new ComputerCommandsUnreadable();
      const present = new Set(new TextDecoder().decode(executed.stdout).split("\n"));
      return {
        available: candidates.filter((name) => present.has(name)),
        unavailable: candidates.filter((name) => !present.has(name)),
      };
    },
    async removePlacedFiles(input) {
      const removed = await options.computers.exec({
        ownerId: input.ownerId,
        argv: ["rm", "-f", "--", ...input.paths],
        cwd: COMPUTER_WORKSPACE,
        allowedDomains: [],
        deadlineAt: input.deadlineAt,
        maxOutputBytes: 4096,
      });
      if (removed.exitCode !== 0) throw placeFailure(removed.stderr);
    },
    async placeFile(input) {
      await seed(input.ownerId, input.grant);
      const draft = input.draft === undefined ? undefined : await draftOf(input.draft);
      const part = path.posix.join(input.directory, `.${input.uploadId}.part`);
      const exec = (argv: readonly string[], stdin?: Uint8Array, maxOutputBytes = 4096) =>
        options.computers.exec({
          ownerId: input.ownerId,
          ...(draft ? { draft } : {}),
          argv,
          ...(stdin ? { stdin } : {}),
          cwd: COMPUTER_WORKSPACE,
          allowedDomains: [],
          deadlineAt: input.deadlineAt,
          maxOutputBytes,
        });
      let first = true;
      for await (const chunk of placeChunks(input.source)) {
        const appended = await exec(
          [
            "sh",
            "-c",
            first ? 'mkdir -p "$(dirname "$1")" && cat > "$1"' : 'cat >> "$1"',
            "himawari-place",
            part,
          ],
          chunk,
        );
        if (appended.exitCode !== 0) throw placeFailure(appended.stderr);
        first = false;
      }
      const card = Math.max(1, Math.floor(input.inlineTokens / PLACE_CARD_SHARE));
      const placed = await exec(
        [
          "python3",
          "-I",
          "-c",
          COMPUTER_PLACE_FILE_SCRIPT,
          COMPUTER_WORKSPACE,
          input.directory,
          input.name,
          part,
          String(input.inlineTokens),
          String(card),
          String(card),
          ...(input.reuse ? ["reuse"] : []),
        ],
        undefined,
        (input.inlineTokens + 2 * card) * PLACE_OUTPUT_BYTES_PER_TOKEN +
          PLACE_OUTPUT_OVERHEAD_BYTES,
      );
      if (placed.exitCode !== 0 || placed.truncated) throw placeFailure(placed.stderr);
      return JSON.parse(new TextDecoder().decode(placed.stdout)) as ProductionComputerPlacedFile;
    },
    async lookAtPicture(input) {
      try {
        const looked = await options.computers.exec({
          ownerId: input.ownerId,
          draft: await draftOf(input.runId),
          argv: [
            "python3",
            "-I",
            "-c",
            COMPUTER_LOOK_SCRIPT,
            COMPUTER_ROOTS[input.root ?? "workspace"],
            input.relativePath,
            JSON.stringify({
              limits: input.limits,
              ...(input.part ? { part: input.part } : {}),
            }),
          ],
          cwd: COMPUTER_WORKSPACE,
          allowedDomains: [],
          deadlineAt: input.deadlineAt,
          maxOutputBytes: input.limits.maxBytes + LOOK_OUTPUT_OVERHEAD_BYTES,
          runtime: options.runtimeRoot(),
          ...(input.signal ? { signal: input.signal } : {}),
        });
        if (looked.exitCode > SIGNALLED_EXIT_CODE) return { problem: "too_many_pixels" };
        if (looked.exitCode !== 0 || looked.truncated) return { problem: "broken" };
        return JSON.parse(new TextDecoder().decode(looked.stdout)) as ProductionComputerLook;
      } catch (error) {
        input.signal?.throwIfAborted();
        if (error instanceof UserComputerError) return { problem: "unavailable" };
        throw error;
      }
    },
    async placeSkill(input) {
      await seed(input.ownerId, input.grant);
      const target = path.posix.join(
        COMPUTER_SKILLS_DIRECTORY,
        `${input.name}-${input.digest.slice(0, SKILL_DIGEST_CHARACTERS)}`,
      );
      const placed = await options.computers.exec({
        ownerId: input.ownerId,
        draft: await draftOf(input.runId),
        argv: ["python3", "-I", "-c", COMPUTER_PLACE_SKILL_SCRIPT, target],
        stdin: skillFilesInput(input.files),
        cwd: COMPUTER_WORKSPACE,
        allowedDomains: [],
        deadlineAt: input.deadlineAt,
        maxOutputBytes: 4096,
        runtime: options.runtimeRoot(),
      });
      if (placed.exitCode !== 0) throw placeFailure(placed.stderr);
      return target;
    },
    async checkScripts(input) {
      const checked = await options.computers.exec({
        ownerId: input.ownerId,
        argv: ["python3", "-I", "-c", COMPUTER_CHECK_SCRIPTS_SCRIPT],
        stdin: skillFilesInput(input.files),
        cwd: "/tmp",
        allowedDomains: [],
        deadlineAt: input.deadlineAt,
        maxOutputBytes: SCRIPT_CHECK_OUTPUT_BYTES,
      });
      if (checked.exitCode !== 0 || checked.truncated) throw placeFailure(checked.stderr);
      return JSON.parse(new TextDecoder().decode(checked.stdout)) as ProductionScriptProblem[];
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
        workspace: COMPUTER_ROOTS[input.root ?? "workspace"],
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
          ]
        : ["node", PI_CONTAINER_RUNNER_PATH];
      try {
        const executed = await options.computers.exec({
          ownerId: input.ownerId,
          draft: await draftOf(input.runId),
          ...(input.tool === "bash" ? { keep: input.toolCallId } : {}),
          ...(input.heard?.length ? { draftHeard: input.heard } : {}),
          argv,
          env: { [PI_CONTAINER_RUNNER_INPUT_VARIABLE]: JSON.stringify(runnerInput) },
          cwd: COMPUTER_WORKSPACE,
          allowedDomains: [],
          deadlineAt: input.deadlineAt,
          maxOutputBytes: input.maximumOutputBytes,
          runtime: options.runtimeRoot(),
          ...(input.signal ? { signal: input.signal } : {}),
        });
        return computerToolResult(executed);
      } catch (error) {
        return computerFailure(error);
      }
    },
    ...(attach
      ? {
          attach: async (input: ProductionComputerAttachInput) => {
            try {
              return computerToolResult(
                await attach({
                  ownerId: input.ownerId,
                  draft: await draftOf(input.runId),
                  keep: input.toolCallId,
                  deadlineAt: input.deadlineAt,
                  maxOutputBytes: input.maximumOutputBytes,
                  ...(input.signal ? { signal: input.signal } : {}),
                }),
              );
            } catch (error) {
              if (error instanceof UserComputerError) return undefined;
              throw error;
            }
          },
        }
      : {}),
    ...(stopCommand
      ? {
          stopRun: async ({
            ownerId,
            runId,
          }: {
            readonly ownerId: string;
            readonly runId: string;
          }) => stopCommand({ ownerId, draft: await draftOf(runId) }),
        }
      : {}),
    ...(roomForMore
      ? {
          roomForMore: async (
            runs: readonly { readonly ownerId: string; readonly runId: string }[],
          ) =>
            (
              await roomForMore({
                drafts: await Promise.all(
                  runs.map(async ({ ownerId, runId }) => ({
                    ownerId,
                    draft: await draftOf(runId),
                  })),
                ),
              })
            ).more,
        }
      : {}),
  };
}

export function installedRuntimeRoot(file: string): string | null {
  const parts = path.resolve(file).split(path.sep);
  const index = parts.lastIndexOf("node_modules");
  return index > 0 ? parts.slice(0, index).join(path.sep) || path.sep : null;
}

export function createConfiguredComputerTools(
  configuration: Pick<ProductConfiguration, "runPolicy">,
  options: { readonly draftOf?: ProductionDraftOf; readonly moduleFile?: string } = {},
): ProductionComputerTools | undefined {
  const computers = configuration.runPolicy?.userComputers;
  if (!computers || !configuration.runPolicy?.coding) return undefined;
  const runtimeRoot = installedRuntimeRoot(options.moduleFile ?? fileURLToPath(import.meta.url));
  if (!runtimeRoot) throw new Error("COMPUTER_RUNTIME_UNAVAILABLE");
  return createProductionComputerTools({
    computers: new UserComputerClient(computers.socketPath),
    runtimeRoot: () => runtimeRoot,
    ...(options.draftOf ? { draftOf: options.draftOf } : {}),
  });
}
