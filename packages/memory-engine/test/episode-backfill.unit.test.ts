import {
  ApplicationPortError,
  fixedTimeZone,
  type MemoryEpisode,
  type MemoryEpisodeStorePort,
  PORT_ERROR_CODES,
} from "@himawari-agent/application";
import { createAgentId, createOwnerId, createThreadId } from "@himawari-agent/domain";
import { describe, expect, it } from "vitest";
import { MemoryEpisodeService } from "../src/episodes.ts";

const OWNER_ID = createOwnerId("owner-episode-backfill");
const AGENT_ID = createAgentId("agent-episode-backfill");

function episode(id: string, dataClassification: MemoryEpisode["dataClassification"]) {
  return {
    id,
    ownerId: OWNER_ID,
    agentId: AGENT_ID,
    threadId: createThreadId("thread-episode-backfill"),
    day: "2026-11-08",
    source: "thread",
    contentRef: `payload-${id}`,
    dataClassification,
    firstSequence: 1,
    lastSequence: 2,
    startedAt: "2026-11-08T01:00:00.000Z",
    endedAt: "2026-11-08T02:00:00.000Z",
    createdAt: "2026-11-08T03:00:00.000Z",
  } as unknown as MemoryEpisode;
}

describe("[RULE-memory-visible] episode embedding backfill", () => {
  it("embeds each summary under its own classification and never embeds a restricted one", async () => {
    const attached: string[] = [];
    const embedded: string[] = [];
    const store = {
      listUnembedded: async () => [
        episode("ep-health", "private"),
        episode("ep-coffee", "private"),
        episode("ep-secret", "restricted"),
      ],
      attachEmbedding: async ({ episodeId }: { episodeId: string }) => {
        attached.push(episodeId);
      },
    } as unknown as MemoryEpisodeStorePort;
    const service = new MemoryEpisodeService({
      timeZone: fixedTimeZone("UTC"),
      store,
      threads: { listMessages: async () => [] } as never,
      readText: async ({ ref }) => `text of ${ref}`,
      storeText: async () => undefined,
      embedder: {
        model: "fixture-embedder",
        dimensions: 2,
        embedQuery: async () => new Float32Array([1, 0]),
        embedDocument: async (text: string) => {
          embedded.push(text);
          return new Float32Array([1, 0]);
        },
      },
      now: () => "2026-11-09T00:00:00.000Z",
    });
    const scopes: string[] = [];
    const count = await service.backfillEmbeddings({
      ownerId: OWNER_ID,
      agentId: AGENT_ID,
      limit: 5,
      within: ({ id, dataClassification }, operation) => {
        scopes.push(`${id}:${dataClassification}`);
        return operation();
      },
    });
    expect(count).toBe(2);
    expect(scopes).toEqual(["ep-health:private", "ep-coffee:private"]);
    expect(attached).toEqual(["ep-health", "ep-coffee"]);
    expect(embedded.some((text) => text.includes("ep-secret"))).toBe(false);
  });

  it("[P3-1] summaries that cannot be embedded never hold back the ones after them and wait before being tried again, while an outage stops the backfill without marking anything", async () => {
    const attached: string[] = [];
    const tried: string[] = [];
    let stored: MemoryEpisode[] = [];
    let now = Date.parse("2026-11-09T00:00:00.000Z");
    const store = {
      listUnembedded: async ({
        after,
        limit,
      }: {
        after?: { createdAt: string; id: string };
        limit: number;
      }) =>
        stored
          .filter((item) => !attached.includes(item.id))
          .filter(
            (item) =>
              !after ||
              item.createdAt > after.createdAt ||
              (item.createdAt === after.createdAt && item.id > after.id),
          )
          .slice(0, limit),
      attachEmbedding: async ({ episodeId }: { episodeId: string }) => {
        attached.push(episodeId);
      },
    } as unknown as MemoryEpisodeStorePort;
    const service = new MemoryEpisodeService({
      timeZone: fixedTimeZone("UTC"),
      store,
      threads: { listMessages: async () => [] } as never,
      readText: async ({ ref }) => `text of ${ref}`,
      storeText: async () => undefined,
      embedder: {
        model: "fixture-embedder",
        dimensions: 2,
        embedQuery: async () => new Float32Array([1, 0]),
        embedDocument: async (text: string) => {
          tried.push(text.slice(text.indexOf("payload-") + 8));
          if (text.includes("down"))
            throw new ApplicationPortError(
              PORT_ERROR_CODES.PROVIDER_FAILURE,
              "EMBEDDING_LOCAL_NOT_READY",
            );
          if (text.includes("broken"))
            throw new ApplicationPortError(
              PORT_ERROR_CODES.PROVIDER_FAILURE,
              "EMBEDDING_LOCAL_INPUT_LENGTH",
            );
          if (text.includes("zero")) throw new Error("EMBEDDING_VECTOR_INVALID");
          if (text.includes("oversized"))
            throw new ApplicationPortError(
              PORT_ERROR_CODES.PROVIDER_FAILURE,
              "EMBEDDING_HTTP_FAILURE",
              {
                status: "413",
              },
            );
          if (text.includes("rejected"))
            throw new ApplicationPortError(
              PORT_ERROR_CODES.PROVIDER_FAILURE,
              "EMBEDDING_HTTP_FAILURE",
              {
                status: "400",
              },
            );
          return new Float32Array([1, 0]);
        },
      },
      now: () => new Date(now).toISOString(),
    });
    const run = (limit = 1) =>
      service.backfillEmbeddings({ ownerId: OWNER_ID, agentId: AGENT_ID, limit });
    stored = ["a-broken", "b-fine"].map((id) => episode(id, "private"));
    expect(await run()).toBe(1);
    expect(attached).toEqual(["b-fine"]);
    stored = ["c-broken", "d-broken", "e-rejected", "f-broken", "g-broken", "h-fine", "i-fine"].map(
      (id) => episode(id, "private"),
    );
    attached.length = 0;
    tried.length = 0;
    expect(await run()).toBe(1);
    expect(tried).toEqual(["c-broken", "d-broken", "e-rejected", "f-broken", "g-broken", "h-fine"]);
    expect(await run(100)).toBe(1);
    expect(await run(100)).toBe(0);
    expect(tried.slice(6)).toEqual(["i-fine"]);
    expect(attached).toEqual(["h-fine", "i-fine"]);
    now += 3_600_000;
    await expect(run(100)).rejects.toThrow("EMBEDDING_LOCAL_INPUT_LENGTH");
    expect(tried.slice(7)).toEqual(["c-broken", "d-broken", "e-rejected", "f-broken", "g-broken"]);
    now += 3_600_000;
    await expect(run(100)).rejects.toThrow("EMBEDDING_HTTP_FAILURE");
    expect(tried.slice(12)).toEqual(["e-rejected"]);
    now -= 30 * 24 * 3_600_000;
    await expect(run(100)).rejects.toThrow("EMBEDDING_LOCAL_INPUT_LENGTH");
    expect(tried).toHaveLength(18);
    stored = ["j-down", "k-fine"].map((id) => episode(id, "private"));
    await expect(run()).rejects.toThrow("EMBEDDING_LOCAL_NOT_READY");
    await expect(run()).rejects.toThrow("EMBEDDING_LOCAL_NOT_READY");
    expect(tried.slice(18)).toEqual(["j-down", "j-down"]);
    expect(attached).toEqual(["h-fine", "i-fine"]);
    stored = ["l-rejected", "m-rejected"].map((id) => episode(id, "private"));
    await expect(run(100)).rejects.toThrow("EMBEDDING_HTTP_FAILURE");
    await expect(run(100)).rejects.toThrow("EMBEDDING_HTTP_FAILURE");
    expect(tried.slice(20)).toEqual(["l-rejected", "m-rejected", "l-rejected", "m-rejected"]);
    stored = ["n-zero", "o-oversized", "p-fine", "q-zero"].map((id) => episode(id, "private"));
    expect(await run(100)).toBe(1);
    expect(await run(100)).toBe(0);
    expect(tried.slice(24)).toEqual(["n-zero", "o-oversized", "p-fine", "q-zero"]);
  });
});
