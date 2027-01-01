import type { RuntimeToolInvocation } from "@himawari-agent/application";
import { ConversationTurnService } from "@himawari-agent/memory-engine";
import { stableErrorCode, writeServiceDiagnostic } from "@himawari-agent/platform-node";
import {
  DEFAULT_TOOL_RESULT_SHARE,
  MEMORY_SNAPSHOT_WINDOW_SHARE,
  ProductionConversationTools,
  toolResultCharacters,
} from "./production-conversation-tools.js";
import type { ProductionMemoryComposition } from "./production-memory-composition.js";
import type { TenantContext } from "./tenant-runtime-parts.js";
import { siteField } from "./tenant-runtime-support.js";

export interface ConversationSearchNeeds {
  readonly memoryComposition: ProductionMemoryComposition;
}

export function startConversationSearch(
  tenant: TenantContext,
  { memoryComposition }: ConversationSearchNeeds,
) {
  const { errorOutput, repository, configuration, protector, ownerTimeZone, clock, parts } = tenant;
  const conversationTurnFailure = (error: unknown) =>
    writeServiceDiagnostic(errorOutput, {
      component: "agent-service",
      event: "conversation-turn.failed",
      code: stableErrorCode(error),
      ...siteField(error),
    });
  const conversationEmbeddingSkipped = (error: unknown) =>
    writeServiceDiagnostic(errorOutput, {
      component: "agent-service",
      event: "conversation-embedding.skipped",
      code: stableErrorCode(error),
      ...siteField(error),
    });
  const payloadBatch = repository.payloadBatch(configuration.ownerId, configuration.agentId);
  const conversationTurns = protector
    ? new ConversationTurnService({
        store: repository.conversationTurns(),
        threads: repository.threadRepository(),
        readTexts: async ({ ownerId, agentId, refs }) =>
          Promise.allSettled(
            (await payloadBatch.getMany(refs)).map(async (payload) =>
              payload?.contentType === "text/plain"
                ? new TextDecoder("utf-8", { fatal: true }).decode(
                    await protector.unprotect({ ownerId, agentId, payload }),
                  )
                : undefined,
            ),
          ),
        embedder: memoryComposition.conversationEmbedder,
        embeddableClassifications: memoryComposition.projection.embeddableClassifications,
        minimumSimilarity: memoryComposition.projection.minimumSimilarity,
        queryChunkChars: memoryComposition.profile.queryChunkChars,
        onEmbeddingFailure: conversationEmbeddingSkipped,
        onIndexFailure: conversationTurnFailure,
        timeZone: ownerTimeZone,
        now: () => clock.now(),
      })
    : undefined;
  const recallEmbedWithin = <T>(
    invocation: RuntimeToolInvocation,
    slot: string,
    operation: () => Promise<T>,
  ): Promise<T> => {
    const memory = parts.governedMemory;
    const executionLease = invocation.context?.executionLease;
    if (!memory || !executionLease) throw new Error("MEMORY_RECALL_NOT_READY");
    return memory.embedWithin(
      {
        ownerId: configuration.ownerId,
        agentId: configuration.agentId,
        runId: invocation.runId,
        executionLease,
        deadlineAt:
          invocation.executionDeadlineAt ??
          new Date(
            Date.parse(clock.now()) + configuration.deadlines.providerRequestMs,
          ).toISOString(),
        dataClassification: invocation.dataClassification,
        slot: `${slot}:${invocation.toolCallId}`,
      },
      operation,
    );
  };
  const primaryModel = configuration.modelDescriptors.find(
    (descriptor) => descriptor.role === "primary",
  );
  const primaryContextWindow =
    primaryModel && "contextWindow" in primaryModel ? primaryModel.contextWindow : undefined;
  const toolPageCharacters = toolResultCharacters(
    primaryContextWindow,
    configuration.memory.toolResultShare ?? DEFAULT_TOOL_RESULT_SHARE,
  );
  const memorySnapshotCharacters = toolResultCharacters(
    primaryContextWindow,
    MEMORY_SNAPSHOT_WINDOW_SHARE,
  );
  const conversationTools = conversationTurns
    ? new ProductionConversationTools({
        ownerId: configuration.ownerId,
        agentId: configuration.agentId,
        turns: conversationTurns,
        pageCharacters: toolPageCharacters,
        embedWithin: (invocation, slot, operation) =>
          recallEmbedWithin(invocation, slot, operation),
        timeZone: ownerTimeZone,
      })
    : undefined;
  return {
    toolPageCharacters,
    recallEmbedWithin,
    conversationTools,
    conversationTurns,
    primaryModel,
    memorySnapshotCharacters,
    primaryContextWindow,
  };
}
