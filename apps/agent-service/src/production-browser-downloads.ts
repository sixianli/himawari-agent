import { createHash } from "node:crypto";
import type {
  HostDirectoryGrant,
  OwnerId,
  RuntimeToolInvocation,
} from "@himawari-agent/application";
import { chatFileName, renderChatFileCard } from "./production-chat-files.js";
import type { ProductionComputerTools } from "./production-computer-tools.js";
import type { FileChangeRecording, ProductionFileChanges } from "./production-file-changes.js";

export const BROWSER_DOWNLOADS_DIRECTORY = "downloads";
const RECORD_DEADLINE_MS = 60_000;

export class BrowserDownloadError extends Error {
  readonly code: string;
  constructor(code: string) {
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

export interface ProductionBrowserDownloadsOptions {
  readonly ownerId: OwnerId;
  readonly computer: Pick<ProductionComputerTools, "placeFile" | "files">;
  readonly fileChanges: Pick<ProductionFileChanges, "holdFor" | "remember" | "record">;
  readonly grant: () => Promise<HostDirectoryGrant | null>;
  readonly inlineTokens: (modelRef: string) => Promise<number>;
  readonly now: () => number;
}

export class ProductionBrowserDownloads {
  readonly #options: ProductionBrowserDownloadsOptions;

  constructor(options: ProductionBrowserDownloadsOptions) {
    this.#options = options;
  }

  async save({ invocation, name, bytes, saveCopy }: BrowserDownload): Promise<string> {
    const { ownerId, computer, fileChanges } = this.#options;
    const { runId, toolCallId, executionDeadlineAt } = invocation;
    const threadId = invocation.context?.threadId;
    const files = computer.files;
    if (!computer.placeFile || !files || !threadId || !executionDeadlineAt)
      throw new BrowserDownloadError("COMPUTER_NOT_CONFIGURED");
    const grant = await this.#options.grant();
    if (!grant) throw new BrowserDownloadError("WORKSPACE_GRANT_UNAVAILABLE");
    const uploadId = createHash("sha256")
      .update(JSON.stringify([runId, toolCallId, name]))
      .update(bytes)
      .digest("hex")
      .slice(0, 32);
    const placed = await computer.placeFile({
      ownerId,
      draft: runId,
      grant,
      uploadId,
      directory: BROWSER_DOWNLOADS_DIRECTORY,
      name: chatFileName(name),
      source: bytes,
      inlineTokens: await this.#options.inlineTokens(invocation.context?.modelRef ?? ""),
      deadlineAt: executionDeadlineAt,
    });
    const hold = await fileChanges.holdFor(runId);
    const settled = await files.settle({
      ownerId,
      runId,
      settleId: `${toolCallId}:${uploadId}`,
      ...(hold ? { hold } : {}),
    });
    const source = "bash";
    fileChanges.remember(runId, {
      threadId,
      grant,
      source,
      saveCopy,
      dataClassification: invocation.dataClassification,
    });
    await fileChanges.record({
      threadId,
      runId,
      toolCallId,
      source,
      grant,
      settled,
      reader: files.reader(
        ownerId,
        new Date(this.#options.now() + RECORD_DEADLINE_MS).toISOString(),
      ),
      saveCopy,
      files,
    });
    return renderChatFileCard({ grant, bytes: bytes.byteLength, placed });
  }
}
