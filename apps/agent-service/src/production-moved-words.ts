import type {
  ProjectStorePort,
  ThreadMovedWordsPort,
  ThreadRepositoryPort,
} from "@himawari-agent/application";
import type { MovedWordsV3 } from "@himawari-agent/gateway-contracts";

import { movedFromProject, movedToMainId } from "./production-subthreads.js";

type MessageIds = Parameters<
  ThreadRepositoryPort["readCommittedMessagesByIds"]
>[0]["messageIds"][number];

export function movedWordsReader(options: {
  readonly store: Pick<ProjectStorePort, "read" | "coordinatedBy">;
  readonly threads: Pick<ThreadRepositoryPort, "readCommittedMessagesByIds">;
  readonly mainThread: () => Promise<string | undefined>;
}): ThreadMovedWordsPort {
  const { store, threads, mainThread } = options;
  return {
    async moved({ ownerId, agentId, threadId, messages }) {
      const scope = { ownerId, agentId };
      const shown = new Map<string, MovedWordsV3>();
      const owned = messages.filter(
        (message) => message.role === "owner" && message.threadId === threadId,
      );
      if (owned.length === 0) return shown;
      const main = await mainThread();
      if (threadId === main) {
        for (const { id } of owned) {
          const from = movedFromProject(id);
          const project = from && (await store.read({ ...scope, projectId: from.projectId }));
          if (project)
            shown.set(id, {
              direction: "from_project",
              projectId: project.id,
              project: project.name,
            });
        }
        return shown;
      }
      const project = await store.coordinatedBy({ ...scope, threadId });
      if (!project || main === undefined) return shown;
      const copies = new Map(
        owned.flatMap((message) =>
          (["whole", "part"] as const).map((share) => [
            movedToMainId(project.id, message.id, share) as string,
            { message, share },
          ]),
        ),
      );
      const there = await threads.readCommittedMessagesByIds({
        ...scope,
        threadId: main as (typeof messages)[number]["threadId"],
        messageIds: [...copies.keys()] as MessageIds[],
      });
      const toMain = {
        direction: "to_main",
        projectId: project.id,
        project: project.name,
      } as const;
      for (const { id } of there) {
        const copy = copies.get(id);
        if (!copy) continue;
        const { message, share } = copy;
        const line =
          share === "part"
            ? message
            : (messages.findLast(
                ({ role, runId }) => role === "agent" && runId === message.runId,
              ) ?? message);
        shown.set(line.id, toMain);
      }
      return shown;
    },
  };
}
