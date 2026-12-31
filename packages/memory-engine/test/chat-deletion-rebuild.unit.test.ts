import {
  type ConversationTurnDocument,
  type ConversationTurnStorePort,
  type ConversationTurnWatermark,
  fixedTimeZone,
  type MemoryEpisodeDocument,
  type MemoryEpisodeStorePort,
} from "@himawari-agent/application";
import { createAgentId, createOwnerId, createThreadId } from "@himawari-agent/domain";
import { describe, expect, it } from "vitest";
import { ConversationTurnService, MemoryEpisodeService } from "../src/index.ts";

const SCOPE = { ownerId: createOwnerId("o"), agentId: createAgentId("a") };
const TALK = createThreadId("t");
const LEFT = [1, 2, 5, 6, 7, 8].map((sequence) => ({
  ...SCOPE,
  id: `message-${sequence}`,
  threadId: TALK,
  sequence,
  role: sequence % 2 === 1 ? "owner" : "agent",
  contentRef: `text-${sequence}`,
  dataClassification: "private",
  status: "committed",
  committedAt: `2026-12-18T0${sequence}:00:00.000Z`,
}));
const shared = {
  threads: {
    listMessages: async (_owner: unknown, _agent: unknown, _thread: unknown, after: number) =>
      LEFT.filter(({ sequence }) => sequence > after),
  } as never,
  readText: async ({ ref }: { readonly ref: string }) => ref,
  embedder: null,
  timeZone: fixedTimeZone("Asia/Tokyo"),
  now: () => "2026-12-22T00:00:00.000Z",
};

describe("[ADR-0375-D6] redoing only what a deletion touched", () => {
  it("writes the day again from what is left, up to where the old summary reached", async () => {
    const saved: MemoryEpisodeDocument[] = [];
    const service = new MemoryEpisodeService({
      ...shared,
      store: {
        listUnsummarized: async () => [
          {
            threadId: TALK,
            summarizedThrough: 0,
            rebuildThrough: 6,
            lastSequence: 8,
            lastCommittedAt: "2026-12-18T08:00:00.000Z",
          },
        ],
        upsert: async (document: MemoryEpisodeDocument) => {
          saved.push(document);
        },
      } as unknown as MemoryEpisodeStorePort,
      storeText: async () => undefined,
    });
    const [segment, ...others] = await service.dueSegments({ ...SCOPE, limit: 10 });
    expect(others).toEqual([]);
    if (!segment) throw new Error("no segment");
    expect(segment.lines.map(({ text }) => text)).toEqual(["text-1", "text-2", "text-5", "text-6"]);
    await service.summarize(segment, async () => "summary");
    expect(saved).toMatchObject([{ firstSequence: 1, lastSequence: 6, messageCount: 4 }]);
  });

  it("puts back into search the rounds that were asked for, and no later one", async () => {
    const indexed = async (rebuildThrough: number | null) => {
      const saved: ConversationTurnDocument[] = [];
      const service = new ConversationTurnService({
        ...shared,
        readTexts: async ({ refs }) => refs.map((value) => ({ status: "fulfilled", value })),
        store: {
          listBehind: async (): Promise<readonly ConversationTurnWatermark[]> => [
            {
              threadId: TALK,
              indexedFrom: 1,
              indexedThrough: 8,
              rebuildThrough,
              lastSequence: 8,
            },
          ],
          upsert: async (document: ConversationTurnDocument) => {
            saved.push(document);
          },
        } as unknown as ConversationTurnStorePort,
        embeddableClassifications: ["private"],
        minimumSimilarity: 0.5,
      });
      await service.indexDue({ ...SCOPE, limit: 50 });
      return saved.map(({ firstSequence, lastSequence, messageCount }) => [
        firstSequence,
        lastSequence,
        messageCount,
      ]);
    };
    expect(await indexed(6)).toEqual([
      [1, 2, 2],
      [5, 6, 2],
    ]);
    expect(await indexed(null)).toEqual([[1, 2, 2]]);
  });
});
