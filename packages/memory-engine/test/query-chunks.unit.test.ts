import type { MemoryIndexStorePort } from "@himawari-agent/application";
import type { AgentId, MemoryId, OwnerId } from "@himawari-agent/domain";
import { describe, expect, it, vi } from "vitest";
import type { Embedder } from "../src/embedding.js";
import { HybridMemoryProvider } from "../src/hybrid-memory-provider.js";
import { MAXIMUM_QUERY_CHUNKS, sampleChunks, splitQuery } from "../src/query-chunks.js";

const now = "2026-12-02T00:00:00.000Z";
const ownerId = "owner-01" as OwnerId;
const agentId = "agent-01" as AgentId;

describe("splitting a long query", () => {
  it("leaves a query within the chunk size whole", () => {
    expect(splitQuery("林峰是谁？", 320)).toEqual(["林峰是谁？"]);
  });

  it("cuts at sentence ends, keeps every character, and never exceeds the chunk size", () => {
    const text = Array.from({ length: 30 }, (_, index) => `第${index}句话内容在这里。`).join("");
    const chunks = splitQuery(text, 40);
    expect(chunks.length).toBeGreaterThan(5);
    for (const chunk of chunks) expect(Array.from(chunk).length).toBeLessThanOrEqual(40);
    expect(chunks.join("")).toBe(text);
  });

  it("hard-cuts one sentence longer than the chunk size without splitting a character", () => {
    const text = "あ".repeat(100) + "😀".repeat(50);
    const chunks = splitQuery(text, 64);
    for (const chunk of chunks) expect(Array.from(chunk).length).toBeLessThanOrEqual(64);
    expect(chunks.join("")).toBe(text);
  });

  it("keeps the ending of a long mail among the sampled chunks, not just the head", () => {
    const chunks = Array.from({ length: 40 }, (_, index) => `chunk-${index}`);
    const sampled = sampleChunks(chunks, MAXIMUM_QUERY_CHUNKS);
    expect(sampled).toHaveLength(MAXIMUM_QUERY_CHUNKS);
    expect(sampled[0]).toBe("chunk-0");
    expect(sampled.at(-1)).toBe("chunk-39");
  });
});

describe("hybrid Memory provider with a long query", () => {
  function setup(hitsFor: (query: string) => readonly string[]) {
    const queries: string[] = [];
    const port = {
      upsert: vi.fn(async () => {}),
      delete: vi.fn(async () => {}),
      clearScope: vi.fn(async () => {}),
      listUnindexed: vi.fn(async () => []),
      search: vi.fn(async (input: { readonly queryText: string }) => {
        queries.push(input.queryText);
        return {
          vector: [],
          lexical: hitsFor(input.queryText).map((id) => ({
            memoryId: id as MemoryId,
            revision: 1,
            importancePermille: 800,
            confidencePermille: 900,
            updatedAt: now,
            lastUsedAt: null,
            signal: 3,
            startsAt: now,
            endsAt: null,
            current: true,
          })),
          entity: [],
          vectorEngine: "none" as const,
        };
      }),
    } as unknown as MemoryIndexStorePort;
    const embedder: Embedder = {
      model: "fixture-embedding",
      dimensions: 3,
      embedQuery: vi.fn(async () => new Float32Array([1, 0, 0])),
      embedDocument: vi.fn(async () => new Float32Array([1, 0, 0])),
    };
    return { port, embedder, queries };
  }
  const ask = (provider: HybridMemoryProvider, query: string) =>
    provider.search({ ownerId, agentId, query, limit: 5 });

  it("[I-261129-u50o] finds the Memory that only the last part of a long mail points at", async () => {
    const preface = "お世話になっております。いつもありがとうございます。".repeat(60);
    const body = `${preface}来週の打ち合わせを十二月五日に変更させてください。`;
    const { port, embedder, queries } = setup((query) =>
      query.includes("打ち合わせ") && Array.from(query).length <= 150 ? ["memory-meeting"] : [],
    );
    const chunked = new HybridMemoryProvider({
      index: port,
      embedder,
      embeddableClassifications: ["private"],
      now: () => now,
      queryChunkChars: 120,
    });
    const found = await ask(chunked, body);
    expect(found.map(({ productMemoryId }) => productMemoryId)).toEqual(["memory-meeting"]);
    expect(queries.length).toBeGreaterThan(1);
    expect(queries.length).toBeLessThanOrEqual(MAXIMUM_QUERY_CHUNKS);
    for (const query of queries) expect(Array.from(query).length).toBeLessThanOrEqual(120);
  });

  it("REVERSE: a short query is searched once, exactly as before", async () => {
    const { port, embedder, queries } = setup(() => ["memory-a"]);
    const provider = new HybridMemoryProvider({
      index: port,
      embedder,
      embeddableClassifications: ["private"],
      now: () => now,
      queryChunkChars: 320,
    });
    await ask(provider, "林峰是谁？");
    expect(queries).toEqual(["林峰是谁？"]);
  });

  it("REVERSE: without a chunk size the whole long query goes through unchanged", async () => {
    const { port, embedder, queries } = setup(() => []);
    const provider = new HybridMemoryProvider({
      index: port,
      embedder,
      embeddableClassifications: ["private"],
      now: () => now,
    });
    const long = "あ。".repeat(500);
    await ask(provider, long);
    expect(queries).toEqual([long]);
  });
});
