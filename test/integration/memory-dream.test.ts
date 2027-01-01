import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  DurableMemoryService,
  fixedTimeZone,
  type MemoryEvidenceAnswer,
  type MemoryEvidenceQuestion,
  type OwnerTimeZoneReader,
  type RuntimeRequest,
} from "@himawari-agent/application";
import { createAgentId, createOwnerId, createRunId, createThreadId } from "@himawari-agent/domain";
import { type Embedder, HybridMemoryProvider } from "@himawari-agent/memory-engine";
import {
  openQualifiedDatabase,
  SqliteProductStateRepository,
} from "@himawari-agent/persistence-sqlite";
import { openMigratedDatabase } from "@himawari-agent/persistence-sqlite/test-support";
import { MEMORY_DREAM } from "@himawari-agent/prompt-catalog";
import { createReferenceAdapterSet } from "@himawari-agent/testing";
import { afterEach, describe, expect, it } from "vitest";
import {
  type MemoryModelCall,
  MemoryModelNotChargedError,
} from "../../apps/agent-service/src/memory-model-call.ts";
import {
  DEFAULT_DREAM_SETTINGS,
  type DreamSettings,
  ProductionMemoryDream,
  undoMemoryChangeBatch,
} from "../../apps/agent-service/src/production-memory-dream.ts";
import { memoryNoticesReader } from "../../apps/agent-service/src/production-memory-notices.ts";
import { ProductionMemoryWriter } from "../../apps/agent-service/src/production-memory-write.ts";
import { unreportedTimeZone } from "../fixtures/unreported-time-zone.ts";
import { useSqliteContractExecution } from "./sqlite-contract-execution.fixture.ts";

const OWNER_ID = createOwnerId("owner-memory-dream");
const AGENT_ID = createAgentId("agent-memory-dream");
const THREAD_ID = createThreadId("thread-memory-dream");
const scope = { ownerId: OWNER_ID, agentId: AGENT_ID };
const TIME_ZONE = "Asia/Tokyo";
const EARLIER = "2026-12-01T01:00:00.000Z";
const LAST_NIGHT = "2026-12-02T12:00:00.000Z";
const NOW = "2026-12-03T01:00:00.000Z";
const OLD_WORDS = "我一直住在大阪的天王寺区。我平时每天早上都喜欢喝一杯咖啡";
const NEW_WORDS = "我下个月搬到东京了，还有我养了一只叫Mika的猫";

const embedder: Embedder = {
  model: "fixture-embedding",
  dimensions: 2,
  embedQuery: async () => new Float32Array([1, 0]),
  embedDocument: async () => new Float32Array([1, 0]),
};

