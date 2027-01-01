import { createHash } from "node:crypto";
import {
  classificationRank,
  type DurableMemoryService,
  modelVisibleClassifications,
  OwnerProfileService,
} from "@himawari-agent/application";
import type { DataClassification } from "@himawari-agent/gateway-contracts";
import type { MemoryEpisodeService } from "@himawari-agent/memory-engine";
import { stableErrorCode, writeServiceDiagnostic } from "@himawari-agent/platform-node";
import {
  acceptableRedirectUri,
  ProductionMcpAuthorization,
} from "./production-mcp-authorization.js";
import {
  McpClientMetadataCache,
  nodeClientMetadataFetch,
} from "./production-mcp-client-metadata.js";
import { ProductionMcpMemoryWriter } from "./production-mcp-memory-writer.js";
import { MCP_READ_PATH, ProductionMcpRead } from "./production-mcp-read.js";
import { ProductionMcpSync } from "./production-mcp-sync.js";
import type { ProductionMemoryRecall } from "./production-memory-recall.js";
import type { ProductionReminderWriter } from "./production-reminder-writer.js";
import type { createProductionRunMemory } from "./production-run-memory.js";
import type { TenantContext } from "./tenant-runtime-parts.js";

export interface McpNeeds {
  readonly durableMemory: DurableMemoryService;
  readonly memoryRecall: ProductionMemoryRecall;
  readonly memory: ReturnType<typeof createProductionRunMemory>;
  readonly reminderWriter: ProductionReminderWriter;
  readonly memoryEpisodes: MemoryEpisodeService;
}

export function startMcp(
  tenant: TenantContext,
  { durableMemory, memoryRecall, memory, reminderWriter, memoryEpisodes }: McpNeeds,
) {
  const {
    repository,
    configuration,
    payloads,
    protector,
    clock,
    ownerTimeZone,
    errorOutput,
    parts,
  } = tenant;
  const mcpSyncStore = repository.mcpMemorySync();
  const externalProposals = new ProductionMcpMemoryWriter({
    configuration,
    memory: durableMemory,
    state: repository.productMemoryState(),
    book: repository.memoryBook(),
    ledger: repository.decisionLedger(),
    proposals: repository.externalMemoryProposals(),
    replaced: (proposalId) =>
      mcpSyncStore.replacedMemory({
        ownerId: configuration.ownerId,
        agentId: configuration.agentId,
        proposalId,
      }),
    payloads,
    protector,
    clock: { now: () => clock.now() },
  });
  const mcpSync = new ProductionMcpSync({
    configuration,
    store: mcpSyncStore,
    payloads,
    protector,
    clock: { now: () => clock.now() },
    timeZone: ownerTimeZone,
    proposals: externalProposals,
    onFailure: (error) =>
      writeServiceDiagnostic(errorOutput, {
        component: "agent-service",
        event: "mcp-sync.save_failed",
        code: stableErrorCode(error),
      }),
  });
  let mcpAuthorization: ProductionMcpAuthorization | undefined;
  let mcpRead: ProductionMcpRead | undefined;
  {
    const mcpScope = { ownerId: configuration.ownerId, agentId: configuration.agentId };
    const mcpFailure = (event: string) => (error: unknown) =>
      writeServiceDiagnostic(errorOutput, {
        component: "agent-service",
        event,
        code: stableErrorCode(error),
      });
    mcpAuthorization = new ProductionMcpAuthorization({
      scope: mcpScope,
      clock,
      publicOrigin: configuration.publicOrigin,
      resourcePath: MCP_READ_PATH,
      store: repository.mcpOAuth(),
      connections: repository.mcpConnections(),
      metadata: new McpClientMetadataCache({
        fetch: nodeClientMetadataFetch,
        now: () => Date.parse(clock.now()),
        ownOrigin: configuration.publicOrigin,
        acceptRedirect: acceptableRedirectUri,
      }),
      notify: async (grant) => {
        await parts.applePush?.requestMcpGrant(grant);
      },
      onFailure: mcpFailure("mcp-authorization.failed"),
    });
    const grants = mcpAuthorization;
    parts.phoneRequests.watch("mcp_grant", async () =>
      (await grants.pendingGrants()).map(({ id }) => id),
    );
    const profileState = repository.productMemoryState();
    const profilePins = repository.memoryBook();
    mcpRead = new ProductionMcpRead({
      scope: {
        ownerId: configuration.ownerId,
        agentId: configuration.agentId,
      },
      clock,
      tokens: mcpAuthorization,
      write: {
        proposals: externalProposals,
        sync: mcpSync,
      },
      timeZone: ownerTimeZone,
      connections: repository.mcpConnections(),
      requestTimeoutMs: configuration.deadlines.providerRequestMs,
      sources: {
        recall: (args, within, ceiling) => memoryRecall.recallOutsideRun(args, within, ceiling),
        embedOutsideRun: (context, operation) => memory.embedForExternalRead(context, operation),
        reminders: (windowMs, ceiling) => reminderWriter.list(windowMs, ceiling),
        profile: (maxClassification) =>
          new OwnerProfileService({
            state: profileState,
            pins: profilePins,
            readText: async (record) => {
              const payload = await payloads.get(record.contentRef);
              if (!payload || payload.contentType !== "text/plain") return undefined;
              try {
                return new TextDecoder("utf-8", { fatal: true }).decode(
                  await protector.unprotect({
                    ownerId: configuration.ownerId,
                    agentId: configuration.agentId,
                    payload,
                  }),
                );
              } catch {
                return undefined;
              }
            },
            storeText: async () => undefined,
            digest: (text) => createHash("sha256").update(text).digest("hex"),
            timeZone: ownerTimeZone,
          }).outline({
            ownerId: configuration.ownerId,
            agentId: configuration.agentId,
            maxClassification,
            now: clock.now(),
          }),
        ...(memoryEpisodes
          ? {
              summaries: async ({
                days,
                limit,
                maxClassification,
              }: {
                days: number;
                limit: number;
                maxClassification?: DataClassification;
              }) => {
                const found = await memoryEpisodes.recent({
                  ownerId: configuration.ownerId,
                  agentId: configuration.agentId,
                  days,
                  limit,
                  allowedClassifications: modelVisibleClassifications().filter(
                    (classification) =>
                      maxClassification === undefined ||
                      classificationRank(classification) <= classificationRank(maxClassification),
                  ),
                });
                return {
                  partial: found.partial,
                  summaries: found.summaries.map(({ episode, text }) => ({
                    id: episode.id,
                    day: episode.day,
                    text,
                  })),
                };
              },
            }
          : {}),
      },
      ledger: repository.decisionLedger(),
      onFailure: (error) =>
        writeServiceDiagnostic(errorOutput, {
          component: "agent-service",
          event: "mcp-read.failed",
          code: stableErrorCode(error),
        }),
      onSummariesFailed: (error) =>
        writeServiceDiagnostic(errorOutput, {
          component: "agent-service",
          event: "mcp-read.summaries-failed",
          code: stableErrorCode(error),
        }),
    });
  }
  return { mcpRead, mcpAuthorization, externalProposals, mcpSyncStore };
}
