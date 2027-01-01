import {
  ApplicationPortError,
  DEFAULT_HOME_FEED,
  type PayloadStorePort,
  type RunLifecyclePort,
  storedClassification,
} from "@himawari-agent/application";
import type { HttpContext } from "./http-context.js";
import { ProductionHomeControl } from "./production-home.js";
import type { McpAgentNames } from "./production-mcp-connections.js";
import type { ProductionMemoryControl } from "./production-memory-control.js";
import { ProductionWaitingControl } from "./production-waiting.js";

export interface HomeNeeds {
  readonly agentNames: () => Promise<McpAgentNames>;
  readonly memoryControl: ProductionMemoryControl | undefined;
  readonly memoryPayloads: PayloadStorePort;
}

export function createHome(
  http: HttpContext,
  { agentNames, memoryControl, memoryPayloads }: HomeNeeds,
) {
  const {
    repository,
    ownerId,
    agentId,
    configuration,
    options,
    clock,
    authority,
    threads,
    payloadProtector,
  } = http;
  const listApprovals = () =>
    repository.authorizationStore().listApprovals(ownerId, agentId, { status: "pending" });
  const waiting = new ProductionWaitingControl({
    configuration,
    listApprovals,
    ...(options.memory?.externalProposals && options.memory.mcpSync
      ? {
          agents: {
            proposals: options.memory.externalProposals,
            projects: options.memory.mcpSync,
            names: agentNames,
          },
        }
      : {}),
    clock: { now: clock },
  });
  const home = new ProductionHomeControl({
    settings: configuration.runPolicy?.homeFeed ?? DEFAULT_HOME_FEED,
    ...(options.proactive ? { proactive: options.proactive } : {}),
    ...(memoryControl ? { memory: memoryControl } : {}),
    listApprovals,
    waitingCount: () => waiting.count(),
    runThread: async (runId) =>
      (
        await repository
          .runLifecycle(ownerId, agentId, authority)
          .readRun(runId as Parameters<RunLifecyclePort["readRun"]>[0])
      )?.run.threadId ?? null,
    runs: repository.runLifecycle(ownerId, agentId, authority),
    threadTitle: async (threadId) => {
      const thread = await threads.read(
        ownerId,
        agentId,
        threadId as Parameters<typeof threads.read>[2],
      );
      if (!thread || thread.status !== "active") return null;
      const payload = thread.titleRef ? await memoryPayloads.get(thread.titleRef) : undefined;
      if (!payload || payload.contentType !== "text/plain") return { title: null };
      return {
        dataClassification: storedClassification(payload.dataClassification),
        title:
          new TextDecoder("utf-8", { fatal: true })
            .decode(await payloadProtector.unprotect({ ownerId, agentId, payload }))
            .trim() || null,
      };
    },
    clock: { now: clock },
    onSourceFailure: (source, error) =>
      options.onHomeDiagnostic?.({
        event: "home.source_failed",
        source,
        error:
          error instanceof ApplicationPortError
            ? error.code
            : error instanceof Error
              ? error.name
              : "unknown",
      }),
  });
  return { home, waiting };
}
