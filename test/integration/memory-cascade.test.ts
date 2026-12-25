import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  claimFromRunExecutionLease,
  DurableMemoryService,
  fixedTimeZone,
  IMPORT_DUPLICATE_DEFAULTS,
  type OwnerTimeZoneReader,
  type ProductMemoryRecord,
  type RuntimeRequest,
} from "@himawari-agent/application";
import {
  createAgentId,
  createAuthorityLeaseId,
  createDeploymentId,
  createOwnerId,
  createRunExecutionLeaseId,
  createRunId,
  createThreadId,
  type ProductAuthorityFence,
} from "@himawari-agent/domain";
import { type Embedder, HybridMemoryProvider } from "@himawari-agent/memory-engine";
import {
  openQualifiedDatabase,
  SqliteProductStateRepository,
} from "@himawari-agent/persistence-sqlite";
import { openMigratedDatabase } from "@himawari-agent/persistence-sqlite/test-support";
import {
  MEMORY_CASCADE,
  MEMORY_CASCADE_IMPORTED,
  MEMORY_CASCADE_RULES,
  MEMORY_IMPORT_SPLIT,
} from "@himawari-agent/prompt-catalog";
import { createReferenceAdapterSet } from "@himawari-agent/testing";
import { afterEach, describe, expect, it } from "vitest";
import { BudgetedModel } from "../../apps/agent-service/src/budgeted-model.js";
import {
  type MemoryBackgroundSettings,
  type MemoryBackgroundWork,
  type MemoryWorkRequest,
  ProductionMemoryBackground,
} from "../../apps/agent-service/src/production-memory-background.ts";
import {
  type MemoryBackgroundAnnouncement,
  type MemoryBackgroundHealth,
  MemoryBackgroundMonitor,
} from "../../apps/agent-service/src/production-memory-background-status.ts";
import { memoryBatchAdmission } from "../../apps/agent-service/src/production-memory-batch-admission.ts";
import {
  captureErrorCode,
  type MemoryCaptureCall,
  MemoryModelNotChargedError,
} from "../../apps/agent-service/src/production-memory-candidates.ts";
import {
  type CascadeSettings,
  DEFAULT_CASCADE_SETTINGS,
  ProductionMemoryCascade,
} from "../../apps/agent-service/src/production-memory-cascade.ts";
import { ProductionMemoryClassifier } from "../../apps/agent-service/src/production-memory-classification.ts";
import { ProductionMemoryControl } from "../../apps/agent-service/src/production-memory-control.ts";
import { undoMemoryChangeBatch } from "../../apps/agent-service/src/production-memory-dream.ts";
import { ProductionImportDuplicateChecker } from "../../apps/agent-service/src/production-memory-import-duplicates.ts";
import { memoryNoticesReader } from "../../apps/agent-service/src/production-memory-notices.ts";
import { ProductionMemoryWriter } from "../../apps/agent-service/src/production-memory-write.ts";
import {
  auxiliaryModelResponse as answered,
  auxiliaryModelComposition,
} from "../../apps/agent-service/test/auxiliary-model-composition.fixture.js";
import { unreportedTimeZone } from "../fixtures/unreported-time-zone.ts";
import { useSqliteContractExecution } from "./sqlite-contract-execution.fixture.ts";

const OWNER_ID = createOwnerId("owner-memory-cascade");
const AGENT_ID = createAgentId("agent-memory-cascade");
const THREAD_ID = createThreadId("thread-memory-cascade");
const scope = { ownerId: OWNER_ID, agentId: AGENT_ID };
const TIME_ZONE = "Asia/Tokyo";
const NOW = "2026-12-04T03:00:00.000Z";
const OLD_WORDS = "我一直住在大阪的天王寺区，周末常去大阪城公园跑步，我女儿在大阪的小学上二年级";
const NEW_WORDS = "我下个月就要搬到东京去住了";

const DEPLOYMENT_ID = createDeploymentId("deployment-memory-cascade");
const AUTHORITY_LEASE_ID = createAuthorityLeaseId("lease-memory-cascade");
const RUN_ID = createRunId("run-cascade");
const AUTHORITY: ProductAuthorityFence = {
  deploymentId: DEPLOYMENT_ID,
  authorityEpoch: 1,
  fencingToken: 1,
};
const AUTHORITY_LEASE = { leaseId: AUTHORITY_LEASE_ID, fencingToken: 1 };
const FAR_FUTURE = "2999-12-31T23:59:59.999Z";
const MORE_REFUSALS_THAN_PAID_TRIES = 40;
const PRICING = { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 };

const embedder: Embedder = {
  model: "fixture-embedding",
  dimensions: 2,
  embedQuery: async () => new Float32Array([1, 0]),
  embedDocument: async () => new Float32Array([1, 0]),
};

