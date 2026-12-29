import path from "node:path";
import type {
  PayloadProtectorPort,
  PayloadStorePort,
  ThreadArtifact,
  ThreadArtifactScope,
  ThreadArtifactStorePort,
} from "@himawari-agent/application";
import { COMPUTER_HOME, COMPUTER_WORKSPACE } from "@himawari-agent/runtime-sandbox/computers";
import {
  MAIL_ATTACHMENT_TOTAL_BYTES,
  type MailAttachmentFiles,
  type MailAttachmentResolution,
} from "./production-mail-send.js";
import { classifyThreadArtifact } from "./production-thread-artifacts.js";

const FOUND_AT_ONCE = 200;

export interface ProductionMailAttachmentFilesOptions {
  readonly ownerId: ThreadArtifactScope["ownerId"];
  readonly agentId: ThreadArtifactScope["agentId"];
  readonly artifacts: Pick<ThreadArtifactStorePort, "latest" | "list">;
  readonly payloads: Pick<PayloadStorePort, "get">;
  readonly protector: Pick<PayloadProtectorPort, "unprotect">;
  readonly trialFile: (runId: string, path: string, maxBytes: number) => Promise<Uint8Array | null>;
}

type AttachmentSource =
  | { readonly path: string; readonly bytes: Uint8Array }
  | { readonly path: string; readonly artifact: ThreadArtifact };

function recordedPath(given: string): string | null {
  const absolute = path.posix.resolve(
    COMPUTER_WORKSPACE,
    given.replace(/^~(?=\/)/u, COMPUTER_HOME),
  );
  if (absolute.startsWith(`${COMPUTER_WORKSPACE}/`))
    return absolute.slice(COMPUTER_WORKSPACE.length + 1);
  return absolute.startsWith(`${COMPUTER_HOME}/`)
    ? `~/${absolute.slice(COMPUTER_HOME.length + 1)}`
    : null;
}

export function productionMailAttachmentFiles(
  options: ProductionMailAttachmentFilesOptions,
): MailAttachmentFiles {
  const { ownerId, agentId } = options;
  const madeElsewhere = async (wanted: string): Promise<ThreadArtifact | null> => {
    let before: string | null = null;
    do {
      const page = await options.artifacts.list({
        ownerId,
        agentId,
        threadId: null,
        kind: null,
        latestOnly: true,
        search: wanted,
        before,
        limit: FOUND_AT_ONCE,
      });
      const match = page.items.find((item) => item.path === wanted);
      if (match) return match;
      before = page.nextCursor;
    } while (before !== null);
    return null;
  };
  const find = async (
    runId: string,
    threadId: string | null,
    given: string,
  ): Promise<AttachmentSource | null> => {
    const wanted = recordedPath(given);
    if (wanted === null) return null;
    const bytes = await options.trialFile(runId, wanted, MAIL_ATTACHMENT_TOTAL_BYTES);
    if (bytes) return { path: wanted, bytes };
    const own =
      threadId === null
        ? null
        : await options.artifacts.latest({ ownerId, agentId, threadId, path: wanted });
    const artifact = own ?? (await madeElsewhere(wanted));
    return artifact && artifact.deletedAt === null && artifact.copyRef !== null
      ? { path: wanted, artifact }
      : null;
  };
  return {
    async resolve({ runId, threadId, paths }): Promise<MailAttachmentResolution> {
      const missing: string[] = [];
      const found: AttachmentSource[] = [];
      for (const given of paths) {
        const source = await find(runId, threadId, given);
        if (source) found.push(source);
        else missing.push(given);
      }
      if (missing.length > 0) return { kind: "not_found", paths: missing };
      const total = found.reduce(
        (sum, source) =>
          sum + ("bytes" in source ? source.bytes.byteLength : source.artifact.sizeBytes),
        0,
      );
      if (total > MAIL_ATTACHMENT_TOTAL_BYTES)
        return { kind: "too_large", maximumBytes: MAIL_ATTACHMENT_TOTAL_BYTES };
      const files = [];
      for (const source of found) {
        const name = path.posix.basename(source.path);
        if ("bytes" in source) {
          const { mediaType } = classifyThreadArtifact(source.path);
          files.push({ name, mediaType, bytes: source.bytes });
          continue;
        }
        const payload = await options.payloads.get(source.artifact.copyRef as never);
        if (!payload) return { kind: "not_found", paths: [source.path] };
        const bytes = await options.protector.unprotect({ ownerId, agentId, payload });
        files.push({ name, mediaType: source.artifact.mediaType, bytes });
      }
      return { kind: "files", files };
    },
  };
}
