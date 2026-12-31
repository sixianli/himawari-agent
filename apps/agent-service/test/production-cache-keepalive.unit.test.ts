import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { RuntimeHistoryReference, RuntimeRequest } from "@himawari-agent/application";
import { SqliteProductStateRepository } from "@himawari-agent/persistence-sqlite";
import { openMigratedDatabase } from "@himawari-agent/persistence-sqlite/test-support";
import {
  EnvelopePayloadProtector,
  InMemoryDevelopmentSecretSource,
} from "@himawari-agent/platform-node";
import type {
  CacheKeepaliveSnapshot,
  CacheWarmInput,
  CacheWarmOutcome,
  IdleCompactionInput,
  IdleCompactionOutcome,
} from "@himawari-agent/runtime-pi";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  type IdleCompactionObservation,
  ProductionCacheKeepalive,
  type ProductionCacheKeepaliveOptions,
} from "../src/production-cache-keepalive.js";

const OWNER = "owner-cache-keepalive" as RuntimeRequest["ownerId"];
const AGENT = "agent-cache-keepalive" as RuntimeRequest["agentId"];
const MAIN = "thread-main";
const SENT = "2026-12-17T00:00:00.000Z";
const cleanups: (() => Promise<void>)[] = [];

let templateRoot: string;

beforeAll(async () => {
  templateRoot = await mkdtemp(path.join(tmpdir(), "himawari-cache-keepalive-template-"));
  const database = await openMigratedDatabase(path.join(templateRoot, "product.sqlite"));
  database.prepare("INSERT INTO owners (id, revision) VALUES (?, 0)").run(OWNER);
  database
    .prepare("INSERT INTO agents (id, owner_id, revision) VALUES (?, ?, 0)")
    .run(AGENT, OWNER);
  for (const thread of [MAIN, "thread-other"])
    database
      .prepare(
        `INSERT INTO threads (id, owner_id, agent_id, revision, status, created_at, updated_at)
         VALUES (?, ?, ?, 0, 'open', ?, ?)`,
      )
      .run(thread, OWNER, AGENT, SENT, SENT);
  database.pragma("wal_checkpoint(TRUNCATE)");
  database.close();
});

afterAll(async () => {
  await rm(templateRoot, { recursive: true });
});

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const replayed = {
  version: "cache-keepalive-request.v1",
  model: {
    api: "anthropic-messages",
    provider: "magpie",
    id: "claude-2/claude-sonnet-5-5",
    baseUrl: "http://magpie",
  },
  context: {
    systemPrompt: "你是 Himawari。",
    messages: [{ role: "user", content: "明天要带伞吗" }],
  },
  options: { cacheRetention: "long", maxTokens: 4096 },
  redactionRuleset: 3,
} as unknown as CacheKeepaliveSnapshot["request"];

function snapshot(overrides: Partial<CacheKeepaliveSnapshot> = {}): CacheKeepaliveSnapshot {
  return {
    modelRef: "magpie:claude-2/claude-sonnet-5-5",
    provider: "magpie",
    model: "claude-2/claude-sonnet-5-5",
    retentionMs: 3_600_000,
    promptTokens: 60_000,
    sentAt: SENT,
    nextAt: "2026-12-17T00:54:00.000Z",
    rewriteCostMicros: 1_000,
    compactAhead: false,
    request: replayed,
    ...overrides,
  };
}

const HISTORY = [{ role: "user", content: "明天要带伞吗" }];
const COMPACTED = [{ role: "compactionSummary", summary: "聊过天气。" }];
const compactedOutcome = (): IdleCompactionOutcome => ({
  outcome: "compacted",
  messages: COMPACTED,
  messagesLater: (history) => [...COMPACTED, ...history.slice(HISTORY.length)],
});
const HEAD: RuntimeHistoryReference = {
  runId: "run-latest" as RuntimeRequest["runId"],
  segmentId: "segment-latest",
  length: 1,
  dataClassification: "private",
};

interface IdleSteps {
  readonly compact?: (input: IdleCompactionInput) => Promise<IdleCompactionOutcome>;
  readonly cache?: () => Promise<CacheKeepaliveSnapshot | undefined>;
  readonly mainModel?: ProductionCacheKeepaliveOptions["mainModel"];
}

