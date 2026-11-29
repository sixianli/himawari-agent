import type {
  ThreadArtifact,
  ThreadArtifactKind,
  ThreadArtifactStorePort,
  ThreadMessageFilesPort,
} from "@himawari-agent/application";
import { createAgentId, createOwnerId } from "@himawari-agent/domain";
import { MESSAGE_FILES_PER_MESSAGE, type MessageFileV3 } from "@himawari-agent/gateway-contracts";

const LIST_PAGES = 5;
const LIST_PAGE_SIZE = 200;
const KIND_ORDER: readonly ThreadArtifactKind[] = [
  "web",
  "document",
  "pdf",
  "image",
  "data",
  "code",
  "other",
];

const displayText = (value: string, maximum: number): string => {
  let text = "";
  for (const character of value.replace(/[\p{Cc}‪-‮⁦-⁩]/gu, "�")) {
    if (text.length + character.length > maximum) break;
    text += character;
  }
  return text.length > 0 ? text : "�";
};

export function messageFileFrom(artifact: ThreadArtifact): MessageFileV3 {
  return {
    fileId: artifact.id,
    name: displayText(artifact.path.split("/").at(-1) || artifact.path, 256),
    kind: artifact.kind,
    mediaType: displayText(artifact.mediaType, 128),
    sizeBytes: artifact.sizeBytes,
  };
}

export function threadMessageFilesReader(store: ThreadArtifactStorePort): ThreadMessageFilesPort {
  return {
    async files({ ownerId, agentId, threadId, messages, moreMessagesFollow }) {
      const finalMessage = new Map<string, string>();
      let lastSequence = -1;
      const lastMessageOfRun = new Map<string, number>();
      for (const message of messages) {
        lastSequence = Math.max(lastSequence, message.sequence);
        if (message.role !== "agent" || message.status !== "committed" || !message.runId) continue;
        const known = lastMessageOfRun.get(message.runId);
        if (known === undefined || message.sequence > known) {
          lastMessageOfRun.set(message.runId, message.sequence);
          finalMessage.set(message.runId, message.id);
        }
      }
      for (const [runId, sequence] of lastMessageOfRun)
        if (moreMessagesFollow && sequence === lastSequence) {
          lastMessageOfRun.delete(runId);
          finalMessage.delete(runId);
        }
      const result = new Map<string, readonly MessageFileV3[]>();
      if (finalMessage.size === 0) return result;
      const byRun = new Map<string, Map<string, ThreadArtifact>>();
      let before: string | null = null;
      for (let page = 0; page < LIST_PAGES; page++) {
        const listed = await store.list({
          ownerId: createOwnerId(ownerId),
          agentId: createAgentId(agentId),
          threadId,
          kind: null,
          origin: "generated",
          search: null,
          before,
          limit: LIST_PAGE_SIZE,
        });
        for (const artifact of listed.items) {
          if (!finalMessage.has(artifact.runId)) continue;
          const paths = byRun.get(artifact.runId) ?? new Map<string, ThreadArtifact>();
          const known = paths.get(artifact.path);
          if (!known || known.version < artifact.version) paths.set(artifact.path, artifact);
          byRun.set(artifact.runId, paths);
        }
        before = listed.nextCursor;
        if (before === null) break;
      }
      for (const [runId, messageId] of finalMessage) {
        const kept = [...(byRun.get(runId)?.values() ?? [])]
          .filter((artifact) => artifact.deletedAt === null && artifact.copyRef !== null)
          .sort(
            (left, right) =>
              KIND_ORDER.indexOf(left.kind) - KIND_ORDER.indexOf(right.kind) ||
              left.createdAt.localeCompare(right.createdAt) ||
              left.path.localeCompare(right.path),
          )
          .slice(0, MESSAGE_FILES_PER_MESSAGE)
          .map(messageFileFrom);
        if (kept.length > 0) result.set(messageId, kept);
      }
      return result;
    },
  };
}