describe("[ADR-0318-cascade] a changed memory carries its consequences to derived and related memories as one undoable batch", () => {
  useSqliteContractExecution("direct");
  const directories: string[] = [];
  const closers: (() => Promise<void>)[] = [];
  afterEach(async () => {
    await Promise.all(closers.splice(0).map((close) => close()));
    await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
  });

  async function fixture(
    settings: Partial<CascadeSettings> = {},
    timeZone: OwnerTimeZoneReader = fixedTimeZone(TIME_ZONE),
  ) {
    const stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-memory-cascade-"));
    directories.push(stateRoot);
    const databasePath = path.join(stateRoot, "product.sqlite");
    const database = await openMigratedDatabase(databasePath);
    database.prepare("INSERT INTO owners (id, revision) VALUES (?, 0)").run(OWNER_ID);
    database
      .prepare("INSERT INTO agents (id, owner_id, revision) VALUES (?, ?, 0)")
      .run(AGENT_ID, OWNER_ID);
    database
      .prepare(
        `INSERT INTO threads (id, owner_id, agent_id, revision, status, created_at, updated_at, message_watermark)
        VALUES (?, ?, ?, 1, 'open', ?, ?, 1)`,
      )
      .run(THREAD_ID, OWNER_ID, AGENT_ID, NOW, NOW);
    database
      .prepare(
        `INSERT INTO deployments (
          id, owner_id, agent_id, revision, status, authority_epoch, fencing_token
        ) VALUES (?, ?, ?, 0, 'active', 1, 1)`,
      )
      .run(DEPLOYMENT_ID, OWNER_ID, AGENT_ID);
    database
      .prepare(
        `INSERT INTO authority_leases (
          id, owner_id, agent_id, deployment_id, holder_id, authority_epoch,
          fencing_token, acquired_at, expires_at, released_at
        ) VALUES (?, ?, ?, ?, 'holder-memory-cascade', 1, 1, ?, ?, NULL)`,
      )
      .run(AUTHORITY_LEASE_ID, OWNER_ID, AGENT_ID, DEPLOYMENT_ID, NOW, FAR_FUTURE);
    database
      .prepare(
        `INSERT INTO payloads (
          ref, owner_id, agent_id, classification, storage_kind, ciphertext,
          content_digest, lifecycle_state, created_at, content_type
        ) VALUES ('payload-memory-cascade', ?, ?, 'private', 'sqlite_blob', X'00',
          'sha256:memory-cascade', 'active', ?, 'application/octet-stream')`,
      )
      .run(OWNER_ID, AGENT_ID, NOW);
    database
      .prepare(
        `INSERT INTO triggers (
          id, owner_id, agent_id, thread_id, idempotency_key, source_type,
          source_id, payload_ref, source_proof_ref, occurred_at
        ) VALUES ('trigger-memory-cascade', ?, ?, NULL, 'trigger-memory-cascade',
          'schedule', 'memory-cascade', 'payload-memory-cascade', 'proof-memory-cascade', ?)`,
      )
      .run(OWNER_ID, AGENT_ID, NOW);
    database
      .prepare(
        `INSERT INTO runs (
          id, owner_id, agent_id, thread_id, session_id, trigger_id, revision,
          status, created_at, updated_at
        ) VALUES (?, ?, ?, NULL, 'session-memory-cascade', 'trigger-memory-cascade',
          1, 'accepted', ?, ?)`,
      )
      .run(RUN_ID, OWNER_ID, AGENT_ID, NOW, NOW);
    database.close();
    let now = NOW;
    const clock = { now: () => now };
    const protector = createReferenceAdapterSet().payloadProtector;
    const repository = await SqliteProductStateRepository.open({
      stateRoot,
      minimumFreeBytes: 0,
      now: () => NOW,
    });
    closers.push(() => repository.close());
    const payloads = repository.payloadStore(OWNER_ID, AGENT_ID);
    const read = async (ref: string) => {
      const payload = await payloads.get(ref as never);
      if (!payload) return undefined;
      return new TextDecoder().decode(await protector.unprotect({ ...scope, payload }));
    };
    const provider = new HybridMemoryProvider({
      index: repository.memoryIndex(),
      embedder,
      embeddableClassifications: ["public", "private", "sensitive"],
      minimumSimilarity: 0.3,
      now: () => NOW,
    });
    const state = repository.productMemoryState();
    const memory = new DurableMemoryService({
      state,
      jobs: repository.memoryProjectionJobs(),
      provider,
      content: { readText: async (ref) => (await read(ref)) ?? "" },
      workerId: "memory-cascade-worker",
      now: () => NOW,
    });
    const writer = new ProductionMemoryWriter({
      configuration: scope,
      memory,
      state,
      book: repository.memoryBook(),
      threads: repository.threadRepository(),
      payloads,
      protector,
      clock,
      limits: { maximumCharacters: 300, maximumWritesPerRun: 50 },
      ledger: repository.decisionLedger(),
    });
    const prompts: string[] = [];
    const calls: MemoryCaptureCall[] = [];
    let answer = '{"changes":[]}';
    let refusals = 0;
    let failures = 0;
    const reported: unknown[] = [];
    let reportFailures = false;
    let searchHits: ProductMemoryRecord["id"][] = [];
    let admitThrough:
      | ((call: MemoryCaptureCall, request: MemoryWorkRequest) => Promise<void>)
      | undefined;
    const store = repository.memoryChangeBatches();
    const rules = repository.ownerRules();
    const cascade = new ProductionMemoryCascade({
      settings: () => ({ ...DEFAULT_CASCADE_SETTINGS, ...settings }),
      store,
      state,
      writer,
      rules,
      search: async (_request, _query, limit) =>
        searchHits.slice(0, limit).map((productMemoryId) => ({ productMemoryId })),
      book: repository.memoryBook(),
      payloads,
      protector,
      clock,
      timeZone,
      assertActive: async () => {},
      claimant: () => AUTHORITY_LEASE_ID,
      externalTag: async () => (kind, value) => `[${kind}:${value.length}]`,
      generate: async (callerRequest, prompt, call) => {
        prompts.push(prompt);
        calls.push(call);
        await admitThrough?.(call, callerRequest);
        if (refusals > 0) {
          refusals -= 1;
          throw new MemoryModelNotChargedError(new Error("AI_GATEWAY_AUTH_REJECTED"));
        }
        if (failures > 0) {
          failures -= 1;
          throw new Error("MODEL_REQUEST_FAILED");
        }
        return answer;
      },
      onFailure: (error) => {
        if (!reportFailures) throw error;
        reported.push(error);
      },
    });
    const textOf = async (number: number) => {
      const id = await state.byNumber({ ...scope, number });
      const record = id ? await state.read(id) : undefined;
      return { record, text: record ? await read(record.contentRef) : undefined };
    };
    const request = {
      ...scope,
      runId: RUN_ID,
      threadId: THREAD_ID,
      modelRef: "fixture-model",
      dataClassification: "private",
    } as unknown as RuntimeRequest;
    const pendingCount = () => {
      const direct = openQualifiedDatabase(databasePath);
      try {
        return (
          direct
            .prepare("SELECT count(*) AS count FROM memory_cascade_requests WHERE done_at IS NULL")
            .get() as { count: number }
        ).count;
      } finally {
        direct.close();
      }
    };
    const seed = { runId: "run-seed", threadId: THREAD_ID, ownerTexts: [OLD_WORDS, NEW_WORDS] };
    const osaka = await writer.save({
      ...seed,
      key: "seed-osaka",
      text: "主人住在大阪",
      category: "identity",
      quote: "我一直住在大阪的天王寺区",
    });
    const park = await writer.save({
      ...seed,
      key: "seed-park",
      text: "主人周末常去大阪城公园跑步",
      category: "preference",
      quote: "周末常去大阪城公园跑步",
    });
    const route = await writer.save({
      ...seed,
      key: "seed-route",
      text: "适合主人的周末跑步路线在大阪城公园一带",
      category: "other",
      basedOn: [osaka.number, park.number],
    });
    const errands = await writer.save({
      ...seed,
      key: "seed-errands",
      text: "主人的周末安排要避开大阪城公园附近的跑步时间",
      category: "other",
      basedOn: [route.number],
    });
    const school = await writer.save({
      ...seed,
      key: "seed-school",
      text: "主人的女儿在大阪上小学",
      category: "relationship",
      quote: "我女儿在大阪的小学上二年级",
    });
    const unrelated = await writer.save({
      ...seed,
      key: "seed-unrelated",
      text: "主人周末常去大阪城公园跑步的习惯已经保持三年",
      category: "other",
      basedOn: [park.number],
    });
    const moveToTokyo = () =>
      writer.update({
        ...seed,
        key: "owner-move",
        number: osaka.number,
        text: "主人2027年1月搬到东京",
        quote: NEW_WORDS,
      });
    const addRule = async (ruleId: string, params: object, summary: string) => {
      await rules.create({
        ...scope,
        ruleId,
        parameters: { type: "mail_must_notify", params, summary },
        source: "owner",
        sourceMemoryId: school.memoryId,
        now: NOW,
      });
      return ruleId;
    };
    const readRule = (ruleId: string) => rules.read({ ...scope, ruleId });
    return {
      cascade,
      writer,
      store,
      memory,
      payloads,
      protector,
      read,
      clock,
      unitOfWork: repository.unitOfWork(),
      jobs: repository.memoryProjectionJobs(),
      addRule,
      readRule,
      state,
      prompts,
      calls,
      request,
      textOf,
      pendingCount,
      databasePath,
      memories: { osaka, park, route, errands, school, unrelated },
      moveToTokyo,
      setAnswer: (value: object) => {
        answer = JSON.stringify(value);
      },
      setSearch: (hits: ProductMemoryRecord["id"][]) => {
        searchHits = hits;
      },
      refuseNext: (count: number) => {
        refusals = count;
      },
      failNext: (count: number) => {
        failures = count;
      },
      setNow: (value: string) => {
        now = value;
      },
      admitThrough: (
        through: (call: MemoryCaptureCall, request: MemoryWorkRequest) => Promise<void>,
      ) => {
        admitThrough = through;
      },
      repository,
      reportFailures: () => {
        reportFailures = true;
        return reported;
      },
      cascadeRows: () => {
        const direct = openQualifiedDatabase(databasePath);
        try {
          return direct
            .prepare(
              `SELECT r.outcome, b.status, b.attempts, b.charged_attempts AS chargedAttempts
              FROM memory_cascade_requests r
              LEFT JOIN memory_change_batches b ON b.id = 'cascade:' || r.id
              ORDER BY r.id`,
            )
            .all();
        } finally {
          direct.close();
        }
      },
      book: repository.memoryBook(),
      control: (undo: (batchId: string) => Promise<unknown>) =>
        new ProductionMemoryControl({
          configuration: scope,
          state,
          payloads,
          protector,
          clock,
          book: repository.memoryBook(),
          changeBatches: { store, undo },
        } as never),
      undo: (batchId: string) =>
        undoMemoryChangeBatch(
          { store, state, memory, book: repository.memoryBook(), clock },
          scope,
          batchId,
        ),
    };
  }

  it("may rewrite a related memory that holds the owner's own words, which a guess in chat may not", async () => {
    const world = await fixture();
    const { osaka, school } = world.memories;
    expect(
      await world.writer
        .update({
          runId: "run-chat",
          threadId: null,
          key: "chat-guess",
          number: school.number,
          text: "主人的女儿在东京上小学",
          basedOn: [osaka.number],
          source: "inferred",
        })
        .catch((error: { code?: string }) => error.code),
    ).toBe("MEMORY_WRITE_OWNER_WORDS_KEPT");
    world.setSearch([school.memoryId]);
    world.setAnswer({
      changes: [{ number: school.number, action: "update", text: "主人的女儿可能要转学到东京" }],
    });
    await world.moveToTokyo();
    const [result] = await world.cascade.runPending(world.request);
    expect(result).toMatchObject({ updated: 1 });
    expect((await world.textOf(school.number)).text).toBe("主人的女儿可能要转学到东京");
  });

  it("rewrites what was derived along the derivation edges, asks about related memories, and leaves the rest", async () => {
    const world = await fixture();
    const { osaka, route, errands, school, unrelated } = world.memories;
    world.setSearch([school.memoryId, unrelated.memoryId]);
    world.setAnswer({
      changes: [
        {
          number: errands.number,
          action: "update",
          text: "主人的周末安排要避开东京跑步路线附近的时间",
        },
        { number: route.number, action: "update", text: "适合主人的周末跑步路线要在东京重新找" },
        { number: school.number, action: "unsure" },
        { number: 999, action: "update", text: "不存在" },
      ],
    });
    await world.moveToTokyo();
    expect(world.pendingCount()).toBe(1);
    const [result] = await world.cascade.runPending(world.request);
    expect(result).toMatchObject({ updated: 2, stale: 0, unsure: 1, skipped: { INVALID: 1 } });
    const [call] = world.calls;
    expect(call?.job).toBe("memory-cascade");
    const judged = async (number: number) =>
      call?.check(JSON.stringify({ changes: [{ number, action: "unsure" }] }));
    await expect(judged(school.number)).resolves.toBeUndefined();
    await expect(judged(999)).rejects.toThrow("MEMORY_CASCADE_ANSWER_UNFIT");
    const [prompt] = world.prompts;
    expect(prompt?.startsWith(MEMORY_CASCADE.text)).toBe(true);
    expect(prompt).toContain(`（主人所在时区 ${TIME_ZONE}）`);
    expect(prompt).not.toContain(MEMORY_CASCADE_IMPORTED.text);
    expect(prompt).toContain("主人住在大阪");
    expect(prompt).toContain("主人2027年1月搬到东京");
    expect(prompt).toContain("适合主人的周末跑步路线在大阪城公园一带");
    expect(prompt).toContain("主人的周末安排要避开大阪城公园附近的跑步时间");
    expect(prompt).toContain("主人的女儿在大阪上小学");
    expect(prompt?.split("\n").at(-1)).toContain(TIME_ZONE);
    expect((await world.textOf(route.number)).text).toBe("适合主人的周末跑步路线要在东京重新找");
    expect((await world.textOf(errands.number)).text).toBe(
      "主人的周末安排要避开东京跑步路线附近的时间",
    );
    expect((await world.textOf(school.number)).text).toBe("主人的女儿在大阪上小学");
    expect((await world.textOf(unrelated.number)).text).toBe(
      "主人周末常去大阪城公园跑步的习惯已经保持三年",
    );
    const batch = await world.store.read(result?.batchId ?? "");
    expect(batch).toMatchObject({ kind: "cascade", status: "completed" });
    const items = await world.store.listItems(result?.batchId ?? "");
    expect(items.map(({ memoryId }) => memoryId)).toEqual([route.memoryId, errands.memoryId]);
    expect(await world.store.listFlags(result?.batchId ?? "")).toEqual([
      expect.objectContaining({ memoryId: school.memoryId, flag: "unsure" }),
    ]);
    const upstream = await world.state.upstreamOf({
      ...scope,
      memoryId: route.memoryId,
      maxDepth: 1,
      maxNodes: 10,
    });
    expect(upstream.nodes.map(({ memoryId }) => memoryId).toSorted()).toEqual(
      [osaka.memoryId, world.memories.park.memoryId].toSorted(),
    );
    expect(world.pendingCount()).toBe(2);
    expect(await world.cascade.runPending(world.request)).toEqual([]);
    expect(world.prompts).toHaveLength(1);
    expect(world.pendingCount()).toBe(0);
  });

  it("undoes the whole cascade batch, and the undo does not start another cascade", async () => {
    const world = await fixture();
    const { route, errands } = world.memories;
    world.setAnswer({
      changes: [
        { number: route.number, action: "update", text: "适合主人的周末跑步路线要在东京重新找" },
        {
          number: errands.number,
          action: "update",
          text: "主人的周末安排要避开东京跑步路线附近的时间",
        },
      ],
    });
    await world.moveToTokyo();
    const [result] = await world.cascade.runPending(world.request);
    await world.cascade.runPending(world.request);
    const undone = await world.undo(result?.batchId ?? "");
    expect(undone).toEqual({ undone: 2, skipped: [], rulesUndone: 0, skippedRules: [] });
    expect((await world.textOf(route.number)).text).toBe("适合主人的周末跑步路线在大阪城公园一带");
    expect((await world.textOf(errands.number)).text).toBe(
      "主人的周末安排要避开大阪城公园附近的跑步时间",
    );
    expect((await world.textOf(world.memories.osaka.number)).text).toBe("主人2027年1月搬到东京");
    expect(await world.cascade.runPending(world.request)).toEqual([]);
    expect(world.prompts).toHaveLength(1);
    expect(world.pendingCount()).toBe(0);
  });

  it("[I-261216-5cu7] merges every cascade of one reply into one line and counts a memory flagged by two of them once", async () => {
    const world = await fixture();
    const { school, park } = world.memories;
    world.setSearch([school.memoryId]);
    world.setAnswer({ changes: [{ number: school.number, action: "unsure" }] });
    await world.moveToTokyo();
    const [first] = await world.cascade.runPending(world.request);
    await world.writer.update({
      runId: "run-seed",
      threadId: THREAD_ID,
      ownerTexts: [OLD_WORDS, NEW_WORDS],
      key: "owner-park",
      number: park.number,
      text: "主人搬到东京后不再去大阪城公园跑步",
      quote: NEW_WORDS,
    });
    const [second] = await world.cascade.runPending(world.request);
    expect(first?.batchId).toBeTruthy();
    expect(second?.batchId).toBeTruthy();
    expect(second?.batchId).not.toBe(first?.batchId);
    const notices = memoryNoticesReader(world.store);
    const shown = await notices.notices({
      ...scope,
      messages: [{ id: "reply", role: "agent", runId: "run-cascade" }],
    } as never);
    expect(shown.get("reply")).toEqual([
      expect.objectContaining({
        batchId: first?.batchId,
        batchIds: [first?.batchId, second?.batchId],
        kind: "cascade",
        unsure: 1,
      }),
    ]);
  });

  it("[I-261216-5cu7] shows the cascade as one line under the reply of the run that made it, lists it on the memory page with the change that started it, and hides both once the batch is undone", async () => {
    const world = await fixture();
    const { route, errands, school } = world.memories;
    world.setSearch([school.memoryId]);
    world.setAnswer({
      changes: [
        { number: route.number, action: "update", text: "适合主人的周末跑步路线要在东京重新找" },
        {
          number: errands.number,
          action: "update",
          text: "主人的周末安排要避开东京跑步路线附近的时间",
        },
        { number: school.number, action: "unsure" },
      ],
    });
    await world.moveToTokyo();
    const [result] = await world.cascade.runPending(world.request);
    const batchId = result?.batchId ?? "";
    expect(await world.store.read(batchId)).toMatchObject({
      sourceRunId: "run-cascade",
      sourceThreadId: THREAD_ID,
    });
    const messages = [
      { id: "owner-message", role: "owner", runId: null },
      { id: "first-reply", role: "agent", runId: "run-cascade" },
      { id: "last-reply", role: "agent", runId: "run-cascade" },
      { id: "other-reply", role: "agent", runId: "run-without-memory-changes" },
    ];
    const notices = memoryNoticesReader(world.store);
    const shown = await notices.notices({ ...scope, messages } as never);
    expect([...shown.keys()]).toEqual(["last-reply"]);
    expect(shown.get("last-reply")).toEqual([
      {
        batchId,
        batchIds: [batchId],
        kind: "cascade",
        changed: 2,
        trashed: 0,
        unsure: 1,
        stale: 0,
        rulesChanged: 0,
        rulesWaiting: 0,
        rulesUnsure: 0,
      },
    ]);
    const undoCalls: string[] = [];
    const control = world.control(async (id) => {
      undoCalls.push(id);
      return world.undo(id);
    });
    const [listed] = await control.changeBatchViews();
    expect(listed).toMatchObject({
      batchId,
      kind: "cascade",
      undone: false,
      because: { text: "主人2027年1月搬到东京", trashed: false },
    });
    expect(listed?.items).toEqual([
      {
        memoryId: route.memoryId,
        action: "updated",
        text: "适合主人的周末跑步路线要在东京重新找",
        beforeText: "适合主人的周末跑步路线在大阪城公园一带",
        undone: false,
      },
      {
        memoryId: errands.memoryId,
        action: "updated",
        text: "主人的周末安排要避开东京跑步路线附近的时间",
        beforeText: "主人的周末安排要避开大阪城公园附近的跑步时间",
        undone: false,
      },
      {
        memoryId: school.memoryId,
        action: "unsure",
        text: "主人的女儿在大阪上小学",
        beforeText: null,
        undone: false,
      },
    ]);
    const command = {
      kind: "command",
      type: "memory.batch.undo",
      scope,
      actor: { actorType: "owner", actorId: OWNER_ID },
      payload: { batchId },
    } as never;
    expect(await control.execute(command)).toEqual({ resultRef: batchId, replayed: false });
    expect(await control.execute(command)).toEqual({ resultRef: batchId, replayed: true });
    expect(undoCalls).toEqual([batchId]);
    expect((await world.textOf(route.number)).text).toBe("适合主人的周末跑步路线在大阪城公园一带");
    expect((await notices.notices({ ...scope, messages } as never)).size).toBe(0);
    const [afterUndo] = await control.changeBatchViews();
    expect(afterUndo).toMatchObject({ batchId, undone: true });
    expect(afterUndo?.items.filter(({ undone }) => undone)).toHaveLength(2);
    await expect(
      control.execute({
        kind: "command",
        type: "memory.batch.undo",
        scope,
        actor: { actorType: "owner", actorId: OWNER_ID },
        payload: { batchId: "not-a-batch" },
      } as never),
    ).rejects.toMatchObject({ message: "MEMORY_BATCH_NOT_FOUND" });
  });

  it("keeps a cascade pending through refused model calls without counting them, and follows it once the model answers", async () => {
    const world = await fixture();
    await world.moveToTokyo();
    world.refuseNext(21);
    for (let attempt = 0; attempt < 21; attempt += 1)
      await expect(world.cascade.runPending(world.request)).rejects.toThrow(
        "AI_GATEWAY_AUTH_REJECTED",
      );
    expect(world.cascadeRows()).toEqual([
      { outcome: null, status: "failed", attempts: 1, chargedAttempts: 0 },
    ]);
    await world.cascade.runPending(world.request);
    expect(world.prompts).toHaveLength(22);
    expect(world.cascadeRows()).toEqual([
      { outcome: "cascaded", status: "completed", attempts: 1, chargedAttempts: 0 },
    ]);
  });

  async function claimedRun(world: Awaited<ReturnType<typeof fixture>>) {
    const dispatch = world.repository.runDispatch(
      OWNER_ID,
      AGENT_ID,
      AUTHORITY,
      AUTHORITY_LEASE,
      "memory-cascade-consumer",
    );
    const claimed = await dispatch.claim({
      runId: RUN_ID,
      expectedRunRevision: 1,
      expectedLeaseRevision: 0,
      executionLeaseId: createRunExecutionLeaseId("execution-memory-cascade"),
      claimedAt: NOW,
      expiresAt: FAR_FUTURE,
    });
    return claimFromRunExecutionLease(claimed);
  }

  function endRun(world: Awaited<ReturnType<typeof fixture>>) {
    const direct = openQualifiedDatabase(world.databasePath);
    try {
      direct
        .prepare("UPDATE runs SET status = 'completed' WHERE id = ? AND owner_id = ?")
        .run(RUN_ID, OWNER_ID);
    } finally {
      direct.close();
    }
  }

  function chargeEachCallToItsBatch(
    world: Awaited<ReturnType<typeof fixture>>,
    claimedBy: () => string = () => AUTHORITY_LEASE_ID,
    modelRef: string = (world.request as { modelRef: string }).modelRef,
  ) {
    const budget = world.repository.modelBudgetPort(OWNER_ID, AGENT_ID, AUTHORITY, AUTHORITY_LEASE);
    const models = auxiliaryModelComposition({
      ownerId: OWNER_ID,
      agentId: AGENT_ID,
      modelRef,
    });
    closers.push(() => models.composition.close());
    const call = async (
      batchId: string,
      holder: string,
      request: MemoryWorkRequest = world.request,
    ): Promise<void> => {
      const generateText = models.composition.generateText;
      if (!generateText) throw new Error("MEMORY_CAPTURE_MODEL_UNAVAILABLE");
      await generateText(
        request,
        "cascade prompt",
        memoryBatchAdmission(
          {
            ownerId: OWNER_ID,
            agentId: AGENT_ID,
            budget,
            assertActive: async () => {},
            now: () => NOW,
          },
          { batchId, claimedBy: holder },
        ),
        {
          purpose: "memory-consolidation",
          invocationId: `memory-consolidation:${batchId}`,
          maxOutputTokens: 1024,
          reasoningOutputTokens: 4096,
          disableThinking: true,
          requestTimeoutMs: 45000,
          errorPrefix: "MEMORY_CAPTURE",
        },
      );
    };
    world.admitThrough(async ({ batchId }, request) => {
      if (!batchId) throw new Error("MEMORY_BATCH_REQUIRED");
      await call(batchId, claimedBy(), request);
    });
    return { budget, call, models };
  }

  function cascadeRequestIds(world: Awaited<ReturnType<typeof fixture>>): string[] {
    const direct = openQualifiedDatabase(world.databasePath);
    try {
      return (
        direct.prepare("SELECT id FROM memory_cascade_requests ORDER BY id").all() as {
          id: string;
        }[]
      ).map(({ id }) => `cascade:${id}`);
    } finally {
      direct.close();
    }
  }

  it("[I-261214-dt9k] follows every cascade still pending after the turn that asked for it has ended, each charged to its own claimed batch", async () => {
    const world = await fixture();
    const claim = await claimedRun(world);
    const { park, route } = world.memories;
    const seed = { runId: "run-owner", threadId: THREAD_ID, ownerTexts: [OLD_WORDS, NEW_WORDS] };
    await world.moveToTokyo();
    await world.writer.update({
      ...seed,
      key: "owner-park",
      number: park.number,
      text: "主人周末改去代代木公园跑步",
      quote: NEW_WORDS,
    });
    await world.writer.update({
      ...seed,
      key: "owner-route",
      number: route.number,
      text: "适合主人的周末跑步路线在代代木公园一带",
      quote: NEW_WORDS,
    });
    expect(world.pendingCount()).toBe(3);
    endRun(world);
    await expect(
      world.repository
        .modelInvocationIdentityPort(OWNER_ID, AGENT_ID, AUTHORITY, AUTHORITY_LEASE)
        .begin({
          runId: RUN_ID,
          modelRef: "fixture-model",
          provider: "fixture-provider",
          model: "fixture-model",
          modelVersion: "v1",
          dataClassification: "private",
          logicalSlot: `memory-consolidation:${RUN_ID}`,
          source: "model-port",
          budgetAccount: "thread-title",
          ordinal: 2,
          estimatedCostMicros: 100,
          pricing: PRICING,
          executionLease: claim,
          authority: AUTHORITY,
          authorityLease: AUTHORITY_LEASE,
          reservedAt: NOW,
        }),
    ).rejects.toMatchObject({
      code: "PORT_CONFLICT",
      message: expect.stringContaining("Run is not execution-eligible"),
    });
    const { budget } = chargeEachCallToItsBatch(world);
    world.setAnswer({ changes: [] });

    await world.cascade.runPending(world.request);

    expect(world.pendingCount()).toBe(0);
    const rows = world.cascadeRows() as { outcome: string; status: string | null }[];
    const followed = rows.filter(({ status }) => status !== null);
    expect(followed.length).toBeGreaterThanOrEqual(2);
    expect(followed).toEqual(
      followed.map(() => ({
        outcome: "cascaded",
        status: "completed",
        attempts: 1,
        chargedAttempts: 0,
      })),
    );
    const batches = cascadeRequestIds(world).filter((_id, index) => rows[index]?.status !== null);
    for (const batchId of batches) {
      const snapshot = await budget.read({ parent: { kind: "memory-batch", batchId }, limit: 10 });
      expect(snapshot?.account.parent).toEqual({ kind: "memory-batch", batchId });
      expect(snapshot?.allocations.map(({ status }) => status)).toEqual(["settled"]);
    }
  });

  it("[I-261214-dt9k] finishes a cascade a stopped service left running without counting the interruption, and the old holder can no longer spend on it", async () => {
    const world = await fixture();
    await world.moveToTokyo();
    const [batchId] = cascadeRequestIds(world);
    if (!batchId) throw new Error("Expected a pending cascade");
    await world.store.begin({
      ...scope,
      kind: "cascade",
      id: batchId,
      startedAt: NOW,
      claimedBy: "lease-stopped-service",
    });
    const { call } = chargeEachCallToItsBatch(world);
    await expect(call(batchId, AUTHORITY_LEASE_ID)).rejects.toMatchObject({
      message: expect.stringContaining("Memory batch is not claimed by this service"),
    });
    await expect(call(batchId, "lease-stopped-service")).rejects.toMatchObject({
      message: expect.stringContaining("Memory batch is not claimed by this service"),
    });

    await world.cascade.runPending(world.request);

    expect(world.cascadeRows()).toEqual([
      { outcome: "cascaded", status: "completed", attempts: 2, chargedAttempts: 0 },
    ]);
    await expect(call(batchId, AUTHORITY_LEASE_ID)).rejects.toMatchObject({
      message: expect.stringContaining("Memory batch is not claimed by this service"),
    });
  });

  it("[I-261217-6bjw] follows a cascade after more refused model calls than one call slot may be paid for, since a refused call costs nothing", async () => {
    const world = await fixture();
    await world.moveToTokyo();
    const { call, models } = chargeEachCallToItsBatch(world);
    let refused = 0;
    models.fetch.mockImplementation(async () => {
      if (refused < MORE_REFUSALS_THAN_PAID_TRIES) {
        refused += 1;
        return new Response(
          JSON.stringify({
            type: "error",
            error: {
              type: "invalid_request_error",
              message: "reasoning_effort: Extra inputs are not permitted",
            },
          }),
          { status: 400 },
        );
      }
      return answered(models.descriptor.model);
    });
    world.admitThrough(async ({ batchId }, request) => {
      if (!batchId) throw new Error("MEMORY_BATCH_REQUIRED");
      const before = refused;
      try {
        await call(batchId, AUTHORITY_LEASE_ID, request);
      } catch (error) {
        if (refused > before) throw new MemoryModelNotChargedError(error);
        throw error;
      }
    });

    for (let attempt = 0; attempt < MORE_REFUSALS_THAN_PAID_TRIES; attempt += 1)
      await expect(world.cascade.runPending(world.request)).rejects.toThrow(
        "AI_GATEWAY_REQUEST_REJECTED",
      );
    expect(world.cascadeRows()).toEqual([
      { outcome: null, status: "failed", attempts: 1, chargedAttempts: 0 },
    ]);

    await world.cascade.runPending(world.request);

    expect(world.cascadeRows()).toEqual([
      { outcome: "cascaded", status: "completed", attempts: 1, chargedAttempts: 0 },
    ]);
  });

  it("[I-261224-r512] follows a cascade with the model in use now when the model used before had refused it", async () => {
    const world = await fixture();
    await world.moveToTokyo();
    const [batchId] = cascadeRequestIds(world);
    if (!batchId) throw new Error("Expected a pending cascade");
    await world.store.begin({
      ...scope,
      kind: "cascade",
      id: batchId,
      startedAt: NOW,
      claimedBy: AUTHORITY_LEASE_ID,
    });
    const before = chargeEachCallToItsBatch(world);
    before.models.fetch.mockImplementation(
      async () =>
        new Response(
          JSON.stringify({
            type: "error",
            error: { type: "invalid_request_error", message: "Your credit balance is too low" },
          }),
          { status: 400 },
        ),
    );
    await expect(before.call(batchId, AUTHORITY_LEASE_ID)).rejects.toThrow(
      "AI_GATEWAY_REQUEST_REJECTED",
    );

    const modelRef = "model-in-use-now";
    const now = chargeEachCallToItsBatch(world, () => AUTHORITY_LEASE_ID, modelRef);
    await now.call(batchId, AUTHORITY_LEASE_ID, { ...world.request, modelRef });
    expect(now.models.fetch).toHaveBeenCalledTimes(1);
  });

  it("REVERSE [I-261217-6bjw] still stops one call slot of a batch after it was paid for the most times allowed", async () => {
    const world = await fixture();
    await world.moveToTokyo();
    const [batchId] = cascadeRequestIds(world);
    if (!batchId) throw new Error("Expected a pending cascade");
    await world.store.begin({
      ...scope,
      kind: "cascade",
      id: batchId,
      startedAt: NOW,
      claimedBy: AUTHORITY_LEASE_ID,
    });
    const { call, models } = chargeEachCallToItsBatch(world);
    for (let paid = 0; paid < MORE_REFUSALS_THAN_PAID_TRIES; paid += 1) {
      const outcome = await call(batchId, AUTHORITY_LEASE_ID).then(
        () => "paid",
        (error: unknown) => String((error as Error).message),
      );
      if (outcome !== "paid") {
        expect(outcome).toContain("MEMORY_BATCH_MODEL_CALLS_EXHAUSTED");
        expect(paid).toBe(32);
        expect(models.fetch).toHaveBeenCalledTimes(32);
        return;
      }
    }
    throw new Error("A call slot was paid for without a limit");
  });

  it("skips a cascade only after three tries the model was paid for", async () => {
    const world = await fixture();
    await world.moveToTokyo();
    world.failNext(3);
    world.refuseNext(2);
    for (let attempt = 0; attempt < 4; attempt += 1)
      await world.cascade.runPending(world.request).catch(() => undefined);
    expect(world.cascadeRows()).toEqual([
      { outcome: null, status: "failed", attempts: 3, chargedAttempts: 2 },
    ]);
    await world.cascade.runPending(world.request).catch(() => undefined);
    expect(world.cascadeRows()).toEqual([
      { outcome: "skipped", status: "gave_up", attempts: 4, chargedAttempts: 3 },
    ]);
  });

  it("marks what was derived from a forgotten memory as possibly stale instead of rewriting it", async () => {
    const world = await fixture();
    const { osaka, route, errands } = world.memories;
    world.setAnswer({
      changes: [
        { number: route.number, action: "stale" },
        { number: errands.number, action: "update", text: "主人周末不再需要避开公园" },
      ],
    });
    await world.writer.forget({ runId: "run-owner", number: osaka.number });
    const [result] = await world.cascade.runPending(world.request);
    expect(result).toMatchObject({ updated: 1, stale: 1 });
    expect((await world.textOf(route.number)).text).toBe("适合主人的周末跑步路线在大阪城公园一带");
    expect(world.prompts[0]).toContain('"after":null');
  });

  it("waits while memory is paused, and leaves memories filed as rules out of the cascade", async () => {
    const world = await fixture();
    await world.moveToTokyo();
    await world.book.writeSettings({ ...scope, capturePaused: true, updatedAt: NOW });
    expect(await world.cascade.runPending(world.request)).toEqual([]);
    expect(world.prompts).toHaveLength(0);
    expect(world.pendingCount()).toBe(1);
    await world.book.writeSettings({ ...scope, capturePaused: false, updatedAt: NOW });
    await world.cascade.runPending(world.request);
    expect(world.prompts).toHaveLength(1);

    const direct = openQualifiedDatabase(world.databasePath);
    try {
      const { school } = world.memories;
      direct
        .prepare("UPDATE memory_records SET category = 'rule' WHERE id = ?")
        .run(school.memoryId);
      direct
        .prepare(
          "UPDATE memory_records SET revision = revision + 1, content_ref = (SELECT content_ref FROM memory_records WHERE id = ?) WHERE id = ?",
        )
        .run(world.memories.park.memoryId, school.memoryId);
    } finally {
      direct.close();
    }
    expect(world.pendingCount()).toBe(0);
  });

  it("[ADR-0318-rules] updates a reminder-only rule the change made out of date in the same batch, shows it, and the batch undo restores it", async () => {
    const world = await fixture();
    const schoolMail = await world.addRule(
      "owner:osaka-school-mail",
      {
        senderDomains: ["osaka-school.jp"],
        senderAddresses: [],
        phrases: [],
        words: [],
        excludePhrases: [],
      },
      "大阪小学的来信要提醒我",
    );
    const parcels = await world.addRule(
      "owner:parcel-mail",
      {
        senderDomains: ["parcel.jp"],
        senderAddresses: [],
        phrases: [],
        words: [],
        excludePhrases: [],
      },
      "快递的来信要提醒我",
    );
    world.setAnswer({
      changes: [
        {
          rule: "R1",
          action: "update",
          type: "mail_must_notify",
          params: {
            senderDomains: ["tokyo-school.jp"],
            senderAddresses: [],
            phrases: [],
            words: [],
            excludePhrases: [],
          },
          summary: "东京小学的来信要提醒我",
        },
        { rule: "R2", action: "unsure" },
        { rule: "R9", action: "unsure" },
        { rule: "R1", action: "unsure" },
      ],
    });
    await world.moveToTokyo();
    const [result] = await world.cascade.runPending(world.request);
    expect(result).toMatchObject({
      rulesUpdated: 1,
      rulesSuspended: 0,
      rulesUnsure: 1,
      skipped: { INVALID: 2 },
    });
    const [prompt] = world.prompts;
    expect(prompt).toContain(MEMORY_CASCADE_RULES.text);
    expect(prompt).toContain('"id":"R1"');
    expect(prompt).toContain("osaka-school.jp");
    expect(prompt).toContain("快递的来信要提醒我");
    expect(await world.readRule(schoolMail)).toMatchObject({
      status: "active",
      revision: 2,
      parameters: {
        type: "mail_must_notify",
        params: { senderDomains: ["tokyo-school.jp"] },
        summary: "东京小学的来信要提醒我",
      },
    });
    expect(await world.readRule(parcels)).toMatchObject({ status: "active", revision: 1 });
    const batchId = result?.batchId ?? "";
    const notices = memoryNoticesReader(world.store);
    const messages = [{ id: "reply", role: "agent", runId: "run-cascade" }];
    expect((await notices.notices({ ...scope, messages } as never)).get("reply")).toEqual([
      expect.objectContaining({ batchId, changed: 0, rulesChanged: 1, rulesUnsure: 1 }),
    ]);
    const control = world.control((id) => world.undo(id));
    const [listed] = await control.changeBatchViews();
    expect(listed?.rules).toEqual([
      {
        ruleId: schoolMail,
        action: "updated",
        summary: "东京小学的来信要提醒我",
        beforeSummary: "大阪小学的来信要提醒我",
        undone: false,
      },
      {
        ruleId: parcels,
        action: "unsure",
        summary: "快递的来信要提醒我",
        beforeSummary: null,
        undone: false,
      },
    ]);
    expect(await world.undo(batchId)).toEqual({
      undone: 0,
      skipped: [],
      rulesUndone: 1,
      skippedRules: [],
    });
    expect(await world.readRule(schoolMail)).toMatchObject({
      status: "active",
      revision: 3,
      parameters: {
        params: { senderDomains: ["osaka-school.jp"] },
        summary: "大阪小学的来信要提醒我",
      },
    });
    const [afterUndo] = await control.changeBatchViews();
    expect(afterUndo?.rules[0]).toMatchObject({ ruleId: schoolMail, undone: true });
    expect((await notices.notices({ ...scope, messages } as never)).size).toBe(0);
  });

  it("[ADR-0318-rules] leaves a rule alone when the answer keeps it the same, changes its type, or cannot be enforced, and when the owner changed it meanwhile", async () => {
    const world = await fixture();
    const params = {
      senderDomains: ["osaka-school.jp"],
      senderAddresses: [],
      phrases: [],
      words: [],
      excludePhrases: [],
    };
    const ruleId = await world.addRule("owner:osaka-school-mail", params, "大阪小学的来信要提醒我");
    world.setAnswer({
      changes: [
        {
          rule: "R1",
          action: "update",
          type: "mail_must_notify",
          params,
          summary: "大阪小学的来信要提醒我",
        },
      ],
    });
    await world.moveToTokyo();
    const [same] = await world.cascade.runPending(world.request);
    expect(same).toMatchObject({ rulesUpdated: 0, skipped: { RULE_UNCHANGED: 1 } });
    await world.cascade.runPending(world.request);
    world.setAnswer({
      changes: [
        {
          rule: "R1",
          action: "update",
          type: "mail_read_whole_thread",
          params,
          summary: "大阪小学的来信要整串读",
        },
      ],
    });
    await world.writer.update({
      runId: "run-owner-2",
      threadId: THREAD_ID,
      ownerTexts: [OLD_WORDS, NEW_WORDS],
      key: "owner-move-2",
      number: world.memories.osaka.number,
      text: "主人2027年2月搬到东京",
      quote: NEW_WORDS,
    });
    const [typeChanged] = await world.cascade.runPending(world.request);
    expect(typeChanged).toMatchObject({
      rulesUpdated: 0,
      skipped: { MEMORY_CASCADE_RULE_TYPE_CHANGED: 1 },
    });
    expect(await world.readRule(ruleId)).toMatchObject({ revision: 1, parameters: { params } });
  });

  it("[ADR-0335] says the owner's time zone is not known yet when no device has reported one", async () => {
    const world = await fixture({}, await unreportedTimeZone(scope));
    await world.moveToTokyo();
    await world.cascade.runPending(world.request);
    expect(world.prompts[0]).toContain("（主人所在时区 还不知道，这里的时间都按 UTC 给）");
  });

  async function pasteWorld() {
    const world = await fixture();
    const splitPrompts: string[] = [];
    const splitAnswers: string[] = [];
    const comparedCandidates: string[] = [];
    const classifier = new ProductionMemoryClassifier({
      model: new BudgetedModel({
        model: {
          estimateMicros: () => 10,
          generate: async ({ prompt }) => {
            splitPrompts.push(prompt);
            const output = splitAnswers.shift();
            if (output === undefined) throw new Error("MODEL_NOT_COMPLETED");
            return { output, costMicros: 10 };
          },
        },
        dailyLimitMicros: 1_000,
        timeZone: fixedTimeZone(TIME_ZONE),
        now: () => NOW,
      }),
      batchCharacters: 6000,
      outputTokensPerItem: 60,
      newId: () => "split",
      onFailure: () => {},
    });
    const importDuplicates = new ProductionImportDuplicateChecker({
      decision: {
        decide: async ({ existing, candidates }) =>
          candidates.map(({ text }) => {
            comparedCandidates.push(text);
            const match = existing.find((memory) => memory.text === text);
            return match
              ? { matchKey: match.key, confidence: 950 }
              : { matchKey: null, confidence: 0 };
          }),
      },
      settings: { ...IMPORT_DUPLICATE_DEFAULTS, minConfidence: 800 },
      onFailure: () => {},
    });
    const control = new ProductionMemoryControl({
      configuration: scope,
      state: world.state,
      payloads: world.payloads,
      protector: world.protector,
      clock: world.clock,
      book: world.book,
      memory: world.memory,
      unitOfWork: world.unitOfWork,
      jobs: world.jobs,
      classifier,
      importDuplicates,
      changeBatches: { store: world.store, undo: world.undo },
    } as never);
    const run = (type: string, payload: object, key: string) =>
      control.execute({
        schemaVersion: "gateway.v2",
        messageId: `message-${key}`,
        correlationId: "correlation",
        causationId: null,
        dataClassification: "private",
        risk: "medium",
        authorizationRef: null,
        scope,
        authority: { deploymentId: "deployment", authorityEpoch: 1, fencingToken: 1 },
        actor: { actorType: "owner", actorId: OWNER_ID },
        idempotencyKey: key,
        kind: "command",
        type,
        payload,
      } as never);
    const imported = async (batchId: string) => {
      const records = (await world.state.listActive(OWNER_ID, AGENT_ID)).filter(
        (record) => record.attributes?.importBatchId === batchId,
      );
      return Promise.all(
        records.map(async (record) => ({
          text: await world.read(record.contentRef),
          category: record.attributes?.category,
        })),
      );
    };
    return { world, splitPrompts, splitAnswers, comparedCandidates, run, imported };
  }

  it("[ADR-0318-import] imports what another AI remembered as one batch: passwords never reach a model, repeats and known facts are skipped, and a memory it may contradict is flagged, not overwritten", async () => {
    const { world, splitPrompts, splitAnswers, comparedCandidates, run, imported } =
      await pasteWorld();
    const { osaka, park } = world.memories;
    await world.addRule(
      "owner:osaka-school-mail",
      {
        senderDomains: ["osaka-school.jp"],
        senderAddresses: [],
        phrases: [],
        words: [],
        excludePhrases: [],
      },
      "大阪小学的来信要提醒我",
    );
    splitAnswers.push(
      JSON.stringify({
        memories: [
          { text: "主人住在东京", category: "identity" },
          { text: "主人周末常去大阪城公园跑步", category: "preference" },
          { text: "主人住在东京", category: "identity" },
          { text: "主人喜欢喝抹茶拿铁", category: "preference" },
          { text: "主人的密码是 Tr0ub4dor&3xyz", category: "other" },
        ],
      }),
    );
    const text = [
      "- 主人住在东京",
      "- 主人周末常去大阪城公园跑步",
      "- 我的密码是 Tr0ub4dor&3xyz",
      "- 主人喜欢喝抹茶拿铁",
    ].join("\n");
    expect(await run("memory.import.paste", { batchId: "paste-1", text }, "paste-1")).toEqual({
      resultRef: "paste-1",
      replayed: false,
    });
    expect(splitPrompts).toHaveLength(1);
    expect(splitPrompts[0]?.startsWith(MEMORY_IMPORT_SPLIT.text)).toBe(true);
    expect(splitPrompts[0]).toContain("主人喜欢喝抹茶拿铁");
    expect(splitPrompts[0]).not.toContain("Tr0ub4dor");
    expect(comparedCandidates).not.toContain("主人的密码是 Tr0ub4dor&3xyz");
    expect(
      (await imported("paste-1")).toSorted((a, b) => String(a.text).localeCompare(String(b.text))),
    ).toEqual(
      [
        { text: "主人住在东京", category: "identity" },
        { text: "主人喜欢喝抹茶拿铁", category: "preference" },
      ].toSorted((a, b) => a.text.localeCompare(b.text)),
    );
    expect(
      (await world.book.listImportBatches({ ...scope, limit: 10 })).map(
        ({ id, source, itemCount }) => ({ id, source, itemCount }),
      ),
    ).toEqual([{ id: "paste-1", source: "assistant", itemCount: 2 }]);
    expect(world.pendingCount()).toBe(2);

    world.setSearch([osaka.memoryId, park.memoryId]);
    world.setAnswer({
      changes: [
        { number: osaka.number, action: "update", text: "主人住在东京" },
        { number: park.number, action: "unrelated" },
      ],
    });
    const results = await world.cascade.runPending(world.request);
    expect(results.map(({ updated, unsure }) => ({ updated, unsure }))).toEqual([
      { updated: 0, unsure: 1 },
      { updated: 0, unsure: 1 },
    ]);
    expect(world.prompts).toHaveLength(2);
    for (const prompt of world.prompts) {
      expect(prompt.startsWith(MEMORY_CASCADE.text)).toBe(true);
      expect(prompt).toContain(MEMORY_CASCADE_IMPORTED.text);
      expect(prompt).toContain('"before":null');
      expect(prompt).not.toContain(MEMORY_CASCADE_RULES.text);
    }
    expect((await world.textOf(osaka.number)).text).toBe("主人住在大阪");
    expect(await world.store.listFlags(results[0]?.batchId ?? "")).toEqual([
      expect.objectContaining({ memoryId: osaka.memoryId, flag: "unsure" }),
    ]);
    expect(world.pendingCount()).toBe(0);

    expect(await run("memory.import.paste", { batchId: "paste-1", text }, "paste-1-again")).toEqual(
      { resultRef: "paste-1", replayed: true },
    );
    expect(splitPrompts).toHaveLength(1);
    await run("memory.import.undo", { batchId: "paste-1" }, "undo-paste-1");
    expect(await imported("paste-1")).toEqual([]);
    expect((await world.textOf(osaka.number)).text).toBe("主人住在大阪");
  });

  it("[ADR-0318-import] leaves nothing behind when a part of the paste could not be read, and makes no batch when nothing in it is new", async () => {
    const { world, splitPrompts, splitAnswers, run, imported } = await pasteWorld();
    await expect(
      run("memory.import.paste", { batchId: "paste-broken", text: "主人住在东京" }, "broken"),
    ).rejects.toThrow("MEMORY_IMPORT_SPLIT_FAILED");
    expect(splitPrompts.length).toBeGreaterThan(0);
    expect(await world.book.listImportBatches({ ...scope, limit: 10 })).toEqual([]);
    expect(world.pendingCount()).toBe(0);

    splitAnswers.push(
      JSON.stringify({
        memories: [{ text: "主人周末常去大阪城公园跑步", category: "preference" }],
      }),
    );
    expect(
      await run(
        "memory.import.paste",
        { batchId: "paste-known", text: "主人周末常去大阪城公园跑步\n我的密码是 Tr0ub4dor&3xyz" },
        "known",
      ),
    ).toEqual({ resultRef: "paste-known", replayed: false });
    expect(await world.book.listImportBatches({ ...scope, limit: 10 })).toEqual([]);
    expect(await imported("paste-known")).toEqual([]);
    expect(world.pendingCount()).toBe(0);
  });
  async function healthWorld(options: { cascadeRun?: MemoryBackgroundWork["run"] } = {}) {
    const world = await fixture();
    const settings: MemoryBackgroundSettings = {
      checkEveryMs: 60_000,
      firstRetryMs: 60_000,
      longestRetryMs: 3_600_000,
      lateAfterChecks: 2,
    };
    const timers: { run: () => void; at: number }[] = [];
    const nowMs = () => Date.parse(world.clock.now());
    const setTimer = (run: () => void, ms: number) => {
      const timer = { run, at: nowMs() + ms };
      timers.push(timer);
      return { cancel: () => void timers.splice(timers.indexOf(timer), 1) };
    };
    const background = new ProductionMemoryBackground({
      work: [
        {
          name: "memory-cascade",
          run: options.cascadeRun ?? ((request) => world.cascade.runPending(request)),
          backlog: async (workScope) => ({
            kind: "queue",
            ...(await world.store.cascadeBacklog(workScope)),
            more: false,
          }),
          stop: () => world.cascade.stop(),
        },
      ],
      settings: () => settings,
      clock: world.clock,
      random: () => 0,
      paused: async () => false,
      context: async () => world.request,
      onFailure: () => undefined,
      describeFailure: (error) => ({
        code: captureErrorCode(error),
        charged: !(error instanceof MemoryModelNotChargedError),
      }),
      setTimer,
    });
    const observed: MemoryBackgroundHealth[] = [];
    const announced: MemoryBackgroundAnnouncement[] = [];
    const monitor = new MemoryBackgroundMonitor({
      background,
      scope,
      store: world.store,
      settings: () => settings,
      clock: world.clock,
      paused: async () => false,
      bootedAt: world.clock.now(),
      observe: (health) => void observed.push(health),
      announce: async (announcement) => void announced.push(announcement),
      onFailure: (error) => {
        throw error;
      },
      setTimer,
    });
    const advance = async (ms: number) => {
      world.setNow(new Date(nowMs() + ms).toISOString());
      for (const timer of timers.splice(0).filter(({ at }) => at <= nowMs())) timer.run();
      await background.idle();
    };
    return { world, background, monitor, observed, announced, advance };
  }

  it("[memory-background-health] shows a refused linked change as waiting to retry, free of charge, and normal with the day's count once it is done", async () => {
    const { world, background, monitor, observed, advance } = await healthWorld();
    await world.moveToTokyo();
    chargeEachCallToItsBatch(world);
    world.setAnswer({ changes: [] });
    world.refuseNext(1);

    background.start();
    await background.idle();
    const retrying = await monitor.refresh();

    expect(retrying).toMatchObject({
      state: "retrying",
      since: NOW,
      checkEveryMs: 60_000,
      lateAfterMs: 120_000,
      lastPassAt: NOW,
      queue: [{ name: "memory-cascade", oldestAt: NOW, late: false }],
      retries: [
        {
          name: "memory-cascade",
          failures: 1,
          failedAt: NOW,
          retryAt: "2026-12-04T03:01:00.000Z",
          code: "AI_GATEWAY_AUTH_REJECTED",
          charged: false,
        },
      ],
      completedLastDay: 0,
      gaveUpLastDay: 0,
    });
    expect(retrying?.queue[0]?.count).toBeGreaterThan(0);
    expect(observed.at(-1)).toMatchObject({
      name: "memory-background",
      required: false,
      status: "degraded",
      reasonCode: "MEMORY_BACKGROUND_RETRYING",
      since: NOW,
    });

    await advance(60_000);
    const done = await monitor.refresh();

    expect(done).toMatchObject({
      state: "normal",
      since: null,
      queue: [{ name: "memory-cascade", count: 0, oldestAt: null, late: false }],
      retries: [],
      gaveUpLastDay: 0,
    });
    const followed = (world.cascadeRows() as { status: string | null }[]).filter(
      ({ status }) => status === "completed",
    );
    expect(followed.length).toBeGreaterThan(0);
    expect(done?.completedLastDay).toBe(followed.length);
    expect(observed.at(-1)).toMatchObject({ status: "healthy", reasonCode: null });
  });

  it("[memory-background-health] calls linked changes a backlog only after they wait longer than the configured checks, while work is going on", async () => {
    let release: () => void = () => undefined;
    const holding = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { world, background, monitor } = await healthWorld({ cascadeRun: () => holding });
    await world.moveToTokyo();

    background.start();
    await new Promise((resolve) => setImmediate(resolve));
    world.setNow("2026-12-04T03:02:00.000Z");
    const notYet = await monitor.refresh();
    expect(notYet).toMatchObject({
      state: "normal",
      working: "memory-cascade",
      workingSince: NOW,
      queue: [{ name: "memory-cascade", late: false }],
    });

    world.setNow("2026-12-04T03:02:01.000Z");
    const late = await monitor.refresh();
    expect(late).toMatchObject({
      state: "backlog",
      since: NOW,
      working: "memory-cascade",
      queue: [{ name: "memory-cascade", oldestAt: NOW, late: true }],
    });
    release();
    await background.idle();
  });

  it("[memory-background-health] says upkeep is not running and sends one alert when no check happened in the configured checks, and one more when it is back", async () => {
    const { world, background, monitor, observed, announced } = await healthWorld();
    world.setNow("2026-12-04T03:02:00.000Z");
    expect((await monitor.refresh())?.state).toBe("normal");
    expect(announced).toEqual([]);

    world.setNow("2026-12-04T03:02:01.000Z");
    const stopped = await monitor.refresh();
    await monitor.refresh();

    expect(stopped).toMatchObject({
      state: "not_running",
      since: NOW,
      alertedAt: "2026-12-04T03:02:01.000Z",
      nextPassAt: null,
    });
    expect(observed.at(-1)).toMatchObject({
      status: "unavailable",
      reasonCode: "MEMORY_BACKGROUND_NOT_RUNNING",
      since: NOW,
      alertedAt: "2026-12-04T03:02:01.000Z",
    });
    expect(announced).toEqual([{ state: "down", since: NOW }]);

    background.start();
    await background.idle();
    expect((await monitor.refresh())?.state).toBe("normal");
    expect(announced).toEqual([
      { state: "down", since: NOW },
      { state: "up", since: NOW, recoveredAt: "2026-12-04T03:02:01.000Z" },
    ]);
  });
});