async function fixture(outcomes: CacheWarmOutcome[], idle: IdleSteps = {}) {
  const stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-cache-keepalive-"));
  await copyFile(path.join(templateRoot, "product.sqlite"), path.join(stateRoot, "product.sqlite"));
  const repository = await SqliteProductStateRepository.open({ stateRoot, minimumFreeBytes: 0 });
  cleanups.push(async () => {
    await repository.close();
    await rm(stateRoot, { recursive: true });
  });
  const clock = { now: SENT };
  let sequence = 0;
  const timers: { run: () => Promise<void>; delayMs: number; cancelled: boolean }[] = [];
  const warms: CacheWarmInput[] = [];
  const failures: unknown[] = [];
  const compactions: IdleCompactionInput[] = [];
  const saved: { base: RuntimeHistoryReference; messages: readonly unknown[] }[] = [];
  const observed: IdleCompactionObservation[] = [];
  const conversation = { messages: HISTORY as readonly unknown[], reference: HEAD };
  const beforeHistory: { wait?: () => Promise<void> } = {};
  const store = repository.cacheKeepalive();
  const create = () =>
    new ProductionCacheKeepalive({
      ownerId: OWNER,
      agentId: AGENT,
      store,
      payloads: repository.payloadStore(OWNER, AGENT),
      protector: new EnvelopePayloadProtector({
        keys: new InMemoryDevelopmentSecretSource({
          "keepalive-kek@v1": new Uint8Array(32).fill(5),
        }),
        activeKey: { keyRef: "keepalive-kek", kekVersion: "v1", dekVersion: "dek-v1" },
      }),
      ids: { next: (namespace) => `${namespace}-${++sequence}` },
      now: () => clock.now,
      assertActive: async () => undefined,
      authority: () => ({
        fence: { deploymentId: "deployment-cache" as never, authorityEpoch: 1, fencingToken: 1 },
        lease: { leaseId: "lease-cache" as never, fencingToken: 1 },
      }),
      executionLease: (threadId) =>
        Object.freeze({
          executionLeaseId: `cache-keepalive:${threadId}` as never,
          expectedLeaseRevision: 0,
          authorityLeaseId: "lease-cache" as never,
          authorityFencingToken: 1,
          deploymentId: "deployment-cache" as never,
          authorityEpoch: 1,
          fencingToken: 1,
          consumerId: "instance-cache",
        }),
      warm: async (input) => {
        warms.push(input);
        const outcome = outcomes.shift();
        if (outcome === undefined) throw new Error("unexpected warm-up");
        return outcome;
      },
      idleCompaction: {
        history: async () => {
          await beforeHistory.wait?.();
          return { ...conversation, coveredRunIds: [] };
        },
        compact: async (input) => {
          compactions.push(input);
          return idle.compact ? idle.compact(input) : { outcome: "not_needed" };
        },
        save: async (base, messages) => {
          saved.push({ base, messages });
        },
        cache: async () => idle.cache?.(),
        onOutcome: (observation) => observed.push(observation),
      },
      ...(idle.mainModel ? { mainModel: idle.mainModel } : {}),
      onFailure: (error) => failures.push(error),
      setTimer: (run, delayMs) => {
        const timer = { run, delayMs, cancelled: false };
        timers.push(timer);
        return {
          cancel: () => {
            timer.cancelled = true;
          },
        };
      },
    });
  const request = (threadId: string) =>
    ({
      ownerId: OWNER,
      agentId: AGENT,
      threadId,
      runId: "run-later",
      dataClassification: "private",
    }) as unknown as RuntimeRequest;
  const due = () => timers.filter(({ cancelled }) => !cancelled);
  const fire = async (at: string) => {
    const [next, ...others] = due();
    expect(others).toEqual([]);
    if (next === undefined) throw new Error("nothing scheduled");
    next.cancelled = true;
    clock.now = at;
    await next.run();
  };
  return {
    create,
    store,
    warms,
    failures,
    request,
    due,
    fire,
    clock,
    beforeHistory,
    compactions,
    saved,
    observed,
    conversation,
  };
}

const scope = { ownerId: OWNER, agentId: AGENT };
const minutesAfter = (start: string, minutes: number) =>
  new Date(Date.parse(start) + minutes * 60_000).toISOString();

