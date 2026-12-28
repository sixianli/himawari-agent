import type { ProjectStorePort, ThreadMessageProjectsPort } from "@himawari-agent/application";

const RUNS_PER_LOOKUP = 200;

export function messageProjectsReader(
  store: Pick<ProjectStorePort, "projectsOfRuns">,
): ThreadMessageProjectsPort {
  return {
    async projects({ ownerId, agentId, messages }) {
      const answers = new Map<string, string>();
      for (const message of messages)
        if (message.role === "agent" && message.status === "committed" && message.runId)
          answers.set(message.runId, message.id);
      const runIds = [...answers.keys()].slice(-RUNS_PER_LOOKUP);
      const shown = new Map<string, string[]>();
      if (runIds.length === 0) return shown;
      for (const { runId, projectId } of await store.projectsOfRuns({ ownerId, agentId, runIds })) {
        const answer = answers.get(runId);
        if (answer) shown.set(answer, [...(shown.get(answer) ?? []), projectId]);
      }
      return shown;
    },
  };
}
