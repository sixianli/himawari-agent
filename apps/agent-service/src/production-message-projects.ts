import type { ProjectStorePort, ThreadMessageProjectsPort } from "@himawari-agent/application";

import { isProjectMessage } from "./production-subthreads.js";

const RUNS_PER_LOOKUP = 200;

export function messageProjectsReader(
  store: Pick<ProjectStorePort, "projectsOfRuns">,
): ThreadMessageProjectsPort {
  return {
    async projects({ ownerId, agentId, messages }) {
      const answers = new Map<string, readonly string[]>();
      for (const message of messages)
        if (message.role === "agent" && message.status === "committed" && message.runId)
          answers.set(message.runId, [
            ...(answers.get(message.runId) ?? []).filter(
              (id) => isProjectMessage(id) || isProjectMessage(message.id),
            ),
            message.id,
          ]);
      const runIds = [...answers.keys()].slice(-RUNS_PER_LOOKUP);
      const shown = new Map<string, string[]>();
      if (runIds.length === 0) return shown;
      for (const { runId, projectId } of await store.projectsOfRuns({ ownerId, agentId, runIds })) {
        for (const answer of answers.get(runId) ?? [])
          shown.set(answer, [...(shown.get(answer) ?? []), projectId]);
      }
      return shown;
    },
  };
}
