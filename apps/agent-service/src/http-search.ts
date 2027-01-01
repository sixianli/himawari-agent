import {
  DEFAULT_SEARCH_ASK,
  type PayloadStorePort,
  perceptionSearchEvidenceText,
} from "@himawari-agent/application";
import type { PerceptionService } from "@himawari-agent/platform-node";
import type { HttpContext } from "./http-context.js";
import { ProductionMemorySearch } from "./production-memory-search.js";
import { ProductionSearchControl } from "./production-search.js";

export interface SearchNeeds {
  readonly perception: PerceptionService;
  readonly readTextPayload: (contentRef: string) => Promise<string | undefined>;
  readonly memoryPayloads: PayloadStorePort;
}

export function createSearches(
  http: HttpContext,
  { perception, readTextPayload, memoryPayloads }: SearchNeeds,
) {
  const { options, ownerId, agentId, configuration, repository, payloadProtector, clock } = http;
  const searchControl = options.memory?.search
    ? new ProductionSearchControl({
        ownerId,
        agentId,
        settings: configuration.runPolicy?.searchAsk ?? DEFAULT_SEARCH_ASK,
        timeZone: options.ownerTimeZone,
        provider: options.memory.search.provider,
        ...(options.memory.search.episodes ? { episodes: options.memory.search.episodes } : {}),
        perception: {
          search: async ({ query, limit }) => {
            const found = await perception.search({
              scope: { ownerId, agentId },
              query,
              limit,
            });
            const rows = await Promise.all(
              found.map(async (record) => {
                const spoken =
                  record.contentRef === null
                    ? undefined
                    : await readTextPayload(record.contentRef).catch(() => undefined);
                const written = perceptionSearchEvidenceText(record.type, record.evidence);
                const text =
                  [spoken ?? "", written].filter((part) => part !== "").join(" · ") || undefined;
                return text === undefined
                  ? []
                  : [
                      {
                        recordId: record.id,
                        origin: record.origin,
                        occurredAt: new Date(record.occurredAtMs).toISOString(),
                        dataClassification: record.dataClassification,
                        text,
                      },
                    ];
              }),
            );
            return rows.flat();
          },
        },
        state: repository.productMemoryState(),
        readText: async (record) => {
          const payload = await memoryPayloads.get(record.contentRef);
          if (!payload || payload.contentType !== "text/plain") return undefined;
          return new TextDecoder("utf-8", { fatal: true }).decode(
            await payloadProtector.unprotect({ ownerId, agentId, payload }),
          );
        },
        clock: { now: clock },
      })
    : undefined;
  const memorySearchControl = options.memory?.search
    ? new ProductionMemorySearch({
        ownerId,
        agentId,
        provider: options.memory.search.provider,
        state: repository.productMemoryState(),
        readText: async (record) => {
          const payload = await memoryPayloads.get(record.contentRef);
          if (!payload || payload.contentType !== "text/plain") return undefined;
          return new TextDecoder("utf-8", { fatal: true }).decode(
            await payloadProtector.unprotect({ ownerId, agentId, payload }),
          );
        },
        embedOutsideRun: options.memory.search.embedOutsideRun,
        requestTimeoutMs: configuration.deadlines.providerRequestMs,
        clock: { now: clock },
      })
    : undefined;
  return { searchControl, memorySearchControl };
}