describe("[ADR-0339-D3] keeping the main thread's cache warm between turns", () => {
  it("replays the stored request at nine tenths of the retention until the keepalive has cost one rewrite", async () => {
    const warmed = { outcome: "warmed", costMicros: 400 } as const;
    const { create, store, warms, failures, request, due, fire } = await fixture([
      warmed,
      warmed,
      warmed,
    ]);
    const keepalive = create();
    await keepalive.start();
    await keepalive.remember(request(MAIN), snapshot());
    expect(due().map(({ delayMs }) => delayMs)).toEqual([3_240_000]);
    await fire(minutesAfter(SENT, 54));
    expect(warms).toHaveLength(1);
    expect(warms[0]).toMatchObject({
      threadId: MAIN,
      modelRef: "magpie:claude-2/claude-sonnet-5-5",
      dataClassification: "private",
      request: replayed,
    });
    expect(await store.active(scope)).toMatchObject([
      { spentMicros: 400, warmCount: 1, nextAt: minutesAfter(SENT, 108) },
    ]);
    await fire(minutesAfter(SENT, 108));
    await fire(minutesAfter(SENT, 162));
    expect(await store.active(scope)).toMatchObject([{ spentMicros: 1_200, warmCount: 3 }]);
    await fire(minutesAfter(SENT, 216));
    expect(warms).toHaveLength(3);
    expect(await store.active(scope)).toEqual([]);
    expect(due()).toEqual([]);
    expect(failures).toEqual([]);
    await keepalive.stop();
  });

  it("[I-261216-3h52] tells the next turn the cache stays warm until one retention after the last replay", async () => {
    const { create, request, fire } = await fixture([{ outcome: "warmed", costMicros: 400 }]);
    const keepalive = create();
    await keepalive.start();
    await keepalive.remember(request(MAIN), snapshot());
    expect(await keepalive.keptWarmUntil(request(MAIN))).toBe(Date.parse(minutesAfter(SENT, 60)));
    await fire(minutesAfter(SENT, 54));
    expect(await keepalive.keptWarmUntil(request(MAIN))).toBe(Date.parse(minutesAfter(SENT, 114)));
    await keepalive.stop();
  });

  it("REVERSE: says nothing is kept warm once the keepalive stopped, or for a thread it never kept", async () => {
    const { create, request, fire } = await fixture([
      { outcome: "stop", reason: "not_read_from_cache", costMicros: 700 },
    ]);
    const keepalive = create();
    await keepalive.start();
    await keepalive.remember(request(MAIN), snapshot());
    expect(await keepalive.keptWarmUntil(request("thread-other"))).toBeUndefined();
    await fire(minutesAfter(SENT, 54));
    expect(await keepalive.keptWarmUntil(request(MAIN))).toBeUndefined();
    await keepalive.stop();
  });

  it("after a restart resumes at the recorded time, but does not pay for a cache that already expired", async () => {
    const { create, warms, request, due, fire, store } = await fixture([
      { outcome: "warmed", costMicros: 400 },
    ]);
    const before = create();
    await before.remember(request(MAIN), snapshot());
    await before.stop();
    const after = create();
    await after.start();
    expect(due().map(({ delayMs }) => delayMs)).toEqual([3_240_000]);
    await fire(minutesAfter(SENT, 58));
    expect(warms).toEqual([]);
    expect(await store.active(scope)).toEqual([]);
    await after.stop();
  });

  it("stops for good once a replay is not read from the cache, counting what it cost", async () => {
    const { create, warms, request, due, fire, store } = await fixture([
      { outcome: "stop", reason: "not_read_from_cache", costMicros: 700 },
    ]);
    const keepalive = create();
    await keepalive.start();
    await keepalive.remember(request(MAIN), snapshot());
    await fire(minutesAfter(SENT, 54));
    expect(warms).toHaveLength(1);
    expect(await store.active(scope)).toEqual([]);
    expect(due()).toEqual([]);
    await keepalive.stop();
  });

  it("never replays a request again once the model behind it changed", async () => {
    const { create, warms, request, due, fire, store } = await fixture([
      { outcome: "stop", reason: "model_changed" },
    ]);
    const keepalive = create();
    await keepalive.start();
    await keepalive.remember(request(MAIN), snapshot());
    await fire(minutesAfter(SENT, 54));
    expect(warms).toHaveLength(1);
    expect(await store.active(scope)).toEqual([]);
    expect(due()).toEqual([]);
    await keepalive.stop();
  });

  it("keeps only the newest main-thread request warm: the next turn replaces it and another thread supersedes it", async () => {
    const { create, request, due, store } = await fixture([]);
    const keepalive = create();
    await keepalive.start();
    await keepalive.remember(request(MAIN), snapshot());
    await keepalive.remember(
      request(MAIN),
      snapshot({ sentAt: minutesAfter(SENT, 10), nextAt: minutesAfter(SENT, 64) }),
    );
    expect(due().map(({ delayMs }) => delayMs)).toEqual([3_840_000]);
    await keepalive.remember(request("thread-other"), snapshot());
    expect((await store.active(scope)).map(({ threadId }) => threadId)).toEqual(["thread-other"]);
    expect(due()).toHaveLength(1);
    await keepalive.stop();
  });
});

