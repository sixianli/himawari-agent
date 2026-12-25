import { createHash } from "node:crypto";
import path from "node:path";
import type {
  AgentId,
  OwnerId,
  PayloadProtectorPort,
  PayloadStorePort,
  RuntimeToolInvocation,
} from "@himawari-agent/application";
import type { ProductionBrowserFiles } from "./production-browser-files.js";
import type { OnlineWorkspace } from "./production-online-work.js";

export const ONLINE_FILES_CALL = "online-computer";
const PLACE_MS = 30 * 60_000;
const PREVIEW_TOKENS = 1;

export function onlineWorkspace(options: {
  readonly files: Pick<ProductionBrowserFiles, "bring">;
  readonly scope: { readonly ownerId: OwnerId; readonly agentId: AgentId };
  readonly payloads: PayloadStorePort;
  readonly protector: PayloadProtectorPort;
  readonly now: () => string;
}): OnlineWorkspace {
  const { files, scope, payloads, protector, now } = options;
  return {
    async place({ runId, threadId, from, sizeBytes, source }) {
      const { grant, placed } = await files.bring({
        runId: runId as RuntimeToolInvocation["runId"],
        threadId,
        toolCallId: `${ONLINE_FILES_CALL}:${from}`,
        deadlineAt: new Date(Date.parse(now()) + PLACE_MS).toISOString(),
        dataClassification: "private",
        name: path.posix.basename(from),
        version: JSON.stringify([from, sizeBytes]),
        source,
        inlineTokens: PREVIEW_TOKENS,
        saveCopy: async (key, bytes, mediaType) => {
          const ref = `online-copy:${createHash("sha256")
            .update(JSON.stringify([runId, key]))
            .digest("hex")
            .slice(0, 32)}`;
          if (!(await payloads.get(ref)))
            await payloads.put(
              await protector.protect({
                ...scope,
                ref,
                contentType: mediaType,
                dataClassification: "private",
                plaintext: bytes,
                createdAt: now(),
              }),
            );
          return { ref };
        },
      });
      return path.posix.join(grant.displayPath, placed.path);
    },
  };
}
