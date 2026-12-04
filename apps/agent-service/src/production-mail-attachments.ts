import {
  type PayloadProtectorPort,
  type PayloadStorePort,
  type ThreadArtifactScope,
  type ThreadArtifactStorePort,
} from "@himawari-agent/application";
import {
  MAIL_ATTACHMENT_TOTAL_BYTES,
  type MailAttachmentFiles,
  type MailAttachmentResolution,
} from "./production-mail-send.js";

export interface ProductionMailAttachmentFilesOptions {
  readonly ownerId: ThreadArtifactScope["ownerId"];
  readonly agentId: ThreadArtifactScope["agentId"];
  readonly artifacts: Pick<ThreadArtifactStorePort, "latest">;
  readonly payloads: Pick<PayloadStorePort, "get">;
  readonly protector: Pick<PayloadProtectorPort, "unprotect">;
}

function baseName(path: string): string {
  const parts = path.split("/").filter((part) => part.length > 0);
  return parts[parts.length - 1] ?? path;
}

export function productionMailAttachmentFiles(
  options: ProductionMailAttachmentFilesOptions,
): MailAttachmentFiles {
  return {
    async resolve({ threadId, paths }): Promise<MailAttachmentResolution> {
      if (threadId === null) return { kind: "not_found", paths };
      const missing: string[] = [];
      const found: {
        readonly path: string;
        readonly artifact: NonNullable<Awaited<ReturnType<ThreadArtifactStorePort["latest"]>>>;
      }[] = [];
      for (const path of paths) {
        const artifact = await options.artifacts.latest({
          ownerId: options.ownerId,
          agentId: options.agentId,
          threadId,
          path,
        });
        if (!artifact || artifact.deletedAt !== null || artifact.copyRef === null)
          missing.push(path);
        else found.push({ path, artifact });
      }
      if (missing.length > 0) return { kind: "not_found", paths: missing };
      const total = found.reduce((sum, { artifact }) => sum + artifact.sizeBytes, 0);
      if (total > MAIL_ATTACHMENT_TOTAL_BYTES)
        return { kind: "too_large", maximumBytes: MAIL_ATTACHMENT_TOTAL_BYTES };
      const files = [];
      for (const { path, artifact } of found) {
        const payload = await options.payloads.get(artifact.copyRef as never);
        if (!payload) return { kind: "not_found", paths: [path] };
        const bytes = await options.protector.unprotect({
          ownerId: options.ownerId,
          agentId: options.agentId,
          payload,
        });
        files.push({ name: baseName(path), mediaType: artifact.mediaType, bytes });
      }
      return { kind: "files", files };
    },
  };
}