describe("[ADR-0387-D1] the main thread compacts while you are away", () => {
  const smaller = () =>
    snapshot({
      promptTokens: 70_000,
      sentAt: minutesAfter(SENT, 55),
      nextAt: minutesAfter(SENT, 109),
    });

  it("compacts instead of the first warm-up, saves the shorter history and keeps that one warm", async () => {
    const f = await fixture([{ outcome: "warmed", costMicros: 7 }], {
      compact: async () => compactedOutcome(),
      cache: async () => smaller(),
    });
    const keepalive = f.create();
    await keepalive.start();
    await keepalive.remember(f.request(MAIN), snapshot({ promptTokens: 160_000 }));
    await f.fire(minutesAfter(SENT, 54));
    expect(f.compactions).toHaveLength(1);
    expect(f.compactions[0]).toMatchObject({
      threadId: MAIN,
      history: HISTORY,
      promptTokens: 160_000,
      request: replayed,
    });
    expect(f.warms).toEqual([]);
    expect(f.saved).toEqual([{ base: HEAD, messages: COMPACTED }]);
    expect(f.observed).toMatchObject([
      { outcome: "compacted", promptTokens: 160_000, promptTokensAfter: 70_000 },
    ]);
    expect(await f.store.active(scope)).toMatchObject([
      { promptTokens: 70_000, warmCount: 0, nextAt: minutesAfter(SENT, 109) },
    ]);
    expect(f.due()).toHaveLength(1);
    expect(f.failures).toEqual([]);
    await keepalive.stop();
  });

  it("[ADR-0396-D1] shortens and warms the conversation on the model that answered in it", async () => {
    const f = await fixture([{ outcome: "warmed", costMicros: 7 }]);
    const keepalive = f.create();
    await keepalive.start();
    await keepalive.remember(f.request(MAIN), snapshot({ modelRef: "magpie:answered-here" }));
    await f.fire(minutesAfter(SENT, 54));
    expect(f.compactions.map(({ modelRef }) => modelRef)).toEqual(["magpie:answered-here"]);
    expect(f.warms.map(({ modelRef }) => modelRef)).toEqual(["magpie:answered-here"]);
    expect(f.failures).toEqual([]);
    await keepalive.stop();
  });

  it("REVERSE: a conversation that does not need it is only warmed, and is not asked again", async () => {
    const warmed = { outcome: "warmed", costMicros: 7 } as const;
    const f = await fixture([warmed, warmed]);
    const keepalive = f.create();
    await keepalive.start();
    await keepalive.remember(f.request(MAIN), snapshot());
    await f.fire(minutesAfter(SENT, 54));
    await f.fire(minutesAfter(SENT, 108));
    expect(f.compactions).toHaveLength(1);
    expect(f.warms).toHaveLength(2);
    expect(f.saved).toEqual([]);
    await keepalive.stop();
  });

  it("gives up the moment a new turn starts and leaves the history as it was", async () => {
    let started: () => void = () => undefined;
    const running = new Promise<void>((resolve) => {
      started = resolve;
    });
    const f = await fixture([], {
      compact: (input) =>
        new Promise((resolve) => {
          input.signal?.addEventListener("abort", () => resolve({ outcome: "abandoned" }));
          started();
        }),
    });
    const keepalive = f.create();
    await keepalive.start();
    await keepalive.remember(f.request(MAIN), snapshot({ promptTokens: 160_000 }));
    const firing = f.fire(minutesAfter(SENT, 54));
    await running;
    const ended = keepalive.turnStarted(f.request(MAIN));
    await firing;
    ended();
    expect(f.saved).toEqual([]);
    expect(f.warms).toEqual([]);
    expect(f.observed).toMatchObject([{ outcome: "abandoned" }]);
    expect(f.failures).toEqual([]);
    await keepalive.stop();
  });

  it("[ADR-0375-D6] stops for a deletion, says when nothing is being written, and compacts again after", async () => {
    let started: () => void = () => undefined;
    const running = new Promise<void>((resolve) => {
      started = resolve;
    });
    let giveUp: () => void = () => undefined;
    const f = await fixture([{ outcome: "stop", reason: "failed", costMicros: 1 }], {
      compact: () =>
        new Promise((resolve) => {
          giveUp = () => resolve(compactedOutcome());
          started();
        }),
    });
    const keepalive = f.create();
    await keepalive.start();
    await keepalive.remember(f.request(MAIN), snapshot({ promptTokens: 160_000 }));
    const firing = f.fire(minutesAfter(SENT, 54));
    await running;
    const pause = keepalive.pauseCompaction();
    expect(pause.stillWriting([])).toBe(true);
    giveUp();
    await firing;
    expect(pause.stillWriting([])).toBe(false);
    expect(f.saved).toEqual([]);
    const ended = keepalive.turnStarted(f.request(MAIN));
    expect(pause.stillWriting(["run-later"])).toBe(true);
    expect(pause.stillWriting(["run-elsewhere"])).toBe(false);
    ended();
    expect(pause.stillWriting(["run-later"])).toBe(false);
    await keepalive.remember(f.request(MAIN), snapshot({ promptTokens: 160_000 }));
    await f.fire(minutesAfter(SENT, 54));
    expect(f.compactions).toHaveLength(1);
    pause.end();
    await keepalive.remember(f.request(MAIN), snapshot({ promptTokens: 160_000 }));
    const again = f.fire(minutesAfter(SENT, 54));
    await Promise.resolve();
    await expect.poll(() => f.compactions.length).toBe(2);
    giveUp();
    await again;
    await keepalive.stop();
  });

  describe("on a model that never says how long it keeps its cache", () => {
    const unstated = (overrides: Partial<CacheKeepaliveSnapshot> = {}) =>
      snapshot({
        modelRef: "magpie:opencode-go/deepseek-v4.1-flash",
        model: "opencode-go/deepseek-v4.1-flash",
        promptTokens: 230_000,
        rewriteCostMicros: 0,
        request: { ...replayed, keepWarm: false },
        ...overrides,
      });
    const compacts: IdleSteps = {
      compact: async () => compactedOutcome(),
      cache: async () => {
        throw new Error("paid to cache a conversation nobody can keep warm");
      },
    };

    it("compacts after 54 quiet minutes, saves the shorter history and pays for nothing else", async () => {
      const f = await fixture([], compacts);
      const keepalive = f.create();
      await keepalive.start();
      await keepalive.remember(f.request(MAIN), unstated());
      expect(f.due().map(({ delayMs }) => delayMs)).toEqual([3_240_000]);
      await f.fire(minutesAfter(SENT, 54));
      expect(f.compactions).toMatchObject([{ threadId: MAIN, promptTokens: 230_000 }]);
      expect(f.saved).toEqual([{ base: HEAD, messages: COMPACTED }]);
      expect(f.observed).toMatchObject([{ outcome: "compacted", promptTokens: 230_000 }]);
      expect(f.warms).toEqual([]);
      expect(f.failures).toEqual([]);
      expect(await f.store.active(scope)).toEqual([]);
      expect(f.due()).toEqual([]);
      await keepalive.stop();
    });

    it("still compacts when a release kept the service down past the hour", async () => {
      const f = await fixture([], compacts);
      const before = f.create();
      await before.remember(f.request(MAIN), unstated());
      await before.stop();
      const after = f.create();
      await after.start();
      await f.fire(minutesAfter(SENT, 90));
      expect(f.saved).toHaveLength(1);
      await after.stop();
    });

    it("counts the quiet time again from a message that arrived in the 53rd minute", async () => {
      const f = await fixture([], compacts);
      const keepalive = f.create();
      await keepalive.start();
      await keepalive.remember(f.request(MAIN), unstated());
      f.clock.now = minutesAfter(SENT, 53);
      await keepalive.remember(
        f.request(MAIN),
        unstated({ sentAt: minutesAfter(SENT, 53), nextAt: minutesAfter(SENT, 107) }),
      );
      expect(f.due().map(({ delayMs }) => delayMs)).toEqual([3_240_000]);
      expect(f.compactions).toEqual([]);
      await keepalive.stop();
    });

    it.each([
      ["does not need it", { outcome: "not_needed" } as const],
      ["could not be summarized", { outcome: "failed", reason: "summary_empty" } as const],
    ])(
      "REVERSE: a conversation that %s is left as it was and never warmed",
      async (_name, outcome) => {
        const f = await fixture([], { compact: async () => outcome });
        const keepalive = f.create();
        await keepalive.start();
        await keepalive.remember(f.request(MAIN), unstated());
        await f.fire(minutesAfter(SENT, 54));
        expect(f.saved).toEqual([]);
        expect(f.warms).toEqual([]);
        expect(f.failures).toEqual([]);
        expect(f.due()).toEqual([]);
        await keepalive.stop();
      },
    );

    it("REVERSE: neither compacts nor warms while a turn is still running", async () => {
      const f = await fixture([], compacts);
      const keepalive = f.create();
      await keepalive.start();
      await keepalive.remember(f.request(MAIN), unstated());
      keepalive.turnStarted(f.request(MAIN));
      await f.fire(minutesAfter(SENT, 54));
      expect(f.compactions).toEqual([]);
      expect(f.warms).toEqual([]);
      expect(f.failures).toEqual([]);
      await keepalive.stop();
    });
  });

  it("REVERSE: does not compact while a turn is still running", async () => {
    const f = await fixture([{ outcome: "warmed", costMicros: 7 }]);
    const keepalive = f.create();
    await keepalive.start();
    await keepalive.remember(f.request(MAIN), snapshot({ promptTokens: 160_000 }));
    keepalive.turnStarted(f.request(MAIN));
    await f.fire(minutesAfter(SENT, 54));
    expect(f.compactions).toEqual([]);
    expect(f.warms).toHaveLength(1);
    await keepalive.stop();
  });

  it("still warms the old conversation when the summary fails", async () => {
    const f = await fixture([{ outcome: "warmed", costMicros: 7 }], {
      compact: async () => ({ outcome: "failed", reason: "summary_empty" }),
    });
    const keepalive = f.create();
    await keepalive.start();
    await keepalive.remember(f.request(MAIN), snapshot({ promptTokens: 160_000 }));
    await f.fire(minutesAfter(SENT, 54));
    expect(f.saved).toEqual([]);
    expect(f.warms).toHaveLength(1);
    expect(f.observed).toMatchObject([{ outcome: "failed", reason: "summary_empty" }]);
    await keepalive.stop();
  });

  it("stops replaying the old conversation when the shorter one could not be cached", async () => {
    const f = await fixture([], {
      compact: async () => compactedOutcome(),
    });
    const keepalive = f.create();
    await keepalive.start();
    await keepalive.remember(f.request(MAIN), snapshot({ promptTokens: 160_000 }));
    await f.fire(minutesAfter(SENT, 54));
    expect(f.saved).toHaveLength(1);
    expect(await f.store.active(scope)).toEqual([]);
    expect(f.warms).toEqual([]);
    await keepalive.stop();
  });

  it("[ADR-0396-D4] when the automatic model changes after compacting, the old model's cache is not paid for again", async () => {
    const asked: string[] = [];
    const cached: string[] = [];
    const f = await fixture([], {
      compact: async () => compactedOutcome(),
      cache: async () => {
        cached.push("cache");
        return smaller();
      },
      mainModel: {
        consider: async () => {
          asked.push("consider");
        },
        afterCompaction: async (compactedOn) => {
          asked.push(compactedOn);
          return true;
        },
      },
    });
    const keepalive = f.create();
    await keepalive.start();
    await keepalive.remember(f.request(MAIN), snapshot({ promptTokens: 160_000 }));
    await f.fire(minutesAfter(SENT, 54));
    expect(asked).toEqual(["consider", "magpie:claude-2/claude-sonnet-5-5"]);
    expect(f.saved).toHaveLength(1);
    expect(cached).toEqual([]);
    expect(await f.store.active(scope)).toEqual([]);
    await keepalive.stop();
  });

  it("[ADR-0396-D4] says the history is cached while a turn runs or the last request is still kept, and not after", async () => {
    const f = await fixture([]);
    const keepalive = f.create();
    expect(await keepalive.historyStillCached()).toBe(false);
    const ended = keepalive.turnStarted(f.request(MAIN));
    expect(await keepalive.historyStillCached()).toBe(true);
    ended();
    await keepalive.remember(f.request(MAIN), snapshot());
    f.clock.now = minutesAfter(SENT, 59);
    expect(await keepalive.historyStillCached()).toBe(true);
    f.clock.now = minutesAfter(SENT, 60);
    expect(await keepalive.historyStillCached()).toBe(false);
    await keepalive.stop();
  });
});

