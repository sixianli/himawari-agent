import { createHash } from "node:crypto";
import path from "node:path";
import {
  HOST_READ_ONLY_ERROR_CODES,
  type HostDirectoryGrant,
  HostReadOnlyError,
  type OwnerId,
  type RuntimeToolInvocation,
  resolveHostFileReadPath,
} from "@himawari-agent/application";
import type { ToolFailureCode } from "@himawari-agent/application/tool-failures";
import { chatFileName, displayedPath, renderChatFileCard } from "./production-chat-files.js";
import {
  type ComputerPlaceSource,
  computerWorkspaceTarget,
  type ProductionComputerPlacedFile,
  type ProductionComputerTools,
} from "./production-computer-tools.js";
import type { FileChangeRecording, ProductionFileChanges } from "./production-file-changes.js";
import { THREAD_ARTIFACT_COPY_LIMIT_BYTES } from "./production-thread-artifacts.js";

export const BROWSER_DOWNLOADS_DIRECTORY = "downloads";
const RECORD_DEADLINE_MS = 60_000;
const RECORDED_AS = "bash";
const LOOKED_AT = "web";

export class BrowserFileError extends Error {
  readonly code: ToolFailureCode;
  constructor(code: ToolFailureCode) {
    super(code);
    this.code = code;
  }
}

export interface BrowserDownload {
  readonly invocation: RuntimeToolInvocation;
  readonly name: string;
  readonly bytes: Uint8Array;
  readonly saveCopy: FileChangeRecording["saveCopy"];
}

export interface BroughtFile {
  readonly runId: RuntimeToolInvocation["runId"];
  readonly threadId: string;
  readonly toolCallId: string;
  readonly deadlineAt: string;
  readonly dataClassification: RuntimeToolInvocation["dataClassification"];
  readonly name: string;
  readonly version: string;
  readonly source: ComputerPlaceSource;
  readonly inlineTokens: number;
  readonly saveCopy: FileChangeRecording["saveCopy"];
  readonly lookedAtOnly?: true;
}

export interface SavedFile {
  readonly card: string;
  readonly relativePath: string;
  readonly shownPath: string;
}

export interface BrowserUpload {
  readonly name: string;
  readonly bytes: Uint8Array;
}

export interface ProductionBrowserFilesOptions {
  readonly ownerId: OwnerId;
  readonly computer: Pick<ProductionComputerTools, "placeFile" | "files">;
  readonly fileChanges: Pick<ProductionFileChanges, "holdFor" | "remember" | "record">;
  readonly grant: () => Promise<HostDirectoryGrant | null>;
  readonly inlineTokens: (modelRef: string) => Promise<number>;
  readonly now: () => number;
}

export class ProductionBrowserFiles {
  readonly #options: ProductionBrowserFilesOptions;

  constructor(options: ProductionBrowserFilesOptions) {
    this.#options = options;
  }

  async save({ invocation, name, bytes, saveCopy }: BrowserDownload): Promise<SavedFile> {
    const { runId, toolCallId, executionDeadlineAt, dataClassification, context } = invocation;
    if (!context?.threadId || !executionDeadlineAt)
      throw new BrowserFileError("COMPUTER_NOT_CONFIGURED");
    const { grant, placed } = await this.bring({
      runId,
      threadId: context.threadId,
      toolCallId,
      deadlineAt: executionDeadlineAt,
      dataClassification,
      name,
      version: createHash("sha256").update(bytes).digest("hex"),
      source: bytes,
      inlineTokens: await this.#options.inlineTokens(context.modelRef ?? ""),
      saveCopy,
    });
    return {
      card: renderChatFileCard({ grant, bytes: bytes.byteLength, placed }),
      relativePath: placed.path,
      shownPath: displayedPath(grant, placed.path),
    };
  }

  async bring({
    runId,
    threadId,
    toolCallId,
    deadlineAt,
    dataClassification,
    name,
    version,
    source,
    inlineTokens,
    saveCopy,
    lookedAtOnly,
  }: BroughtFile): Promise<{
    readonly grant: HostDirectoryGrant;
    readonly placed: ProductionComputerPlacedFile;
  }> {
    const { ownerId, computer, fileChanges } = this.#options;
    const files = computer.files;
    if (!computer.placeFile || !files) throw new BrowserFileError("COMPUTER_NOT_CONFIGURED");
    const grant = await this.#options.grant();
    if (!grant) throw new BrowserFileError("WORKSPACE_GRANT_UNAVAILABLE");
    const uploadId = createHash("sha256")
      .update(JSON.stringify([runId, toolCallId, name, version]))
      .digest("hex")
      .slice(0, 32);
    const placed = await computer.placeFile({
      ownerId,
      draft: runId,
      grant,
      uploadId,
      directory: BROWSER_DOWNLOADS_DIRECTORY,
      name: chatFileName(name),
      source,
      inlineTokens,
      deadlineAt,
      ...(lookedAtOnly ? { reuse: true } : {}),
    });
    const hold = await fileChanges.holdFor(runId);
    const settled = await files.settle({
      ownerId,
      runId,
      settleId: `${toolCallId}:${uploadId}`,
      ...(hold ? { hold } : {}),
    });
    if (settled.changes.some((change) => change.conflict && change.path === placed.path))
      throw new BrowserFileError("FILE_CHANGED_BY_ANOTHER_TASK");
    fileChanges.remember(runId, {
      threadId,
      grant,
      source: RECORDED_AS,
      saveCopy,
      dataClassification,
    });
    const seen = (change: { readonly path: string }) =>
      lookedAtOnly === true && change.path === placed.path;
    const recordings = [
      { source: RECORDED_AS, changes: settled.changes.filter((change) => !seen(change)) },
      { source: LOOKED_AT, changes: settled.changes.filter(seen) },
    ] as const;
    for (const { source: recordedAs, changes } of recordings)
      if (changes.length > 0)
        await fileChanges.record({
          threadId,
          runId,
          toolCallId,
          source: recordedAs,
          grant,
          settled: { ...settled, changes },
          reader: files.reader(
            ownerId,
            new Date(this.#options.now() + RECORD_DEADLINE_MS).toISOString(),
          ),
          saveCopy,
          files,
        });
    return { grant, placed };
  }

  async read(invocation: RuntimeToolInvocation, file: string): Promise<BrowserUpload> {
    const { ownerId, computer } = this.#options;
    const { runId, executionDeadlineAt } = invocation;
    if (!computer.files || !executionDeadlineAt)
      throw new BrowserFileError("COMPUTER_NOT_CONFIGURED");
    const grant = await this.#options.grant();
    if (!grant) throw new BrowserFileError("WORKSPACE_GRANT_UNAVAILABLE");
    let relativePath: string;
    try {
      relativePath = resolveHostFileReadPath(grant, computerWorkspaceTarget(file));
    } catch {
      throw new BrowserFileError("FILE_OUTSIDE_WORKSPACE");
    }
    try {
      const bytes = await computer.files
        .reader(ownerId, executionDeadlineAt, runId)
        .readFile({ relativePath, maximumBytes: THREAD_ARTIFACT_COPY_LIMIT_BYTES });
      return { name: path.posix.basename(relativePath), bytes };
    } catch (error) {
      if (error instanceof HostReadOnlyError)
        throw new BrowserFileError(
          error.code === HOST_READ_ONLY_ERROR_CODES.LENGTH_EXCEEDED
            ? "FILE_TOO_LARGE"
            : "FILE_NOT_FOUND",
        );
      throw error;
    }
  }
}