describe("[ADR-0286-dreaming] dreaming tidies memories from the conversation as one undoable batch", () => {
  useSqliteContractExecution("direct");
  const directories: string[] = [];
  const closers: (() => Promise<void>)[] = [];
  afterEach(async () => {
    await Promise.all(closers.splice(0).map((close) => close()));
    await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
  });

  async function fixture(
    settings: Partial<DreamSettings> = {},
    timeZone: OwnerTimeZoneReader = fixedTimeZone(TIME_ZONE),
  ) {
    const stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-memory-dream-"));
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
      .run(THREAD_ID, OWNER_ID, AGENT_ID, EARLIER, EARLIER);
    database.close();
    let now = NOW;
    const clock = { now: () => now };
    const protector = createReferenceAdapterSet().payloadProtector;
    const repository = await SqliteProductStateRepository.open({
      stateRoot,
      minimumFreeBytes: 0,
      now: () => now,
    });
    closers.push(() => repository.close());
    const payloads = repository.payloadStore(OWNER_ID, AGENT_ID);
    const read = async (ref: string) => {
      const payload = await payloads.get(ref as never);
      if (!payload) return undefined;
      return new TextDecoder().decode(await protector.unprotect({ ...scope, payload }));
    };
    let sequence = 0;
    const addMessage = async (role: "owner" | "agent", text: string, at: string) => {
      sequence += 1;
      const id = `message-${sequence}`;
      await payloads.put(
        await protector.protect({
          ...scope,
          ref: id as never,
          contentType: "text/plain",
          dataClassification: "private",
          plaintext: new TextEncoder().encode(text),
          createdAt: at,
        }),
      );
      const direct = openQualifiedDatabase(databasePath);
      direct
        .prepare(
          `INSERT INTO thread_messages (id, owner_id, agent_id, thread_id, revision, sequence, role,
            content_ref, classification, committed_at)
          VALUES (?, ?, ?, ?, 1, ?, ?, ?, 'private', ?)`,
        )
        .run(id, OWNER_ID, AGENT_ID, THREAD_ID, sequence, role, id, at);
      direct.close();
      return id;
    };
    const provider = new HybridMemoryProvider({
      index: repository.memoryIndex(),
      embedder,
      embeddableClassifications: ["public", "private", "sensitive"],
      minimumSimilarity: 0.3,
      now: () => now,
    });
    const memory = new DurableMemoryService({
      state: repository.productMemoryState(),
      jobs: repository.memoryProjectionJobs(),
      provider,
      content: { readText: async (ref) => (await read(ref)) ?? "" },
      workerId: "memory-dream-worker",
      now: () => now,
    });
    let outside: readonly string[] = [];
    let meaning: MemoryEvidenceAnswer = "unanswered";
    const meaningQuestions: MemoryEvidenceQuestion[] = [];
    const writer = new ProductionMemoryWriter({
      timeZone: fixedTimeZone(TIME_ZONE),
      configuration: scope,
      memory,
      state: repository.productMemoryState(),
      book: repository.memoryBook(),
      threads: repository.threadRepository(),
      payloads,
      protector,
      clock,
      limits: { maximumCharacters: 300, maximumWritesPerRun: 50 },
      ledger: repository.decisionLedger(),
      evidence: async (question) => {
        meaningQuestions.push(question);
        return meaning;
      },
    });
    const prompts: string[] = [];
    const calls: MemoryModelCall[] = [];
    let answer = '{"changes":[]}';
    let failures = 0;
    let refusals = 0;
    let breaks: ((prompt: string) => boolean) | undefined;
    let related: ((query: string) => readonly string[]) | undefined;
    const dream = new ProductionMemoryDream({
      settings: () => ({ ...DEFAULT_DREAM_SETTINGS, ...settings }),
      contextWindow: 200_000,
      store: repository.memoryChangeBatches(),
      state: repository.productMemoryState(),
      writer,
      externalOrigins: async () => outside,
      search: async (_request, query) => {
        const active = await repository.productMemoryState().listActive(OWNER_ID, AGENT_ID);
        const wanted = related?.(query);
        return active
          .filter(({ id }) => wanted === undefined || wanted.includes(id))
          .map(({ id }) => ({ productMemoryId: id }));
      },
      book: repository.memoryBook(),
      payloads,
      protector,
      clock,
      timeZone,
      assertActive: async () => {},
      claimant: () => "lease:memory-dream-fixture",
      externalTag: async () => (kind, value) => `[${kind}:${value.length}]`,
      generate: async (_request, prompt, call) => {
        prompts.push(prompt);
        calls.push(call);
        if (refusals > 0) {
          refusals -= 1;
          throw new MemoryModelNotChargedError(new Error("AI_GATEWAY_AUTH_REJECTED"));
        }
        if (failures > 0 || breaks?.(prompt)) {
          failures = Math.max(0, failures - 1);
          throw new Error("MODEL_REQUEST_FAILED");
        }
        return answer;
      },
      onFailure: (error) => {
        throw error;
      },
    });
    const state = repository.productMemoryState();
    const textOf = async (number: number) => {
      const id = await state.byNumber({ ...scope, number });
      const record = id ? await state.read(id) : undefined;
      return { record, text: record ? await read(record.contentRef) : undefined };
    };
    const request = {
      ...scope,
      runId: createRunId("run-dream"),
      threadId: THREAD_ID,
      modelRef: "fixture-model",
      dataClassification: "private",
    } as unknown as RuntimeRequest;
    const undo = (batchId: string) =>
      undoMemoryChangeBatch(
        {
          store: repository.memoryChangeBatches(),
          state,
          memory,
          book: repository.memoryBook(),
          clock,
        },
        scope,
        batchId,
      );
    return {
      addMessage,
      writer,
      dream,
      prompts,
      calls,
      setAnswer: (value: object) => {
        answer = JSON.stringify(value);
      },
      relatedTo: (pick: (query: string) => readonly string[]) => {
        related = pick;
      },
      failNext: (count: number) => {
        failures = count;
      },
      refuseNext: (count: number) => {
        refusals = count;
      },
      breakOn: (pick: (prompt: string) => boolean) => {
        breaks = pick;
      },
      meaningQuestions,
      readOutside: (origins: readonly string[]) => {
        outside = origins;
      },
      answerMeaning: (answer: MemoryEvidenceAnswer) => {
        meaning = answer;
      },
      setNow: (value: string) => {
        now = value;
      },
      textOf,
      state,
      request,
      undo,
      batches: repository.memoryChangeBatches(),
      book: repository.memoryBook(),
      memory,
      allBatches: () => {
        const direct = openQualifiedDatabase(databasePath);
        const rows = direct
          .prepare(
            `SELECT status, attempts, charged_attempts AS chargedAttempts,
              source_through_message_id AS throughMessageId
            FROM memory_change_batches WHERE kind = 'dream'
            ORDER BY source_through_at, source_through_message_id`,
          )
          .all() as {
          status: string;
          attempts: number;
          chargedAttempts: number;
          throughMessageId: string | null;
        }[];
        direct.close();
        return rows;
      },
      reopenGivenUp: () => {
        const direct = openQualifiedDatabase(databasePath);
        direct
          .prepare(
            "UPDATE memory_change_batches SET status = 'failed', charged_attempts = 0 WHERE status = 'gave_up'",
          )
          .run();
        direct.close();
      },
    };
  }

  async function withOldMemories(timeZone?: OwnerTimeZoneReader) {
    const world = await fixture({}, timeZone);
    await world.addMessage("owner", OLD_WORDS, EARLIER);
    const seed = {
      runId: "run-seed",
      threadId: THREAD_ID,
      ownerWords: [{ text: OLD_WORDS, saidAt: NOW, ref: "message-seed", before: null }],
    };
    const osaka = await world.writer.save({
      ...seed,
      key: "seed-osaka",
      text: "主人住在大阪",
      category: "identity",
      quote: "我一直住在大阪的天王寺区",
    });
    const coffee = await world.writer.save({
      ...seed,
      key: "seed-coffee",
      text: "主人喜欢喝咖啡",
      category: "preference",
      quote: "我平时每天早上都喜欢喝一杯咖啡",
    });
    const coffeeAgain = await world.writer.save({
      ...seed,
      key: "seed-coffee-again",
      text: "主人平时爱喝咖啡",
      category: "preference",
      quote: "我平时每天早上都喜欢喝一杯咖啡",
    });
    await world.addMessage("owner", NEW_WORDS, LAST_NIGHT);
    await world.addMessage(
      "agent",
      "好的，搬家顺利！Mika 一定很可爱。",
      LAST_NIGHT.replace("00.000", "05.000"),
    );
    return { ...world, osaka, coffee, coffeeAgain };
  }

  it("fills a missed memory, updates an outdated one and merges a duplicate, checking every quote against the owner's words", async () => {
    const world = await withOldMemories();
    world.setAnswer({
      changes: [
        {
          action: "update",
          number: world.osaka.number,
          text: "主人2026年12月搬到东京",
          quote: "我下个月搬到东京了",
        },
        {
          action: "save",
          text: "主人养了一只叫Mika的猫",
          category: "relationship",
          quote: "我养了一只叫Mika的猫",
          people: [{ name: "Mika", relation: "猫" }],
        },
        { action: "forget", number: world.coffeeAgain.number, duplicateOf: world.coffee.number },
        { action: "save", text: "主人在京都上班", category: "identity", quote: "我在京都上班" },
        { action: "save", text: "Mika 很可爱", category: "other", quote: "Mika 一定很可爱" },
        { action: "forget", number: 999, duplicateOf: world.coffee.number },
      ],
    });
    const result = await world.dream.runDue(world.request);
    expect(result?.written).toEqual({ created: 1, updated: 1, trashed: 1 });
    expect(result?.skipped).toEqual({ INVALID: 1, MEMORY_WRITE_QUOTE_NOT_OWNER: 2 });
    const [call] = world.calls;
    expect(call?.job).toBe("memory-dream");
    const judged = async (...changes: object[]) => call?.check(JSON.stringify({ changes }));
    const cat = { action: "save", text: "主人养了一只叫Mika的猫", category: "relationship" };
    await expect(judged({ ...cat, quote: "我养了一只叫Mika的猫" })).resolves.toBeUndefined();
    await expect(judged({ ...cat, quote: "我在京都上班" })).rejects.toThrow(
      "MEMORY_DREAM_ANSWER_UNFIT",
    );
    await expect(
      judged({ action: "forget", number: 999, duplicateOf: world.coffee.number }),
    ).rejects.toThrow("MEMORY_DREAM_ANSWER_UNFIT");
    await expect(call?.check("说不好")).rejects.toThrow("MEMORY_DREAM_RESPONSE_INVALID");
    const [prompt] = world.prompts;
    expect(prompt?.startsWith(MEMORY_DREAM.text)).toBe(true);
    expect(prompt).toContain(NEW_WORDS);
    expect(prompt).not.toContain(OLD_WORDS);
    expect(prompt).toContain("主人平时爱喝咖啡");
    expect(prompt?.split("\n").at(-1)).toContain(TIME_ZONE);
    expect((await world.textOf(world.osaka.number)).text).toBe("主人2026年12月搬到东京");
    expect((await world.textOf(world.coffeeAgain.number)).record?.status).toBe("trashed");
    const active = await world.state.listActive(OWNER_ID, AGENT_ID);
    expect(active).toHaveLength(3);
    const batch = await world.batches.read(result?.batchId ?? "");
    expect(batch).toMatchObject({ kind: "dream", status: "completed" });
    expect(batch?.sourceThrough?.messageId).toBe("message-3");
    const items = await world.batches.listItems(result?.batchId ?? "");
    expect(items.map(({ action }) => action)).toEqual(["updated", "created", "trashed"]);
    const doubted = await world.batches.pendingCascades({
      ownerId: OWNER_ID,
      agentId: AGENT_ID,
      limit: 10,
    });
    expect(doubted.map(({ memoryId }) => memoryId)).toEqual([world.osaka.memoryId]);
  });

  it("tells the owner in the conversation only when the dream threw a memory away, not when it only added or rewrote", async () => {
    const reply = [{ id: "reply", role: "agent", runId: "run-dream" }];
    const quiet = await withOldMemories();
    quiet.setAnswer({
      changes: [
        {
          action: "update",
          number: quiet.osaka.number,
          text: "主人2026年12月搬到东京",
          quote: "我下个月搬到东京了",
        },
        {
          action: "save",
          text: "主人养了一只叫Mika的猫",
          category: "relationship",
          quote: "我养了一只叫Mika的猫",
        },
      ],
    });
    const added = await quiet.dream.runDue(quiet.request);
    expect(await quiet.batches.read(added?.batchId ?? "")).toMatchObject({
      sourceRunId: "run-dream",
      sourceThreadId: THREAD_ID,
    });
    expect(
      (
        await memoryNoticesReader(quiet.batches, quiet.book).notices({
          ...scope,
          messages: reply,
        } as never)
      ).size,
    ).toBe(0);

    const loud = await withOldMemories();
    loud.setAnswer({
      changes: [
        { action: "forget", number: loud.coffeeAgain.number, duplicateOf: loud.coffee.number },
      ],
    });
    const thrown = await loud.dream.runDue(loud.request);
    const notices = memoryNoticesReader(loud.batches, loud.book);
    expect((await notices.notices({ ...scope, messages: reply } as never)).get("reply")).toEqual([
      {
        batchId: thrown?.batchId,
        batchIds: [thrown?.batchId],
        kind: "dream",
        stored: 0,
        changed: 0,
        trashed: 1,
        unsure: 0,
        stale: 0,
        rulesChanged: 0,
        rulesWaiting: 0,
        rulesUnsure: 0,
      },
    ]);
    await loud.undo(thrown?.batchId ?? "");
    expect((await notices.notices({ ...scope, messages: reply } as never)).size).toBe(0);
  });

  it("undoes the whole batch, and skips a memory the owner changed after the dream", async () => {
    const world = await withOldMemories();
    world.setAnswer({
      changes: [
        {
          action: "update",
          number: world.osaka.number,
          text: "主人2026年12月搬到东京",
          quote: "我下个月搬到东京了",
        },
        {
          action: "save",
          text: "主人养了一只叫Mika的猫",
          category: "relationship",
          quote: "我养了一只叫Mika的猫",
        },
        { action: "forget", number: world.coffeeAgain.number, duplicateOf: world.coffee.number },
      ],
    });
    const result = await world.dream.runDue(world.request);
    const batchId = result?.batchId ?? "";
    const created = (await world.batches.listItems(batchId)).find(
      ({ action }) => action === "created",
    );
    const undone = await world.undo(batchId);
    expect(undone).toEqual({ undone: 3, skipped: [] });
    expect((await world.textOf(world.osaka.number)).text).toBe("主人住在大阪");
    expect((await world.textOf(world.coffeeAgain.number)).record?.status).toBe("active");
    expect((await world.state.read(created?.memoryId as never))?.status).toBe("trashed");
    expect((await world.batches.read(batchId))?.undoneAt).toBe(NOW);

    const again = await withOldMemories();
    again.setAnswer({
      changes: [
        {
          action: "update",
          number: again.osaka.number,
          text: "主人2026年12月搬到东京",
          quote: "我下个月搬到东京了",
        },
        { action: "forget", number: again.coffeeAgain.number, duplicateOf: again.coffee.number },
      ],
    });
    const second = await again.dream.runDue(again.request);
    await again.writer.update({
      key: "owner-fix",
      runId: "run-owner",
      threadId: THREAD_ID,
      ownerWords: [{ text: NEW_WORDS, saidAt: NOW, ref: "message-seed", before: null }],
      number: again.osaka.number,
      text: "主人下个月搬到东京",
      quote: "我下个月搬到东京了",
    });
    const partial = await again.undo(second?.batchId ?? "");
    expect(partial.undone).toBe(1);
    expect(partial.skipped).toEqual([again.osaka.memoryId]);
    expect((await again.textOf(again.osaka.number)).text).toBe("主人下个月搬到东京");
    expect((await again.textOf(again.coffeeAgain.number)).record?.status).toBe("active");
  });

  it("dreams once a night, again only when enough new owner messages piled up, and not while memory is paused", async () => {
    const world = await withOldMemories();
    await world.dream.runDue(world.request);
    expect(world.prompts).toHaveLength(1);
    await world.addMessage("owner", "今天中午吃了拉面", "2026-12-03T00:50:00.000Z");
    world.setNow("2026-12-03T02:00:00.000Z");
    await world.dream.runDue(world.request);
    expect(world.prompts).toHaveLength(1);
    world.setNow("2026-12-03T16:00:00.000Z");
    await world.book.writeSettings({
      ...scope,
      capturePaused: true,
      updatedAt: "2026-12-03T16:00:00.000Z",
    });
    await world.dream.runDue(world.request);
    expect(world.prompts).toHaveLength(1);
    await world.book.writeSettings({
      ...scope,
      capturePaused: false,
      updatedAt: "2026-12-03T16:00:00.000Z",
    });
    await world.dream.runDue(world.request);
    expect(world.prompts).toHaveLength(2);
    expect(world.prompts[1]).toContain("今天中午吃了拉面");
    expect(world.prompts[1]).not.toContain(NEW_WORDS);
    await world.dream.runDue(world.request);
    expect(world.prompts).toHaveLength(2);
  });

  it("retries a failed dream over the same messages it first saw, and leaves later messages to the next dream", async () => {
    const world = await withOldMemories();
    world.failNext(1);
    await expect(world.dream.runDue(world.request)).rejects.toThrow("MODEL_REQUEST_FAILED");
    expect(world.prompts[0]).toContain(NEW_WORDS);
    const later = "我昨晚把车也卖了";
    await world.addMessage("owner", later, "2026-12-02T12:30:00.000Z");
    await world.dream.runDue(world.request);
    expect(world.prompts).toHaveLength(2);
    expect(world.prompts[1]).toContain(NEW_WORDS);
    expect(world.prompts[1]).not.toContain(later);
    await world.dream.runDue(world.request);
    expect(world.prompts).toHaveLength(3);
    expect(world.prompts[2]).toContain(later);
    expect(world.prompts[2]).not.toContain(NEW_WORDS);
  });

  it("gives up on a dream that keeps failing without skipping messages it never saw", async () => {
    const world = await withOldMemories();
    world.failNext(1000);
    await expect(world.dream.runDue(world.request)).rejects.toThrow("MODEL_REQUEST_FAILED");
    const later = "我昨晚把车也卖了";
    await world.addMessage("owner", later, "2026-12-02T12:30:00.000Z");
    for (let attempt = 0; attempt < 20; attempt += 1)
      await world.dream.runDue(world.request).catch(() => undefined);
    world.failNext(0);
    await world.dream.runDue(world.request);
    expect(
      world.prompts.filter((prompt) => prompt.includes(NEW_WORDS) && prompt.includes(later)),
    ).toEqual([]);
    expect(world.prompts.at(-1)).toContain(later);
  });

  it("[ADR-0335] says the owner's time zone is not known yet when no device has reported one, and names it when one has", async () => {
    const lastWords = async (timeZone?: OwnerTimeZoneReader) => {
      const world = await withOldMemories(timeZone);
      await world.dream.runDue(world.request);
      return world.prompts.at(-1) ?? "";
    };
    const unknown = await lastWords(await unreportedTimeZone(scope));
    expect(unknown).toContain("（主人所在时区 还不知道，这里的时间都按 UTC 给）");
    expect(await lastWords()).toContain(`（主人所在时区 ${TIME_ZONE}）`);
  });

  it("keeps a dream waiting through a long outage of refused model calls, then dreams the same messages once the model answers", async () => {
    const world = await withOldMemories();
    world.refuseNext(20);
    for (let attempt = 0; attempt < 20; attempt += 1)
      await expect(world.dream.runDue(world.request)).rejects.toThrow("AI_GATEWAY_AUTH_REJECTED");
    expect(world.allBatches()).toEqual([
      expect.objectContaining({ status: "failed", attempts: 1, chargedAttempts: 0 }),
    ]);
    expect(await world.batches.position({ ...scope, kind: "dream" })).toBeNull();
    await world.dream.runDue(world.request);
    expect(world.prompts).toHaveLength(21);
    expect(world.prompts.at(-1)).toContain(NEW_WORDS);
    expect(world.allBatches().map(({ status }) => status)).toEqual(["completed"]);
  });

  it("halves a dream that keeps failing after the model was paid, and gives up only the one owner message that breaks it", async () => {
    const world = await fixture();
    const words = [
      "我周一去了京都看红叶",
      "我周二开始学钢琴",
      "这条会让模型一直出错",
      "我周四约了牙医",
    ];
    const ids: string[] = [];
    for (const [index, text] of words.entries())
      ids.push(await world.addMessage("owner", text, `2026-12-02T0${index + 1}:00:00.000Z`));
    world.breakOn((prompt) => prompt.includes("这条会让模型一直出错"));
    for (let attempt = 0; attempt < 30; attempt += 1)
      await world.dream.runDue(world.request).catch(() => undefined);
    const succeeded = world.prompts.filter((prompt) => !prompt.includes("这条会让模型一直出错"));
    for (const text of [words[0], words[1], words[3]])
      expect(succeeded.some((prompt) => prompt.includes(text as string))).toBe(true);
    expect(world.prompts).toHaveLength(11);
    expect(
      world.allBatches().map(({ status, throughMessageId }) => [status, throughMessageId]),
    ).toEqual([
      ["completed", ids[1]],
      ["gave_up", ids[2]],
      ["completed", ids[3]],
    ]);
    expect((await world.batches.position({ ...scope, kind: "dream" }))?.messageId).toBe(ids[3]);
  });

  it("dreams a reopened stretch over its own messages even after later dreams completed", async () => {
    const world = await fixture();
    await world.addMessage("owner", NEW_WORDS, LAST_NIGHT);
    world.failNext(3);
    for (let attempt = 0; attempt < 3; attempt += 1)
      await world.dream.runDue(world.request).catch(() => undefined);
    const later = "我昨晚把车也卖了";
    await world.addMessage("owner", later, "2026-12-02T12:30:00.000Z");
    await world.dream.runDue(world.request);
    expect(world.prompts.at(-1)).toContain(later);
    expect(world.prompts.at(-1)).not.toContain(NEW_WORDS);
    world.reopenGivenUp();
    await world.dream.runDue(world.request);
    expect(world.prompts.at(-1)).toContain(NEW_WORDS);
    expect(world.prompts.at(-1)).not.toContain(later);
    const count = world.prompts.length;
    await world.dream.runDue(world.request);
    expect(world.prompts).toHaveLength(count);
    expect(world.allBatches().map(({ status }) => status)).toEqual(["completed", "completed"]);
  });

  it("sends only memories related to the new conversation, and asks to check only what was stored as the owner's words since, with the words it was stored from", async () => {
    const world = await fixture();
    world.setNow(EARLIER);
    await world.addMessage("owner", OLD_WORDS, EARLIER);
    const seed = {
      runId: "run-seed",
      threadId: THREAD_ID,
      ownerWords: [{ text: OLD_WORDS, saidAt: NOW, ref: "message-seed", before: null }],
    };
    const osaka = await world.writer.save({
      ...seed,
      key: "seed-osaka",
      text: "主人住在大阪",
      category: "identity",
      quote: "我一直住在大阪的天王寺区",
    });
    await world.writer.save({
      ...seed,
      key: "seed-coffee",
      text: "主人喜欢喝咖啡",
      category: "preference",
      quote: "我平时每天早上都喜欢喝一杯咖啡",
    });
    world.setNow(NOW);
    await world.addMessage("agent", "你是不是下个月要搬去东京？", LAST_NIGHT);
    const agreed = await world.addMessage("owner", "对", LAST_NIGHT.replace("00.000", "05.000"));
    await world.writer.save({
      runId: "run-agreed",
      threadId: THREAD_ID,
      ownerWords: [{ text: "对", saidAt: NOW, ref: agreed, before: "你是不是下个月要搬去东京？" }],
      key: "agreed-tokyo",
      text: "主人2026年12月搬到东京",
      category: "event",
      quote: "对",
      source: "owner_agreed",
    });
    const guessed = await world.writer.save({
      runId: "run-agreed",
      threadId: THREAD_ID,
      key: "guess-park",
      text: "主人周末常去天王寺公园",
      category: "other",
      basedOn: [osaka.number],
    });
    world.relatedTo(() => [osaka.memoryId]);
    world.setAnswer({ changes: [{ action: "void", number: guessed.number }] });
    const result = await world.dream.runDue(world.request);
    const prompt = world.prompts[0] ?? "";
    expect(prompt).toContain("主人住在大阪");
    expect(prompt).not.toContain("主人喜欢喝咖啡");
    expect(prompt).toMatch(/"text":"主人2026年12月搬到东京"[^}]*"check":true,"quote":"对"/u);
    expect(prompt.match(/"check":true/gu)).toHaveLength(1);
    expect(prompt).toMatch(/"text":"主人周末常去天王寺公园"[^}]*"recordedOn":"[^"]*"\}/u);
    expect(result?.written).toEqual({ created: 0, updated: 0, trashed: 0 });
    expect(result?.skipped).toEqual({ INVALID: 1 });
    expect((await world.textOf(guessed.number)).record?.status).toBe("active");
  });

  it("[ADR-0378] rewrites a memory that got the owner's words wrong and throws away one the owner never said, and undoing the batch brings both back", async () => {
    const world = await fixture();
    await world.addMessage("agent", "你应该很喜欢爵士乐吧", LAST_NIGHT);
    const tired = "今天好累，花生我是一口都不能吃的";
    const ref = await world.addMessage("owner", tired, LAST_NIGHT.replace("00.000", "05.000"));
    const seed = {
      runId: "run-guess",
      threadId: THREAD_ID,
      ownerWords: [{ text: tired, saidAt: NOW, ref, before: "你应该很喜欢爵士乐吧" }],
    };
    const jazz = await world.writer.save({
      ...seed,
      key: "guess-jazz",
      text: "主人喜欢爵士乐",
      category: "preference",
      quote: "今天好累",
    });
    const peanuts = await world.writer.save({
      ...seed,
      key: "peanuts",
      text: "主人不太爱吃花生",
      category: "health",
      quote: "花生我是一口都不能吃的",
    });
    world.setAnswer({
      changes: [
        { action: "void", number: jazz.number },
        {
          action: "update",
          number: peanuts.number,
          text: "主人完全不能吃花生",
          quote: "花生我是一口都不能吃的",
        },
      ],
    });
    const result = await world.dream.runDue(world.request);
    expect(result?.written).toEqual({ created: 0, updated: 1, trashed: 1 });
    expect((await world.textOf(jazz.number)).record?.status).toBe("trashed");
    const fixed = await world.textOf(peanuts.number);
    expect(fixed.text).toBe("主人完全不能吃花生");
    expect(fixed.record?.attributes).toMatchObject({ origin: "owner", evidenceVerified: true });
    expect(await world.undo(result?.batchId ?? "")).toEqual({ undone: 2, skipped: [] });
    expect((await world.textOf(jazz.number)).record?.status).toBe("active");
    expect((await world.textOf(peanuts.number)).text).toBe("主人不太爱吃花生");
  });

  it("[I-261222-j79w] never judges again a memory it already checked, nor one whose original words are not in front of it", async () => {
    const world = await fixture();
    const said = "我对青霉素过敏";
    const ref = await world.addMessage("owner", said, LAST_NIGHT);
    const saved = await world.writer.save({
      runId: "run-penicillin",
      threadId: THREAD_ID,
      ownerWords: [{ text: said, saidAt: LAST_NIGHT, ref, before: null }],
      key: "penicillin",
      text: "主人对青霉素过敏",
      category: "health",
      quote: said,
    });
    await world.dream.runDue(world.request);
    expect(world.prompts[0]).toMatch(/"check":true,"quote":"我对青霉素过敏"/u);

    const before = await world.textOf(saved.number);
    world.setNow("2026-12-03T03:00:00.000Z");
    await world.memory.revise({
      memoryId: saved.memoryId,
      expectedRevision: before.record?.revision ?? -1,
      attributes: { importancePermille: 600 },
      generationId: await world.book.directGeneration(scope),
    });
    await world.addMessage("owner", "今天去公园散步了", "2026-12-03T04:00:00.000Z");
    world.setNow("2026-12-04T01:00:00.000Z");
    world.setAnswer({ changes: [{ action: "void", number: saved.number }] });
    const second = await world.dream.runDue(world.request);
    expect(world.prompts).toHaveLength(2);
    expect(world.prompts[1]).toContain("主人对青霉素过敏");
    expect(world.prompts[1]).not.toContain('"check":true');
    expect(second?.written).toEqual({ created: 0, updated: 0, trashed: 0 });
    const after = await world.textOf(saved.number);
    expect(after.text).toBe("主人对青霉素过敏");
    expect(after.record?.status).toBe("active");
    expect(after.record?.attributes).toMatchObject({ origin: "owner", evidenceVerified: true });
  });

  it("[I-261222-j79w] leaves a memory alone when the message it was stored from is not part of tonight's conversation", async () => {
    const world = await fixture();
    await world.addMessage("owner", "今天去公园散步了", LAST_NIGHT);
    const saved = await world.writer.save({
      runId: "run-elsewhere",
      threadId: THREAD_ID,
      ownerWords: [
        { text: "对", saidAt: LAST_NIGHT, ref: "message-elsewhere", before: "你对青霉素过敏吗？" },
      ],
      key: "elsewhere",
      text: "主人对青霉素过敏",
      category: "health",
      quote: "对",
      source: "owner_agreed",
    });
    world.setAnswer({ changes: [{ action: "void", number: saved.number }] });
    await world.dream.runDue(world.request);
    expect(world.prompts[0]).toContain("主人对青霉素过敏");
    expect(world.prompts[0]).not.toContain('"check":true');
    expect((await world.textOf(saved.number)).record?.status).toBe("active");
  });

  it("[ADR-0378] checks the meaning before storing the owner's words from a conversation that read outside content, and tries again later when the check gives no answer", async () => {
    const world = await fixture();
    await world.addMessage("agent", "网页上说搬家要提前一个月申请", LAST_NIGHT);
    await world.addMessage("owner", NEW_WORDS, LAST_NIGHT.replace("00.000", "05.000"));
    world.readOutside(["browser_page"]);
    world.setAnswer({
      changes: [
        {
          action: "save",
          text: "主人养了一只叫Mika的猫",
          category: "relationship",
          quote: "我养了一只叫Mika的猫",
        },
      ],
    });
    await expect(world.dream.runDue(world.request)).rejects.toThrow();
    expect(await world.state.listActive(OWNER_ID, AGENT_ID)).toHaveLength(0);
    expect(world.meaningQuestions).toEqual([
      {
        asks: "meaning",
        ownerMessage: NEW_WORDS,
        saidOn: "2026-12-02",
        quote: "我养了一只叫Mika的猫",
        himawariBefore: "网页上说搬家要提前一个月申请",
        memory: "主人养了一只叫Mika的猫",
      },
    ]);
    world.answerMeaning("confirmed");
    const result = await world.dream.runDue(world.request);
    expect(result?.written.created).toBe(1);
    expect(world.prompts).toHaveLength(1);
    const [stored] = await world.state.listActive(OWNER_ID, AGENT_ID);
    expect(stored?.attributes).toMatchObject({ origin: "owner", evidenceVerified: true });
    expect(stored?.sourceRefs.some((ref) => ref.startsWith("external-content:"))).toBe(false);
  });

  it("waits for the night when everything the owner said so far was said today", async () => {
    const world = await fixture();
    await world.addMessage("owner", NEW_WORDS, "2026-12-03T00:30:00.000Z");
    expect(await world.dream.runDue(world.request)).toBeUndefined();
    expect(world.prompts).toHaveLength(0);
    world.setNow("2026-12-03T15:30:00.000Z");
    await world.dream.runDue(world.request);
    expect(world.prompts).toHaveLength(1);
    expect(world.prompts[0]).toContain(NEW_WORDS);
  });

  it("dreams again the same day once the configured number of owner messages has piled up", async () => {
    const world = await fixture({ extraDreamOwnerMessages: 2 });
    await world.addMessage("owner", NEW_WORDS, LAST_NIGHT);
    await world.dream.runDue(world.request);
    expect(world.prompts).toHaveLength(1);
    await world.addMessage("owner", "今天中午吃了拉面", "2026-12-03T00:50:00.000Z");
    await world.dream.runDue(world.request);
    expect(world.prompts).toHaveLength(1);
    await world.addMessage("owner", "晚上去看了电影", "2026-12-03T00:55:00.000Z");
    await world.dream.runDue(world.request);
    expect(world.prompts).toHaveLength(2);
  });

  it("[memory-background-health] tells how many owner messages a same-day dream still waits for, and since when it has been due", async () => {
    const world = await fixture({ extraDreamOwnerMessages: 2 });
    await world.addMessage("owner", NEW_WORDS, LAST_NIGHT);
    expect(await world.dream.backlog(world.request)).toMatchObject({
      kind: "dream",
      state: "due",
      ownerMessagesSince: 1,
      ownerMessagesNeeded: 2,
    });
    await world.dream.runDue(world.request);
    expect(await world.dream.backlog(world.request)).toEqual({
      kind: "dream",
      state: "waiting",
      dueSince: null,
      ownerMessagesSince: 0,
      ownerMessagesNeeded: 2,
    });
    await world.addMessage("owner", "今天中午吃了拉面", "2026-12-03T00:50:00.000Z");
    expect(await world.dream.backlog(world.request)).toMatchObject({
      state: "waiting",
      ownerMessagesSince: 1,
    });
    await world.addMessage("owner", "晚上去看了电影", "2026-12-03T00:55:00.000Z");
    expect(await world.dream.backlog(world.request)).toEqual({
      kind: "dream",
      state: "due",
      dueSince: "2026-12-03T00:55:00.000Z",
      ownerMessagesSince: 2,
      ownerMessagesNeeded: 2,
    });
  });
});
