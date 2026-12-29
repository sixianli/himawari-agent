import type { ThreadSoulNoticesPort } from "@himawari-agent/application";
import type { MessageSoulNoticeV3 } from "@himawari-agent/gateway-contracts";
import { answersOfRuns } from "./production-memory-notices.js";
import type { ProductionSoulBook } from "./production-soul-book.js";
import type { ProductionSoulWriter } from "./production-soul-writer.js";

export function soulNoticesReader(
  book: Pick<ProductionSoulBook, "scope" | "versions">,
  writer: Pick<ProductionSoulWriter, "changesIn">,
): ThreadSoulNoticesPort {
  return {
    async notices({ ownerId, agentId, messages }) {
      const answers = answersOfRuns(messages);
      if (answers.size === 0 || ownerId !== book.scope.ownerId || agentId !== book.scope.agentId)
        return new Map();
      const versions = await book.versions();
      const notices = new Map<string, MessageSoulNoticeV3[]>();
      for (const version of [...versions].reverse()) {
        const answer = version.runId === null ? undefined : answers.get(version.runId);
        if (version.source !== "chat" || !answer) continue;
        notices.set(answer, [
          ...(notices.get(answer) ?? []),
          {
            version: version.version,
            current: version.version === versions[0]?.version,
            changes: (await writer.changesIn(version)).map(({ before, after }) => ({
              before,
              after,
            })),
          },
        ]);
      }
      return notices;
    },
  };
}
