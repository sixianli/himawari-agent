import path from "node:path";
import type { HostDirectoryGrant } from "@himawari-agent/application";
import { MAIL_FILE_NOT_PLACED, renderPrompt } from "@himawari-agent/prompt-catalog";
import { chatFileName, formatFileSize, renderChatFileCard } from "./production-chat-files.js";
import type { ProductionComputerTools } from "./production-computer-tools.js";

const PLACE_DEADLINE_MS = 20_000;

export interface OwnMailAttachment {
  readonly key: string;
  readonly name: string;
  readonly bytes: Uint8Array;
}

export type OwnMailFilePlacer = (files: readonly OwnMailAttachment[]) => Promise<readonly string[]>;

export interface OwnMailFilePlacerOptions {
  readonly ownerId: string;
  readonly computer: Pick<ProductionComputerTools, "placeFile"> | undefined;
  readonly grant: () => Promise<HostDirectoryGrant | null>;
  readonly inlineTokens: number;
  readonly now: () => Date;
  readonly onFailure?: (error: unknown) => void;
}

function failureCode(error: unknown): string {
  const code = (error as { readonly code?: unknown } | null)?.code;
  return typeof code === "string" ? code : "COMPUTER_UNAVAILABLE";
}

export function ownMailFilePlacer(options: OwnMailFilePlacerOptions): OwnMailFilePlacer {
  const place = async (file: OwnMailAttachment, inlineTokens: number, deadlineAt: string) => {
    const notPlaced = (reason: string) =>
      renderPrompt(MAIL_FILE_NOT_PLACED, { size: formatFileSize(file.bytes.byteLength), reason });
    if (!options.computer?.placeFile) return notPlaced("COMPUTER_NOT_CONFIGURED");
    const grant = await options.grant();
    if (!grant) return notPlaced("WORKSPACE_GRANT_UNAVAILABLE");
    try {
      const placed = await options.computer.placeFile({
        ownerId: options.ownerId,
        grant,
        uploadId: "mail",
        directory: path.posix.join("mail", file.key),
        name: chatFileName(file.name),
        source: file.bytes,
        inlineTokens,
        deadlineAt,
        reuse: true,
      });
      return renderChatFileCard({ grant, bytes: file.bytes.byteLength, placed });
    } catch (error) {
      options.onFailure?.(error);
      return notPlaced(failureCode(error));
    }
  };
  return async (files) => {
    const deadlineAt = new Date(options.now().getTime() + PLACE_DEADLINE_MS).toISOString();
    const share = Math.floor(options.inlineTokens / Math.max(1, files.length));
    const cards: string[] = [];
    for (const file of files) cards.push(await place(file, share, deadlineAt));
    return cards;
  };
}
