import { createHash } from "node:crypto";
import { OwnerProfileService, type PayloadStorePort } from "@himawari-agent/application";
import type { HttpContext } from "./http-context.js";
import { mcpAgentNames } from "./production-mcp-connections.js";
import { ProductionMemoryControl } from "./production-memory-control.js";
import { undoMemoryChangeBatch } from "./production-memory-dream.js";
import { ProductionQuietHours } from "./production-quiet-hours.js";

export interface MemoryPagesNeeds {
  readonly memoryPayloads: PayloadStorePort;
}

export function createMemoryPages(http: HttpContext, { memoryPayloads }: MemoryPagesNeeds) {
  const { options, configuration, repository, clock, ownerId, agentId, payloadProtector } = http;
  const quietHours = options.memory
    ? new ProductionQuietHours({
        configuration,
        rules: repository.ownerRules(),
        clock: { now: clock },
      })
    : undefined;
  const agentNames = () => mcpAgentNames(repository.mcpConnections(), { ownerId, agentId });
  const memoryControl = options.memory
    ? new ProductionMemoryControl({
        configuration,
        state: repository.productMemoryState(),
        jobs: repository.memoryProjectionJobs(),
        unitOfWork: repository.unitOfWork(),
        memory: options.memory.service,
        profile: new OwnerProfileService({
          state: repository.productMemoryState(),
          pins: repository.memoryBook(),
          readText: async (record) => {
            const payload = await memoryPayloads.get(record.contentRef);
            if (!payload || payload.contentType !== "text/plain") return undefined;
            return new TextDecoder("utf-8", { fatal: true }).decode(
              await payloadProtector.unprotect({ ownerId, agentId, payload }),
            );
          },
          storeText: async () => {},
          digest: (text) => createHash("sha256").update(text).digest("hex"),
          timeZone: options.ownerTimeZone,
        }),
        basis: repository.memoryBasis(),
        changeBatches: {
          store: repository.memoryChangeBatches(),
          undo: (batchId) =>
            options.memory
              ? undoMemoryChangeBatch(
                  {
                    store: repository.memoryChangeBatches(),
                    state: repository.productMemoryState(),
                    memory: options.memory.service,
                    book: repository.memoryBook(),
                    clock: { now: clock },
                  },
                  { ownerId, agentId },
                  batchId,
                )
              : Promise.resolve(),
        },
        reminders: repository.memoryReminders(),
        reviews: repository.memoryReviews(),
        book: repository.memoryBook(),
        ledger: repository.decisionLedger(),
        ...(options.memory.allowances ? { allowances: options.memory.allowances } : {}),
        payloads: memoryPayloads,
        protector: payloadProtector,
        clock: { now: clock },
        timeZone: options.ownerTimeZone,
        ...(options.memory.mcpSync ? { mcpSync: options.memory.mcpSync } : {}),
        ...(options.memory.externalProposals
          ? { externalProposals: options.memory.externalProposals, agentNames }
          : {}),
        ...(options.memory.classifier ? { classifier: options.memory.classifier } : {}),
        ...(options.memory.importDuplicates
          ? { importDuplicates: options.memory.importDuplicates }
          : {}),
      })
    : undefined;
  return { agentNames, memoryControl, quietHours };
}