describe("[ADR-0410-D3] the main thread is summarized behind the chat, which never stops for it", () => {
  const large = (overrides: Partial<CacheKeepaliveSnapshot> = {}) =>
    snapshot({
      modelRef: "magpie:opencode-go/deepseek-v4.1-flash",
      model: "opencode-go/deepseek-v4.1-flash",
      promptTokens: 250_000,
      compactAhead: true,
      request: { ...replayed, keepWarm: false },
      ...overrides,
    });
  const said = (content: string) => ({ role: "user", content });

  async function writing(outcome: () => IdleCompactionOutcome = compactedOutcome) {
    const summaries: { finish: () => void; signal: AbortSignal | undefined }[] = [];
    const f = await fixture([], {
      compact: (input) =>
        new Promise((resolve) => {
          input.signal?.addEventListener("abort", () => resolve({ outcome: "abandoned" }));
          summaries.push({ finish: () => resolve(outcome()), signal: input.signal });
        }),
    });
    const keepalive = f.create();
    await keepalive.start();
    const talk = (words: string) => {
      const ended = keepalive.turnStarted(f.request(MAIN));
      return async (remembered: CacheKeepaliveSnapshot | undefined) => {
        f.conversation.messages = [...f.conversation.messages, said(words)];
        if (remembered) await keepalive.remember(f.request(MAIN), remembered);
        ended();
      };
    };
    return { ...f, keepalive, summaries, talk };
  }

  it("starts when a round ends near the line, lets two messages through meanwhile and keeps their words after the summary", async () => {
    const f = await writing();
    await f.talk("第一句")(large());
    await expect.poll(() => f.summaries.length).toBe(1);
    expect(f.compactions).toMatchObject([{ threadId: MAIN, ahead: true, promptTokens: 250_000 }]);
    await f.talk("写摘要时说的第一条")(large({ promptTokens: 255_000 }));
    const second = f.talk("写摘要时说的第二条");
    expect(f.summaries[0]?.signal?.aborted).toBe(false);
    f.summaries[0]?.finish();
    await new Promise((resolve) => setImmediate(resolve));
    expect(f.saved).toEqual([]);
    await second(large({ promptTokens: 260_000 }));
    await expect.poll(() => f.saved.length).toBe(1);
    expect(f.saved[0]?.messages).toEqual([
      ...COMPACTED,
      said("第一句"),
      said("写摘要时说的第一条"),
      said("写摘要时说的第二条"),
    ]);
    await expect.poll(() => f.observed).toMatchObject([{ when: "ahead", outcome: "compacted" }]);
    expect(f.summaries).toHaveLength(1);
    expect(await f.store.active(scope)).toEqual([]);
    expect(f.failures).toEqual([]);
    await f.keepalive.stop();
  });

  it("swaps at once when nobody is talking", async () => {
    const f = await writing();
    await f.talk("第一句")(large());
    await expect.poll(() => f.summaries.length).toBe(1);
    f.summaries[0]?.finish();
    await expect.poll(() => f.saved.length).toBe(1);
    await f.keepalive.stop();
  });

  it("does not wait for an older round that went on in the background", async () => {
    const f = await writing();
    const longJob = f.talk("做一件很久的事");
    await f.talk("顺便问一句")(large());
    await expect.poll(() => f.summaries.length).toBe(1);
    f.summaries[0]?.finish();
    await expect.poll(() => f.saved.length).toBe(1);
    await longJob(undefined);
    await f.keepalive.stop();
  });

  it("puts the same summary in again when the next round had already read the long history", async () => {
    const f = await writing();
    await f.talk("第一句")(large());
    await expect.poll(() => f.summaries.length).toBe(1);
    f.summaries[0]?.finish();
    await expect.poll(() => f.saved.length).toBe(1);
    await f.talk("已经带着旧对话发出去的一句")(large({ promptTokens: 256_000 }));
    await expect.poll(() => f.saved.length).toBe(2);
    expect(f.saved[1]?.messages.at(-1)).toEqual(said("已经带着旧对话发出去的一句"));
    expect(f.summaries).toHaveLength(1);
    await f.talk("换上以后的一句")(large({ promptTokens: 90_000, compactAhead: false }));
    await new Promise((resolve) => setImmediate(resolve));
    expect(f.saved).toHaveLength(2);
    await f.keepalive.stop();
  });

  it("[ADR-0375-D6] a deletion throws away what was being summarized, finished or not, and starts none until it is over", async () => {
    const f = await writing();
    await f.talk("第一句")(large());
    await expect.poll(() => f.summaries.length).toBe(1);
    const first = f.keepalive.pauseCompaction();
    expect(f.summaries[0]?.signal?.aborted).toBe(true);
    await f.talk("删除时说的一句")(large());
    await new Promise((resolve) => setImmediate(resolve));
    expect(f.summaries).toHaveLength(1);
    first.end();
    const next = f.talk("第二句");
    await f.keepalive.remember(f.request(MAIN), large());
    await expect.poll(() => f.summaries.length).toBe(2);
    f.summaries[1]?.finish();
    await new Promise((resolve) => setImmediate(resolve));
    f.keepalive.pauseCompaction().end();
    await next(undefined);
    await new Promise((resolve) => setImmediate(resolve));
    expect(f.saved).toEqual([]);
    expect(f.failures).toEqual([]);
    await f.keepalive.stop();
  });

  it("[ADR-0375-D6] a deletion stops a finished summary on its way in, and waits until it let go", async () => {
    const f = await writing();
    await f.talk("第一句")(large());
    await expect.poll(() => f.summaries.length).toBe(1);
    let read: () => void = () => undefined;
    let reading = false;
    f.beforeHistory.wait = () => {
      reading = true;
      return new Promise<void>((resolve) => {
        read = resolve;
      });
    };
    f.summaries[0]?.finish();
    await expect.poll(() => reading).toBe(true);
    const pause = f.keepalive.pauseCompaction();
    expect(pause.stillWriting([])).toBe(true);
    read();
    await expect.poll(() => pause.stillWriting([])).toBe(false);
    expect(f.saved).toEqual([]);
    pause.end();
    await f.keepalive.stop();
  });

  it("REVERSE: writes nothing while the conversation is short of the line", async () => {
    const f = await writing();
    await f.talk("第一句")(large({ promptTokens: 200_000, compactAhead: false }));
    await new Promise((resolve) => setImmediate(resolve));
    expect(f.compactions).toEqual([]);
    await f.keepalive.stop();
  });

  it("REVERSE: leaves the history alone when the summary fails and tries again after the next round", async () => {
    const f = await writing(() => ({ outcome: "failed", reason: "summary_empty" }));
    await f.talk("第一句")(large());
    await expect.poll(() => f.summaries.length).toBe(1);
    f.summaries[0]?.finish();
    await expect
      .poll(() => f.observed)
      .toMatchObject([{ when: "ahead", outcome: "failed", reason: "summary_empty" }]);
    expect(f.saved).toEqual([]);
    await f.talk("第二句")(large());
    await expect.poll(() => f.summaries.length).toBe(2);
    await f.keepalive.stop();
  });

  it("REVERSE: throws the summary away when the history was already shortened another way", async () => {
    const f = await writing(() => ({
      outcome: "compacted",
      messages: COMPACTED,
      messagesLater: () => undefined,
    }));
    await f.talk("第一句")(large());
    await expect.poll(() => f.summaries.length).toBe(1);
    f.summaries[0]?.finish();
    await new Promise((resolve) => setImmediate(resolve));
    expect(f.saved).toEqual([]);
    expect(f.failures).toEqual([]);
    await f.keepalive.stop();
  });
});
