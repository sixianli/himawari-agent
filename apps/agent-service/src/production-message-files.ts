import type {
  ThreadArtifact,
  ThreadArtifactKind,
  ThreadArtifactSource,
  ThreadArtifactStorePort,
  ThreadMessageFilesPort,
  ThreadRepositoryPort,
  ThreadRunAnswersQuery,
} from "@himawari-agent/application";
import { MESSAGE_FILES_PER_MESSAGE, type MessageFileV3 } from "@himawari-agent/gateway-contracts";

type RunAnswer = Awaited<ReturnType<ThreadRepositoryPort["listRunAnswers"]>>[number];

const LOOKED_AT_ONLY: ThreadArtifactSource = "web";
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
    version: artifact.version,
    path: displayText(artifact.path, 4096),
  };
}

export function threadMessageFilesReader(
  store: ThreadArtifactStorePort,
  threads: Pick<ThreadRepositoryPort, "listRunAnswers">,
): ThreadMessageFilesPort {
  return {
    async files({ ownerId, agentId, threadId, messages }) {
      const result = new Map<string, readonly MessageFileV3[]>();
      const said = messages.filter(
        (message) => message.role !== "owner" && message.status === "committed",
      );
      const shown = new Set(said.map((message) => message.id));
      const runIds = [
        ...new Set(said.flatMap((message) => (message.runId ? [message.runId] : []))),
      ];
      if (runIds.length === 0) return result;
      const answers = new Map<string, RunAnswer[]>();
      for (const answer of await threads.listRunAnswers({
        ownerId,
        agentId,
        threadId: threadId as ThreadRunAnswersQuery["threadId"],
        runIds: runIds as ThreadRunAnswersQuery["runIds"],
      })) {
        if (!answer.runId) continue;
        const said = answers.get(answer.runId) ?? [];
        said.push(answer);
        answers.set(answer.runId, said);
      }
      const byMessage = new Map<string, Map<string, ThreadArtifact>>();
      const place = (artifact: ThreadArtifact, runId: string) => {
        if (artifact.source === LOOKED_AT_ONLY) return;
        const written = Date.parse(artifact.createdAt);
        const anchor = answers
          .get(runId)
          ?.find((answer) => Date.parse(answer.committedAt) >= written);
        if (!anchor || !shown.has(anchor.id)) return;
        const paths = byMessage.get(anchor.id) ?? new Map<string, ThreadArtifact>();
        const known = paths.get(artifact.path);
        if (!known || known.version < artifact.version) paths.set(artifact.path, artifact);
        byMessage.set(anchor.id, paths);
      };
      let before: string | null = null;
      for (let page = 0; page < LIST_PAGES; page++) {
        const listed = await store.list({
          ownerId,
          agentId,
          threadId,
          kind: null,
          origin: "generated",
          search: null,
          before,
          limit: LIST_PAGE_SIZE,
        });
        for (const artifact of listed.items) place(artifact, artifact.runId);
        before = listed.nextCursor;
        if (before === null) break;
      }
      for (const { toRunId, artifact } of await store.handedBack({ ownerId, agentId, runIds }))
        place(artifact, toRunId);
      for (const [messageId, paths] of byMessage) {
        const kept = [...paths.values()]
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
