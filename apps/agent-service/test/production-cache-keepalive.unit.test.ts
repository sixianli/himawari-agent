import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { RuntimeRequest } from "@himawari-agent/application";
import {
  applyMigrations,
  loadBundledMigrations,
  openQualifiedDatabase,
  SqliteProductStateRepository,
} from "@himawari-agent/persistence-sqlite";
import {
  EnvelopePayloadProtector,
  InMemoryDevelopmentSecretSource,
} from "@himawari-agent/platform-node";
import type {
  CacheKeepaliveSnapshot,
  CacheWarmInput,
  CacheWarmOutcome,
} from "@himawari-agent/runtime-pi";
import { afterEach, describe, expect, it } from "vitest";
import { ProductionCacheKeepalive } from "../src/production-cache-keepalive.js";

const OWNER = "owner-cache-keepalive" as RuntimeRequest["ownerId"];
const AGENT = "agent-cache-keepalive" as RuntimeRequest["agentId"];
const MAIN = "thread-main";
const SENT = "2026-12-17T00:00:00.000Z";
const cleanups: (() => Promise<void>)[] = [];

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
    request: replayed,
    ...overrides,
  };
}

async function fixture(outcomes: CacheWarmOutcome[]) {
  const stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-cache-keepalive-"));
  const database = openQualifiedDatabase(path.join(stateRoot, "product.sqlite"));
  applyMigrations(database, await loadBundledMigrations());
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
  database.close();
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
  return { create, store, warms, failures, request, due, fire, clock };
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
