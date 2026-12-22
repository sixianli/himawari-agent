import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  DurableMemoryService,
  enforceableOwnerRule,
  fixedTimeZone,
  IMPORT_DUPLICATE_DEFAULTS,
  type ImportDuplicateAnswer,
  type MemoryExtractionAuditRecord,
  type MemoryProviderProjectionPort,
  OwnerProfileService,
  type ProactiveModelInvoker,
  type ProductMemoryRecord,
  PushGate,
  RuleReviewService,
  type RuntimeRequest,
} from "@himawari-agent/application";
import { createAgentId, createOwnerId, createRunId, createThreadId } from "@himawari-agent/domain";
import {
  gatewayV2MessageSchema,
  MEMORY_SOURCE_REF_MAX_LENGTH,
  memorySourceState,
} from "@himawari-agent/gateway-contracts";
import {
  applyMigrations,
  loadBundledMigrations,
  openQualifiedDatabase,
  SqliteProductStateRepository,
} from "@himawari-agent/persistence-sqlite";
import { TOOL_RESULT_RULE_ASK_OWNER } from "@himawari-agent/prompt-catalog";
import { createReferenceAdapterSet, legacyClassification } from "@himawari-agent/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BudgetedModel } from "../../apps/agent-service/src/budgeted-model.js";
import { ProductionMemoryClassifier } from "../../apps/agent-service/src/production-memory-classification.ts";
import { ProductionMemoryControl } from "../../apps/agent-service/src/production-memory-control.ts";
import { ProductionImportDuplicateChecker } from "../../apps/agent-service/src/production-memory-import-duplicates.ts";
import {
  MEMORY_FORGET_CAPABILITY_REF,
  MEMORY_SAVE_CAPABILITY_REF,
  MEMORY_UPDATE_CAPABILITY_REF,
  type MemoryWriteAuditRecord,
  ProductionMemoryWriter,
  ProductionMemoryWriteTools,
} from "../../apps/agent-service/src/production-memory-write.ts";
import {
  ProductionOwnerRuleTools,
  ProductionOwnerRuleWriter,
} from "../../apps/agent-service/src/production-owner-rules.ts";
import { ProductionQuietHoursControl } from "../../apps/agent-service/src/production-quiet-hours-control.ts";
import {
  ProductionReminderTools,
  ProductionReminderWriter,
} from "../../apps/agent-service/src/production-reminder-writer.ts";
import { useSqliteContractExecution } from "./sqlite-contract-execution.fixture.ts";

const OWNER_ID = createOwnerId("owner-memory-capture");
const AGENT_ID = createAgentId("agent-memory-capture");
const THREAD_ID = createThreadId("thread-memory-capture");
const T0 = "2026-10-25T12:00:00.000Z";
class RecordingProvider implements MemoryProviderProjectionPort {
  readonly upserts: { memory: ProductMemoryRecord; content: string }[] = [];
  async upsert(input: { readonly memory: ProductMemoryRecord; readonly content: string }) {
    this.upserts.push(input);
    return `provider-${input.memory.id}`;
  }
  async delete() {}
  async search() {
    return [];
  }
  async clearScope() {}
}

describe("memory page, reminders and rules", () => {
  useSqliteContractExecution("direct");
  const directories: string[] = [];
  const repositories: SqliteProductStateRepository[] = [];
  afterEach(async () => {
    await Promise.all(repositories.splice(0).map((repository) => repository.close()));
    await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
  });

  async function setup(message: string) {
    const stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-memory-capture-"));
    directories.push(stateRoot);
    const database = openQualifiedDatabase(path.join(stateRoot, "product.sqlite"));
    applyMigrations(database, await loadBundledMigrations());
    database.prepare("INSERT INTO owners (id, revision) VALUES (?, 0)").run(OWNER_ID);
    database
      .prepare("INSERT INTO agents (id, owner_id, revision) VALUES (?, ?, 0)")
      .run(AGENT_ID, OWNER_ID);
    database
      .prepare(
        `INSERT INTO threads (id, owner_id, agent_id, revision, status, created_at, updated_at)
        VALUES (?, ?, ?, 1, 'open', ?, ?)`,
      )
      .run(THREAD_ID, OWNER_ID, AGENT_ID, T0, T0);
    database.close();
    const repository = await SqliteProductStateRepository.open({
      stateRoot,
      minimumFreeBytes: 0,
      now: () => T0,
    });
    repositories.push(repository);
    const adapters = createReferenceAdapterSet();
    const payloads = repository.payloadStore(OWNER_ID, AGENT_ID);
    let sent = 0;
    const turn = async (role: "owner" | "agent", text: string, runId: string | null) => {
      sent += 1;
      const sequence = sent;
      const contentRef = `payload-${role}-${sequence}`;
      await payloads.put(
        await adapters.payloadProtector.protect({
          ownerId: OWNER_ID,
          agentId: AGENT_ID,
          ref: contentRef,
          dataClassification: "private",
          contentType: "text/plain",
          plaintext: new TextEncoder().encode(text),
          createdAt: T0,
        }),
      );
      const rows = openQualifiedDatabase(path.join(stateRoot, "product.sqlite"));
      rows
        .prepare(
          `INSERT INTO thread_messages (
            id, owner_id, agent_id, thread_id, revision, sequence, role, content_ref,
            classification, committed_at
          ) VALUES (?, ?, ?, ?, 0, ?, ?, ?, 'private', ?)`,
        )
        .run(`message-${sequence}`, OWNER_ID, AGENT_ID, THREAD_ID, sequence, role, contentRef, T0);
      rows.close();
      if (role === "owner" && runId !== null) {
        const seed = openQualifiedDatabase(path.join(stateRoot, "product.sqlite"));
        seed
          .prepare(
            `INSERT INTO triggers (
            id, owner_id, agent_id, thread_id, idempotency_key, source_type, source_id,
            payload_ref, source_proof_ref, occurred_at
          ) VALUES (?, ?, ?, ?, ?, 'user_message', ?, ?, 'proof', ?)`,
          )
          .run(
            `trigger-${runId}`,
            OWNER_ID,
            AGENT_ID,
            THREAD_ID,
            `idempotency-${runId}`,
            `message-${sequence}`,
            contentRef,
            T0,
          );
        seed
          .prepare(
            `INSERT INTO runs (
            id, owner_id, agent_id, thread_id, session_id, trigger_id, revision,
            status, created_at, updated_at
          ) VALUES (?, ?, ?, ?, 'session', ?, 1, 'completed', ?, ?)`,
          )
          .run(runId, OWNER_ID, AGENT_ID, THREAD_ID, `trigger-${runId}`, T0, T0);
        seed.close();
      }
      return contentRef;
    };
    const provider = new RecordingProvider();
    const memory = new DurableMemoryService({
      state: repository.productMemoryState(),
      jobs: repository.memoryProjectionJobs(),
      provider,
      content: {
        readText: async (ref) => {
          const payload = await payloads.get(ref);
          if (!payload) throw new Error("missing");
          return new TextDecoder().decode(await adapters.payloadProtector.unprotect({ payload }));
        },
      },
      workerId: "memory-capture-test",
      now: () => T0,
    });
    const audits: MemoryExtractionAuditRecord[] = [];
    const writes: MemoryWriteAuditRecord[] = [];
    const writer = new ProductionMemoryWriter({
      configuration: { ownerId: OWNER_ID, agentId: AGENT_ID },
      memory,
      state: repository.productMemoryState(),
      book: repository.memoryBook(),
      ledger: repository.decisionLedger(),
      threads: repository.threadRepository(),
      payloads,
      protector: adapters.payloadProtector,
      clock: { now: () => T0 },
      limits: { maximumCharacters: 300, maximumWritesPerRun: 50 },
    });
    const writeTools = new ProductionMemoryWriteTools({
      writer,
      onAudit: (record) => writes.push(record),
    });
    let toolCalls = 0;
    const tool =
      (capabilityRef: string) =>
      async (
        args: Record<string, unknown>,
        options: { readonly runId?: string; readonly externalOrigins?: readonly string[] } = {},
      ) => {
        toolCalls += 1;
        return (await writeTools.run(
          {
            capabilityRef,
            runId: options.runId ?? "run-memory-capture",
            toolCallId: `call-${toolCalls}`,
            arguments: args,
            context: { threadId: THREAD_ID },
          } as never,
          options.externalOrigins ? { externalOrigins: options.externalOrigins } : {},
        )) as { readonly number: number };
      };
    const save = tool(MEMORY_SAVE_CAPABILITY_REF);
    const update = tool(MEMORY_UPDATE_CAPABILITY_REF);
    const forget = tool(MEMORY_FORGET_CAPABILITY_REF);
    const memoryIdOf = async (number: number) => {
      const memoryId = await repository
        .productMemoryState()
        .byNumber({ ownerId: OWNER_ID, agentId: AGENT_ID, number });
      if (!memoryId) throw new Error(`no memory number ${number}`);
      return memoryId as string;
    };
    const remember = async (
      text: string,
      options: {
        readonly quote?: string;
        readonly category?: string;
        readonly runId?: string;
        readonly externalOrigins?: readonly string[];
      } = {},
    ) => {
      const { quote, category, ...call } = options;
      const saved = await save(
        {
          text,
          source: "owner_said",
          quote: quote ?? message,
          ...(category === undefined ? {} : { category }),
        },
        call,
      );
      return memoryIdOf(saved.number);
    };
    const said = async (
      runId: string,
      ownerText: string,
      text: string,
      options: { readonly quote?: string; readonly category?: string } = {},
    ) => {
      await turn("owner", ownerText, runId);
      return remember(text, { quote: options.quote ?? ownerText, runId, ...options });
    };
    const numberOf = async (memoryId: string) => {
      const [found] = await repository
        .productMemoryState()
        .numbers({ ownerId: OWNER_ID, agentId: AGENT_ID, memoryIds: [memoryId as never] });
      if (!found) throw new Error(`no number for ${memoryId}`);
      return found.number;
    };
    const revise = async (
      memoryId: string,
      runId: string,
      ownerText: string,
      text: string,
      quote: string = ownerText,
    ) => {
      await turn("owner", ownerText, runId);
      await update(
        { number: await numberOf(memoryId), text, source: "owner_said", quote },
        { runId },
      );
    };
    const supersede = async (oldId: string, newId: string) => {
      const record = await repository.productMemoryState().read(newId as never);
      if (!record) throw new Error("no replacing memory");
      await memory.applyProposal(
        { decision: "create", memory: record as never, supersedes: oldId as never },
        await repository.memoryBook().directGeneration({ ownerId: OWNER_ID, agentId: AGENT_ID }),
      );
    };
    const requestFor = (runId: string) =>
      ({
        ownerId: OWNER_ID,
        agentId: AGENT_ID,
        runId: createRunId(runId),
        threadId: THREAD_ID,
        modelRef: "primary",
        dataClassification: "private",
      }) as unknown as RuntimeRequest;
    await turn("owner", message, "run-memory-capture");
    const clock = { value: T0 };
    const ownerChose = { value: false };
    const ruleWriter = new ProductionOwnerRuleWriter({
      configuration: { ownerId: OWNER_ID, agentId: AGENT_ID },
      rules: repository.ownerRules(),
      reviews: repository.ruleReviews(),
      memory,
      memories: repository.productMemoryState(),
      book: repository.memoryBook(),
      threads: repository.threadRepository(),
      payloads,
      protector: adapters.payloadProtector,
      clock: { now: () => clock.value },
    });
    const actionRules = {
      list: vi.fn(async () => [
        {
          ruleId: "action_preauthorize_owner_data",
          revision: 1,
          outcome: "allow_preauthorized" as const,
          examplesHit: 2,
          examplesMiss: 6,
          askFirst: false,
        },
      ]),
      setAskFirst: vi.fn(async () => undefined),
    };
    const classifyOutputs: string[] = [];
    const classifyPrompts: string[] = [];
    const classifyFailures: unknown[] = [];
    const classifier = new ProductionMemoryClassifier({
      model: new BudgetedModel({
        model: {
          estimateMicros: () => 10,
          generate: async ({ prompt }) => {
            classifyPrompts.push(prompt);
            const output = classifyOutputs.shift();
            if (output === undefined) throw new Error("MODEL_NOT_COMPLETED");
            return { output, costMicros: 10 };
          },
        },
        dailyLimitMicros: 1_000,
        timeZone: fixedTimeZone("Asia/Shanghai"),
        now: () => clock.value,
      }),
      batchCharacters: 6000,
      outputTokensPerItem: 60,
      newId: () => "classify",
      onFailure: (error) => classifyFailures.push(error),
    });
    const duplicateAnswers: (ImportDuplicateAnswer | undefined)[] = [];
    const duplicateRequests: {
      existing: readonly { key: string; text: string }[];
      candidates: readonly { text: string }[];
    }[] = [];
    const duplicateSettings = { ...IMPORT_DUPLICATE_DEFAULTS };
    const importDuplicates = new ProductionImportDuplicateChecker({
      decision: {
        decide: async ({ existing, candidates }) => {
          duplicateRequests.push({ existing, candidates });
          return candidates.map(() => duplicateAnswers.shift());
        },
      },
      settings: duplicateSettings,
      onFailure: () => {},
    });
    const control = new ProductionMemoryControl({
      classifier,
      importDuplicates,
      configuration: { ownerId: OWNER_ID, agentId: AGENT_ID },
      state: repository.productMemoryState(),
      jobs: repository.memoryProjectionJobs(),
      actionRules,
      unitOfWork: repository.unitOfWork(),
      memory,
      reminders: repository.memoryReminders(),
      ownerRules: ruleWriter,
      reviews: { memories: repository.memoryReviews(), rules: repository.ruleReviews() },
      ledger: repository.decisionLedger(),
      book: repository.memoryBook(),
      profile: new OwnerProfileService({
        timeZone: fixedTimeZone("UTC"),
        state: repository.productMemoryState(),
        pins: repository.memoryBook(),
        readText: async (record) => {
          const payload = await payloads.get(record.contentRef);
          return payload
            ? new TextDecoder().decode(await adapters.payloadProtector.unprotect({ payload }))
            : undefined;
        },
        storeText: async () => {},
        digest: (text) => String(text.length),
      }),
      payloads,
      protector: adapters.payloadProtector,
      clock: { now: () => clock.value },
      timeZone: fixedTimeZone("Asia/Shanghai"),
      onAudit: (record) => audits.push(record),
    });
    const reminderTools = new ProductionReminderTools({
      writer: new ProductionReminderWriter({
        configuration: { ownerId: OWNER_ID, agentId: AGENT_ID },
        memory,
        state: repository.productMemoryState(),
        book: repository.memoryBook(),
        reminders: repository.memoryReminders(),
        payloads,
        protector: adapters.payloadProtector,
        clock: { now: () => clock.value },
        timeZone: fixedTimeZone("Asia/Shanghai"),
      }),
      timeZone: fixedTimeZone("Asia/Shanghai"),
      runSources: repository.runExecutionSource(OWNER_ID, AGENT_ID),
    });
    const protect = async (
      ref: string,
      text: string,
      dataClassification: "private" | "sensitive" | "restricted" = "private",
      agentId: string = AGENT_ID,
    ) =>
      (agentId === AGENT_ID ? payloads : repository.payloadStore(OWNER_ID, agentId as never)).put(
        await adapters.payloadProtector.protect({
          ownerId: OWNER_ID,
          agentId: agentId as never,
          ref,
          dataClassification: legacyClassification(dataClassification),
          contentType: "text/plain",
          plaintext: new TextEncoder().encode(text),
          createdAt: T0,
        }),
      );
    const ledgerEntries = () =>
      repository.decisionLedger().list({
        ownerId: OWNER_ID,
        agentId: AGENT_ID,
        kind: "memory_candidate",
        since: "1970-01-01T00:00:00.000Z",
        limit: 100,
      });
    const plaintext = async (ref: string | null) => {
      const payload = ref === null ? undefined : await payloads.get(ref);
      return payload
        ? new TextDecoder().decode(await adapters.payloadProtector.unprotect({ payload }))
        : undefined;
    };
    const sql = (run: (database: ReturnType<typeof openQualifiedDatabase>) => void) => {
      const rows = openQualifiedDatabase(path.join(stateRoot, "product.sqlite"));
      try {
        run(rows);
      } finally {
        rows.close();
      }
    };
    return {
      sql,
      clock,
      repository,
      memory,
      provider,
      ledgerEntries,
      plaintext,
      save,
      update,
      forget,
      writes,
      remember,
      said,
      supersede,
      revise,
      numberOf,
      memoryIdOf,
      control,
      actionRules,
      reminderTools,
      ruleTools: new ProductionOwnerRuleTools(ruleWriter, async () => ownerChose.value),
      ruleWriter,
      ownerChose,
      protector: adapters.payloadProtector,
      protect,
      request: requestFor("run-memory-capture"),
      requestFor,
      turn,
      audits,
      classifyOutputs,
      classifyPrompts,
      classifyFailures,
      duplicateAnswers,
      duplicateRequests,
      duplicateSettings,
    };
  }

  const envelope = {
    schemaVersion: "gateway.v2",
    messageId: "message",
    correlationId: "correlation",
    causationId: null,
    dataClassification: "private",
    risk: "medium",
    authorizationRef: null,
    scope: { ownerId: OWNER_ID, agentId: AGENT_ID },
    authority: { deploymentId: "deployment", authorityEpoch: 1, fencingToken: 1 },
    actor: { actorType: "owner", actorId: OWNER_ID },
    idempotencyKey: "idempotency",
  } as const;
  const overview = async (control: ProductionMemoryControl) => {
    const snapshot = await control.query({
      ...envelope,
      kind: "query",
      type: "memory.overview.read",
      payload: {},
    } as never);
    if (snapshot.type !== "memory.overview.snapshot") throw new Error("snapshot");
    return snapshot.payload;
  };
  const mutate = (
    control: ProductionMemoryControl,
    memoryId: string,
    expectedRevision: number,
    action: "correct" | "delete" | "recover" | "restore",
    contentRef: string | null,
  ) =>
    control.execute({
      ...envelope,
      kind: "command",
      type: "memory.mutate",
      payload: { memoryId, action, expectedRevision, contentRef },
    } as never);

  it("[MH-1] keeps every version of a fact the Owner keeps changing, with the Owner's words for each", async () => {
    const context = await setup("我超想出去玩，周末去哪儿都行");
    const first = await context.remember("主人很喜欢出去玩", { category: "preference" });
    const second = await context.said(
      "run-out-2",
      "其实我不爱出门，有点社恐",
      "主人不爱出去玩，有社恐",
      { category: "preference" },
    );
    await context.supersede(first, second);
    await context.revise(
      second,
      "run-out-4",
      "我不想出门，最近都宅在家打游戏",
      "主人不想出门，最近都宅在家打游戏",
      "最近都宅在家打游戏",
    );
    const third = await context.said(
      "run-out-5",
      "现在又想出去玩了，想有人带我",
      "主人想有人带他出去玩",
      { category: "preference", quote: "现在又想出去玩了" },
    );
    await context.supersede(second, third);
    expect(context.writes.filter(({ outcome }) => outcome === "rejected")).toEqual([]);
    const byId = async () =>
      new Map((await overview(context.control)).memories.map((item) => [item.memoryId, item]));
    const nodes = (memory: { history: readonly Record<string, unknown>[] } | undefined) =>
      memory?.history.map(({ kind, text, quote, sourceThreadId, sourceDeleted }) => ({
        kind,
        text,
        quote,
        sourceThreadId,
        sourceDeleted,
      }));
    const view = await byId();
    expect(view.get(first)).toMatchObject({ supersededBy: second });
    expect(view.get(second)).toMatchObject({
      supersededBy: third,
      text: "主人不想出门，最近都宅在家打游戏",
    });
    expect(view.get(third)).toMatchObject({ supersededBy: null });
    const from = { sourceThreadId: THREAD_ID, sourceDeleted: false };
    expect(nodes(view.get(first))).toEqual([
      {
        kind: "created",
        text: "主人很喜欢出去玩",
        quote: "我超想出去玩，周末去哪儿都行",
        ...from,
      },
    ]);
    expect(nodes(view.get(second))).toEqual([
      {
        kind: "created",
        text: "主人不爱出去玩，有社恐",
        quote: "其实我不爱出门，有点社恐",
        ...from,
      },
      {
        kind: "updated",
        text: "主人不想出门，最近都宅在家打游戏",
        quote: "最近都宅在家打游戏",
        ...from,
      },
    ]);
    expect(nodes(view.get(third))).toEqual([
      {
        kind: "created",
        text: "主人想有人带他出去玩",
        quote: "现在又想出去玩了",
        ...from,
      },
    ]);
    const current = view.get(third);
    if (!current) throw new Error("current");
    await context.protect("payload-out-edit", "主人想有人带他去海边玩");
    await mutate(context.control, third, current.revision, "correct", "payload-out-edit");
    const restoredFrom = (await byId()).get(second);
    if (!restoredFrom) throw new Error("second");
    await mutate(context.control, second, restoredFrom.revision, "restore", null);
    const after = await byId();
    expect(nodes(after.get(third))?.map(({ kind, text }) => [kind, text])).toEqual([
      ["created", "主人想有人带他出去玩"],
      ["edited", "主人想有人带他去海边玩"],
    ]);
    expect(nodes(after.get(third))?.[1]).toMatchObject({ quote: null, sourceThreadId: null });
    expect(nodes(after.get(second))?.map(({ kind }) => kind)).toEqual([
      "created",
      "updated",
      "restored",
    ]);
  });

  const viaGateway = async (
    control: ProductionMemoryControl,
    type: string,
    payload: Record<string, unknown>,
    key: string,
  ) =>
    control.execute(
      gatewayV2MessageSchema.parse({
        ...envelope,
        idempotencyKey: key,
        kind: "command",
        type,
        payload,
      }) as never,
    );
  const gatewayOverview = async (control: ProductionMemoryControl) => {
    const { idempotencyKey: _, ...snapshotEnvelope } = envelope;
    const payload = await overview(control);
    return (
      gatewayV2MessageSchema.parse({
        ...snapshotEnvelope,
        kind: "snapshot",
        type: "memory.overview.snapshot",
        payload,
      }) as { payload: typeof payload }
    ).payload;
  };
  const restoreVersion = (
    control: ProductionMemoryControl,
    memoryId: string,
    expectedRevision: number,
    historyId: number,
    key: string,
  ) =>
    viaGateway(
      control,
      "memory.mutate",
      { memoryId, action: "restore_version", expectedRevision, contentRef: null, historyId },
      key,
    );

  it("[P3-7] rolls a memory edited three times back to its first version and keeps every earlier step", async () => {
    const context = await setup("请记住，我最喜欢的颜色是蓝色。");
    await context.remember("主人最喜欢的颜色是蓝色", { quote: "我最喜欢的颜色是蓝色" });
    const edits = ["主人最喜欢的颜色是深蓝色", "主人最喜欢的颜色是绿色", "主人最喜欢的颜色是红色"];
    for (const [index, text] of edits.entries()) {
      const [current] = (await gatewayOverview(context.control)).memories;
      if (!current) throw new Error("memory");
      await context.protect(`payload-edit-${index}`, text);
      await viaGateway(
        context.control,
        "memory.mutate",
        {
          memoryId: current.memoryId,
          action: "correct",
          expectedRevision: current.revision,
          contentRef: `payload-edit-${index}`,
          historyId: null,
        },
        `edit-${index}`,
      );
    }
    const [edited] = (await gatewayOverview(context.control)).memories;
    if (!edited) throw new Error("edited");
    expect(edited.text).toBe("主人最喜欢的颜色是红色");
    const before = edited.history;
    expect(before.map(({ kind, text }) => [kind, text])).toEqual([
      ["created", "主人最喜欢的颜色是蓝色"],
      ["edited", "主人最喜欢的颜色是深蓝色"],
      ["edited", "主人最喜欢的颜色是绿色"],
      ["edited", "主人最喜欢的颜色是红色"],
    ]);
    const first = before[0];
    if (!first) throw new Error("first version");
    await restoreVersion(
      context.control,
      edited.memoryId,
      edited.revision,
      first.historyId,
      "restore-first",
    );
    await context.memory.runProjectionBatch(5);
    const [restored] = (await gatewayOverview(context.control)).memories;
    if (!restored) throw new Error("restored");
    expect(restored.text).toBe(first.text);
    expect(restored.revision).toBe(edited.revision + 1);
    expect(restored.history.slice(0, 4)).toEqual(before);
    expect(restored.history.slice(4)).toEqual([
      expect.objectContaining({
        kind: "restored",
        text: first.text,
        sourceThreadId: null,
      }),
    ]);
    const state = context.repository.productMemoryState();
    const record = await state.read(edited.memoryId as never);
    const [created] = await state.listHistory({
      ownerId: OWNER_ID,
      agentId: AGENT_ID,
      memoryIds: [edited.memoryId as never],
    });
    expect(record?.contentRef).toBe(created?.contentRef);
    expect(context.provider.upserts.at(-1)?.content).toBe(first.text);

    await expect(
      restoreVersion(
        context.control,
        restored.memoryId,
        restored.revision,
        first.historyId,
        "restore-again",
      ),
    ).rejects.toThrow("MEMORY_VERSION_ALREADY_CURRENT");
    await expect(
      restoreVersion(
        context.control,
        restored.memoryId,
        edited.revision,
        before[2]?.historyId ?? 0,
        "restore-stale",
      ),
    ).rejects.toThrow("MEMORY_REVISION_CHANGED");
    await context.protect("payload-coffee", "我每天必须喝咖啡");
    await viaGateway(
      context.control,
      "memory.create",
      {
        contentRef: "payload-coffee",
        category: "preference",
        subCategory: null,
        pinned: false,
      },
      "manual-coffee",
    );
    const coffee = (await gatewayOverview(context.control)).memories.find(({ text }) =>
      text.includes("咖啡"),
    );
    if (!coffee) throw new Error("coffee");
    await expect(
      restoreVersion(
        context.control,
        coffee.memoryId,
        coffee.revision,
        before[2]?.historyId ?? 0,
        "restore-foreign",
      ),
    ).rejects.toThrow("MEMORY_VERSION_NOT_FOUND");
    expect(() =>
      gatewayV2MessageSchema.parse({
        ...envelope,
        kind: "command",
        type: "memory.mutate",
        payload: {
          memoryId: restored.memoryId,
          action: "restore_version",
          expectedRevision: restored.revision,
          contentRef: null,
          historyId: null,
        },
      }),
    ).toThrow("historyId");
    expect(() =>
      gatewayV2MessageSchema.parse({
        ...envelope,
        kind: "command",
        type: "memory.mutate",
        payload: {
          memoryId: restored.memoryId,
          action: "delete",
          expectedRevision: restored.revision,
          contentRef: null,
          historyId: first.historyId,
        },
      }),
    ).toThrow("historyId");
    const [after] = (await gatewayOverview(context.control)).memories.filter(
      ({ memoryId }) => memoryId === restored.memoryId,
    );
    expect(after?.history).toEqual(restored.history);
  });

  it("[P3-7] restores an earlier wording of a replaced memory into the current one", async () => {
    const context = await setup("我住在杭州");
    const oldId = await context.remember("主人住在杭州", { category: "identity" });
    await context.revise(oldId, "run-home-2", "其实我住在杭州西湖边", "主人住在杭州西湖边");
    const middleId = await context.said("run-home-3", "我搬到南京了", "主人住在南京", {
      category: "identity",
    });
    await context.supersede(oldId, middleId);
    const headId = await context.said("run-home-4", "我又搬到上海了", "主人住在上海", {
      category: "identity",
    });
    await context.supersede(middleId, headId);
    const old = { memoryId: oldId };
    const middle = { memoryId: middleId };
    const view = await gatewayOverview(context.control);
    const replaced = view.memories.find(({ memoryId }) => memoryId === old.memoryId);
    const head = view.memories.find(({ supersededBy }) => supersededBy === null);
    if (!replaced || !head) throw new Error("chain");
    expect(replaced.supersededBy).toBe(middle.memoryId);
    expect(view.memories.find(({ memoryId }) => memoryId === middle.memoryId)?.supersededBy).toBe(
      head.memoryId,
    );
    const earliest = replaced.history[0];
    expect(earliest).toMatchObject({ kind: "created", text: "主人住在杭州" });
    if (!earliest) throw new Error("earliest");
    await expect(
      restoreVersion(
        context.control,
        middle.memoryId,
        view.memories.find(({ memoryId }) => memoryId === middle.memoryId)?.revision ?? 0,
        earliest.historyId,
        "restore-into-replaced",
      ),
    ).rejects.toThrow("MEMORY_VERSION_TARGET_NOT_CURRENT");
    const state = context.repository.productMemoryState();
    await restoreVersion(
      context.control,
      head.memoryId,
      head.revision,
      earliest.historyId,
      "restore-replaced",
    );
    const after = await gatewayOverview(context.control);
    const current = after.memories.find(({ memoryId }) => memoryId === head.memoryId);
    expect(current?.text).toBe("主人住在杭州");
    expect(current?.history.map(({ kind, text }) => [kind, text])).toEqual([
      ["created", "主人住在上海"],
      ["restored", "主人住在杭州"],
    ]);
    expect(after.memories.find(({ memoryId }) => memoryId === old.memoryId)).toEqual(replaced);
    const record = await state.read(head.memoryId as never);
    const [own] = await state.listHistory({
      ownerId: OWNER_ID,
      agentId: AGENT_ID,
      memoryIds: [old.memoryId as never],
    });
    expect(record?.contentRef).toBe(own?.contentRef);
    expect(record).toMatchObject({ inference: false, confidencePermille: 1000 });
    await viaGateway(
      context.control,
      "memory.mutate",
      {
        ...{ memoryId: old.memoryId, action: "delete", contentRef: null, historyId: null },
        expectedRevision: replaced.revision,
      },
      "trash-old",
    );
    const restoredHead = await state.read(head.memoryId as never);
    await expect(
      restoreVersion(
        context.control,
        head.memoryId,
        restoredHead?.revision ?? 0,
        replaced.history[1]?.historyId ?? 0,
        "restore-trashed",
      ),
    ).rejects.toThrow("MEMORY_VERSION_NOT_FOUND");
  });

  it("[P3-7] restores an earlier wording stored as public as it is, because public now reads as private", async () => {
    const context = await setup("我住在杭州");
    await context.remember("主人住在杭州", { quote: "我住在杭州" });
    const [memory] = (await gatewayOverview(context.control)).memories;
    if (!memory) throw new Error("memory");
    await context.protect("payload-public", "主人住在浙江", "public" as never);
    context.sql((database) => {
      database
        .prepare(
          `INSERT INTO memory_history_events (memory_id, kind, content_ref, occurred_at)
          VALUES (?, 'edited', 'payload-public', ?)`,
        )
        .run(memory.memoryId, T0);
    });
    const older = (await gatewayOverview(context.control)).memories[0]?.history.at(-1);
    expect(older).toMatchObject({ text: "主人住在浙江" });
    const options = (context.control as unknown as { options: { memory: DurableMemoryService } })
      .options;
    const real = options.memory;
    options.memory = Object.assign(Object.create(real), {
      restoreVersion: async () => {
        throw new Error("MEMORY_REVISION_CHANGED_DURING_SAVE");
      },
    });
    await expect(
      restoreVersion(
        context.control,
        memory.memoryId,
        memory.revision,
        older?.historyId ?? 0,
        "restore-public-lost",
      ),
    ).rejects.toThrow("MEMORY_REVISION_CHANGED_DURING_SAVE");
    options.memory = real;
    expect(
      await context.plaintext(
        `memory-version:${memory.memoryId}:${memory.revision}:${older?.historyId}`,
      ),
    ).toBeUndefined();
    await restoreVersion(
      context.control,
      memory.memoryId,
      memory.revision,
      older?.historyId ?? 0,
      "restore-public",
    );
    const record = await context.repository.productMemoryState().read(memory.memoryId as never);
    expect(record?.contentRef).toBe("payload-public");
    expect(record?.dataClassification).toBe("private");
    expect(await context.plaintext(record?.contentRef ?? null)).toBe("主人住在浙江");
    expect((await gatewayOverview(context.control)).memories[0]?.text).toBe("主人住在浙江");
  });

  it("[P3-7] refuses to copy an earlier wording that holds a password or key into a memory", async () => {
    const context = await setup("我住在杭州");
    await context.remember("主人住在杭州", { quote: "我住在杭州" });
    const [memory] = (await gatewayOverview(context.control)).memories;
    if (!memory) throw new Error("memory");
    await context.protect("payload-secret", "主人在杭州看心理医生", "restricted");
    context.sql((database) => {
      database
        .prepare(
          `INSERT INTO memory_history_events (memory_id, kind, content_ref, occurred_at)
          VALUES (?, 'edited', 'payload-secret', ?)`,
        )
        .run(memory.memoryId, T0);
    });
    const secret = (await gatewayOverview(context.control)).memories[0]?.history.at(-1);
    expect(secret).toMatchObject({ text: "主人在杭州看心理医生" });
    await expect(
      restoreVersion(
        context.control,
        memory.memoryId,
        memory.revision,
        secret?.historyId ?? 0,
        "restore-secret",
      ),
    ).rejects.toThrow("MEMORY_VERSION_CLASSIFICATION_HIGHER");
    await context.protect("payload-spaced", "主人住在杭州 ");
    context.sql((database) => {
      database
        .prepare(
          `INSERT INTO memory_history_events (memory_id, kind, content_ref, stance, occurred_at)
          VALUES (?, 'edited', 'payload-spaced', NULL, ?)`,
        )
        .run(memory.memoryId, T0);
    });
    const spaced = (await gatewayOverview(context.control)).memories[0]?.history.at(-1);
    await expect(
      restoreVersion(
        context.control,
        memory.memoryId,
        memory.revision,
        spaced?.historyId ?? 0,
        "restore-spaced",
      ),
    ).rejects.toThrow("MEMORY_VERSION_ALREADY_CURRENT");
    expect((await gatewayOverview(context.control)).memories[0]?.text).toBe("主人住在杭州");
  });

  it("lets the Owner correct and delete a Memory and keeps the memory index in step", async () => {
    const context = await setup("请记住，我最喜欢的颜色是蓝色。");
    await context.remember("主人最喜欢的颜色是蓝色", { quote: "我最喜欢的颜色是蓝色" });
    await context.memory.runProjectionBatch(5);
    const [memory] = (await overview(context.control)).memories;
    if (!memory) throw new Error("memory");
    await context.protect("payload-edit", "主人最喜欢的颜色是深蓝色");
    await mutate(context.control, memory.memoryId, memory.revision, "correct", "payload-edit");
    await context.memory.runProjectionBatch(5);
    const [corrected] = (await overview(context.control)).memories;
    expect(corrected?.text).toBe("主人最喜欢的颜色是深蓝色");
    expect(context.provider.upserts.at(-1)?.content).toBe("主人最喜欢的颜色是深蓝色");
    await expect(
      mutate(context.control, memory.memoryId, memory.revision, "delete", null),
    ).rejects.toThrow("MEMORY_REVISION_CHANGED");
    if (!corrected) throw new Error("corrected");
    await mutate(context.control, memory.memoryId, corrected.revision, "delete", null);
    expect((await overview(context.control)).memories.map(({ status }) => status)).toEqual([
      "trashed",
    ]);
    const jobs = await context.repository
      .memoryProjectionJobs()
      .listByMemory(memory.memoryId as never);
    expect(jobs.map(({ operation }) => operation)).toContain("delete");
  });

  it("schedules a reminder for a commitment and lets the Owner snooze and dismiss it", async () => {
    const context = await setup("我答应老板周五下午三点前交季度报告，提前一小时提醒我。");
    const { reminderId } = (await context.reminderTools.run({
      runId: createRunId("run-memory-capture"),
      toolCallId: "call-report",
      capabilityRef: "reminder.set",
      capabilityHandleRef: null,
      arguments: {
        text: "主人答应老板周五下午三点前交季度报告",
        due: "2026-10-30T15:00",
        remindBefore: 60,
        repeat: "none",
      },
      dataClassification: "private",
      context: { threadId: THREAD_ID },
    } as never)) as { reminderId: string };
    const reminders = context.repository.memoryReminders();
    expect(await reminders.read(reminderId)).toMatchObject({
      dueAt: "2026-10-30T07:00:00.000Z",
      remindAt: "2026-10-30T06:00:00.000Z",
      repeat: "none",
      status: "scheduled",
    });
    expect((await overview(context.control)).reminders).toEqual([]);
    const revision = await context.control.revision();
    context.clock.value = "2026-10-30T06:05:00.000Z";
    expect(await context.control.revision()).not.toBe(revision);
    expect((await overview(context.control)).reminders).toEqual([
      {
        reminderId,
        text: "主人答应老板周五下午三点前交季度报告",
        dueAt: "2026-10-30T07:00:00.000Z",
        remindAt: "2026-10-30T06:00:00.000Z",
        sourceThreadId: THREAD_ID,
      },
    ]);
    const answer = (action: "dismiss" | "snooze" | "restore") =>
      context.control.execute({
        ...envelope,
        kind: "command",
        type: "memory.reminder.respond",
        payload: { reminderId, action },
      } as never);
    await answer("snooze");
    expect((await reminders.read(reminderId))?.remindAt).toBe("2026-10-30T07:05:00.000Z");
    expect((await overview(context.control)).reminders).toEqual([]);
    context.clock.value = "2026-10-30T07:06:00.000Z";
    expect((await overview(context.control)).reminders).toHaveLength(1);
    await answer("dismiss");
    expect(await reminders.read(reminderId)).toMatchObject({
      status: "dismissed",
      dismissedAt: "2026-10-30T07:06:00.000Z",
    });
    expect((await overview(context.control)).reminders).toEqual([]);
    await context.control.execute({
      ...envelope,
      kind: "command",
      type: "memory.reminder.respond",
      payload: { reminderId, action: "cancel" },
    } as never);
    expect(await reminders.read(reminderId)).toMatchObject({
      status: "cancelled",
      dismissedAt: "2026-10-30T07:06:00.000Z",
    });
    for (const action of ["dismiss", "snooze"] as const)
      await expect(answer(action)).rejects.toThrow("MEMORY_REMINDER_CANCELLED");
    expect(await reminders.read(reminderId)).toMatchObject({ status: "cancelled" });
    expect((await overview(context.control)).reminders).toEqual([]);
    expect((await overview(context.control)).cancelled).toMatchObject([
      { reminderId, dueAt: "2026-10-30T07:00:00.000Z" },
    ]);
    await answer("restore");
    expect(await reminders.read(reminderId)).toMatchObject({
      status: "scheduled",
      dismissedAt: null,
      remindAt: "2026-10-30T07:05:00.000Z",
    });
    expect((await overview(context.control)).reminders).toHaveLength(1);
    expect((await overview(context.control)).cancelled).toEqual([]);
    await expect(answer("restore")).rejects.toThrow("MEMORY_REMINDER_NOT_CANCELLED");
    await expect(
      context.control.execute({
        ...envelope,
        kind: "command",
        type: "memory.reminder.respond",
        payload: { reminderId: "reminder:missing", action: "dismiss" },
      } as never),
    ).rejects.toThrow("MEMORY_REMINDER_NOT_FOUND");
  });

  it("keeps reminder and memory ids within the gateway limit when the command key or tool call id is as long as allowed", async () => {
    const context = await setup("请记住，我最喜欢的颜色是蓝色。");
    await context.remember("主人最喜欢的颜色是蓝色", { quote: "我最喜欢的颜色是蓝色" });
    await context.protect("payload-long", "给妈妈打电话");
    const longKey = `page-${"k".repeat(123)}`;
    const page = { contentRef: "payload-long", due: "2026-10-26", repeat: "none" };
    const created = await command(context.control, "memory.reminder.create", page, longKey);
    const replay = await command(context.control, "memory.reminder.create", page, longKey);
    expect(replay).toEqual({ resultRef: created.resultRef, replayed: true });
    const other = await command(
      context.control,
      "memory.reminder.create",
      page,
      `page-${"k".repeat(122)}x`,
    );
    expect(other.resultRef).not.toBe(created.resultRef);
    const shortened = String(created.resultRef).slice("reminder:memory:reminder:owner:".length);
    expect(shortened).toMatch(/\.[0-9a-f]{64}$/u);
    const lookalike = await command(context.control, "memory.reminder.create", page, shortened);
    expect(lookalike.resultRef).not.toBe(created.resultRef);
    expect(String(lookalike.resultRef).length).toBeLessThanOrEqual(128);
    const tool = (await context.reminderTools.run({
      runId: createRunId(`run-${"r".repeat(120)}`),
      toolCallId: `call-${"c".repeat(120)}`,
      capabilityRef: "reminder.set",
      capabilityHandleRef: null,
      arguments: { text: "周五交周报", due: "2026-10-30T15:00", repeat: "none" },
      dataClassification: "private",
      context: { threadId: THREAD_ID },
    } as never)) as { reminderId: string };
    const snapshot = await context.control.query({
      ...envelope,
      kind: "query",
      type: "memory.overview.read",
      payload: {},
    } as never);
    const { idempotencyKey: _queryKey, ...message } = snapshot as unknown as Record<
      string,
      unknown
    >;
    const parsed = gatewayV2MessageSchema.parse(message);
    if (parsed.type !== "memory.overview.snapshot") throw new Error("snapshot");
    expect(parsed.payload.upcoming.map(({ reminderId }) => reminderId).sort()).toEqual(
      [created.resultRef, other.resultRef, lookalike.resultRef, tool.reminderId].sort(),
    );
    await context.control.execute({
      ...envelope,
      kind: "command",
      type: "memory.reminder.respond",
      payload: { reminderId: tool.reminderId, action: "cancel" },
    } as never);
    expect(await context.repository.memoryReminders().read(tool.reminderId)).toMatchObject({
      status: "cancelled",
    });
  });

  it("keeps a reminder set from the conversation out of the remembered list while the fact the owner stated stays", async () => {
    const context = await setup("请记住，我最喜欢的颜色是蓝色。");
    await context.remember("主人最喜欢的颜色是蓝色", { quote: "我最喜欢的颜色是蓝色" });
    const set = (await context.reminderTools.run({
      runId: createRunId("run-sleep-reminder"),
      toolCallId: "call-sleep",
      capabilityRef: "reminder.set",
      capabilityHandleRef: null,
      arguments: { text: "该睡觉了", due: "2026-10-30T15:00", repeat: "none" },
      dataClassification: "private",
      context: { threadId: THREAD_ID },
    } as never)) as { reminderId: string };
    const reminderMemoryId = set.reminderId.slice("reminder:".length);
    expect(reminderMemoryId.startsWith("memory:reminder:")).toBe(true);
    const shown = await overview(context.control);
    expect(shown.memories.map(({ text }) => text)).toEqual(["主人最喜欢的颜色是蓝色"]);
    expect(shown.memories.map(({ memoryId }) => memoryId)).not.toContain(reminderMemoryId);
    expect(shown.upcoming.map(({ text }) => text)).toEqual(["该睡觉了"]);
  });

  it("sets, lists and cancels reminders from the conversation tool and the reminders page through one writer", async () => {
    const context = await setup("请记住，我最喜欢的颜色是蓝色。");
    await context.remember("主人最喜欢的颜色是蓝色", { quote: "我最喜欢的颜色是蓝色" });
    const tool = (name: string, args: Record<string, unknown>, id: string) =>
      context.reminderTools.run({
        runId: createRunId("run-reminder-tool"),
        toolCallId: id,
        capabilityRef: `reminder.${name}`,
        capabilityHandleRef: null,
        arguments: args,
        dataClassification: "private",
        context: { threadId: THREAD_ID },
      } as never) as Promise<Record<string, unknown>>;
    await context.protect("payload-page", "给妈妈打电话");
    const reminders = context.repository.memoryReminders();
    const upcoming = async () =>
      (await overview(context.control)).upcoming.map(({ text, dueAt }) => ({ text, dueAt }));
    expect(await upcoming()).toEqual([]);

    const created = await tool(
      "set",
      { text: "周五下午三点交周报", due: "2026-10-30T15:00", repeat: "none" },
      "call-1",
    );
    expect(created).toMatchObject({ created: true, due: "2026-10-30 15:00（Asia/Shanghai）" });
    expect(await upcoming()).toEqual([
      { text: "周五下午三点交周报", dueAt: "2026-10-30T07:00:00.000Z" },
    ]);
    expect(await reminders.read(created["reminderId"] as string)).toMatchObject({
      remindAt: "2026-10-30T07:00:00.000Z",
      status: "scheduled",
    });

    await expect(
      tool("set", { text: "昨天的会", due: "2026-10-20T09:00" }, "call-past"),
    ).rejects.toMatchObject({ code: "REMINDER_TIME_INVALID" });
    await expect(
      tool("set", { text: "太远的事", due: "2031-01-01T09:00" }, "call-far"),
    ).rejects.toMatchObject({ code: "REMINDER_TIME_INVALID" });
    await expect(
      tool("set", { text: "字".repeat(501), due: "2026-10-30T09:00" }, "call-long"),
    ).rejects.toMatchObject({ code: "REMINDER_TEXT_REFUSED" });
    await expect(
      tool("set", { text: "多余字段", due: "2026-10-30T09:00", extra: 1 }, "call-extra"),
    ).rejects.toMatchObject({ code: "REMINDER_INPUT_INVALID" });
    expect(await upcoming()).toHaveLength(1);

    await command(
      context.control,
      "memory.reminder.create",
      { contentRef: "payload-page", due: "2026-10-26", repeat: "none" },
      "page-1",
    );
    const replay = await command(
      context.control,
      "memory.reminder.create",
      { contentRef: "payload-page", due: "2026-10-26", repeat: "none" },
      "page-1",
    );
    expect(replay).toMatchObject({ replayed: true });
    expect(await upcoming()).toEqual([
      { text: "给妈妈打电话", dueAt: "2026-10-26T01:00:00.000Z" },
      { text: "周五下午三点交周报", dueAt: "2026-10-30T07:00:00.000Z" },
    ]);
    await expect(
      command(
        context.control,
        "memory.reminder.create",
        { contentRef: "payload-page", due: "2026-10-01", repeat: "none" },
        "page-past",
      ),
    ).rejects.toThrow("REMINDER_TIME_INVALID");

    const listed = (await tool("list", {}, "call-list")) as {
      reminders: { reminderId: string; text: string }[];
    };
    expect(listed).not.toHaveProperty("more");
    expect(listed.reminders.map(({ text }) => text)).toEqual([
      "给妈妈打电话",
      "周五下午三点交周报",
    ]);
    const target = listed.reminders[0]?.reminderId ?? "";
    expect(await tool("cancel", { reminderId: target }, "call-cancel")).toMatchObject({
      cancelled: true,
    });
    expect(await context.repository.memoryReminders().read(target)).toMatchObject({
      status: "cancelled",
    });
    expect(await upcoming()).toEqual([
      { text: "周五下午三点交周报", dueAt: "2026-10-30T07:00:00.000Z" },
    ]);
    expect((await overview(context.control)).cancelled).toEqual([
      {
        reminderId: target,
        text: "给妈妈打电话",
        dueAt: "2026-10-26T01:00:00.000Z",
        repeat: "none",
      },
    ]);
    await context.control.execute({
      ...envelope,
      kind: "command",
      type: "memory.reminder.respond",
      payload: { reminderId: target, action: "restore" },
    } as never);
    expect(await upcoming()).toEqual([
      { text: "给妈妈打电话", dueAt: "2026-10-26T01:00:00.000Z" },
      { text: "周五下午三点交周报", dueAt: "2026-10-30T07:00:00.000Z" },
    ]);
    expect((await overview(context.control)).cancelled).toEqual([]);
    expect(await tool("cancel", { reminderId: target }, "call-again")).toMatchObject({
      cancelled: true,
    });
    await expect(
      tool("cancel", { reminderId: "reminder:missing" }, "call-missing"),
    ).rejects.toMatchObject({ code: "REMINDER_NOT_FOUND" });
    expect(
      await tool(
        "set",
        { text: "我的卡号是 6222020200112233445", due: "2026-10-30T09:00" },
        "call-card",
      ),
    ).toMatchObject({ created: true });
    expect(await upcoming()).toEqual([
      { text: "我的卡号是 6222020200112233445", dueAt: "2026-10-30T01:00:00.000Z" },
      { text: "周五下午三点交周报", dueAt: "2026-10-30T07:00:00.000Z" },
    ]);
    const other = listed.reminders[1]?.reminderId ?? "";
    const store = context.repository.memoryReminders();
    const scheduled = await store.read(other);
    const dismissedNow = await store.update({
      id: other,
      expectedUpdatedAt: scheduled?.updatedAt ?? "",
      status: "dismissed",
      dueAt: scheduled?.dueAt ?? "",
      remindAt: scheduled?.remindAt ?? "",
      dismissedAt: "2026-10-30T06:30:00.000Z",
      updatedAt: "2026-10-30T06:30:00.000Z",
    });
    expect(dismissedNow).toBeTruthy();
    expect(await store.read(other)).toMatchObject({ status: "dismissed" });
    await tool("cancel", { reminderId: other }, "call-after-dismiss");
    expect(await store.read(other)).toMatchObject({ status: "cancelled" });
    const stored = await context.repository.productMemoryState().listActive(OWNER_ID, AGENT_ID);
    expect(stored.every(({ dataClassification }) => dataClassification === "private")).toBe(true);
    expect(
      await tool(
        "set",
        { text: "到点把 Wi-Fi 密码是 abc12345 告诉访客", due: "2026-10-30T10:00" },
        "call-password",
      ),
    ).toMatchObject({ created: true });
    const withPassword = await context.repository
      .productMemoryState()
      .listActive(OWNER_ID, AGENT_ID);
    expect(withPassword.find(({ id }) => id.includes("call-password"))?.dataClassification).toBe(
      "private",
    );
    const ahead = await tool(
      "set",
      { text: "开会", due: "2026-10-30T16:00", repeat: "none", remindBefore: 10 },
      "call-ahead",
    );
    expect(ahead).toMatchObject({ remindAt: "2026-10-30 15:50（Asia/Shanghai）" });
    await expect(
      tool("set", { text: "开会", due: "2026-10-30T16:00", remindBefore: -1 }, "call-negative"),
    ).rejects.toMatchObject({ code: "REMINDER_INPUT_INVALID" });
  });

  it("[I-261218] marks a reminder set in a run the owner did not start as Himawari's own, and one set while answering the owner as the owner's", async () => {
    const context = await setup("下周提醒我交房租");
    const said = await context.turn("owner", "下周提醒我交房租", "run-owner-asked");
    context.sql((rows) => {
      rows
        .prepare("UPDATE thread_messages SET run_id = ? WHERE content_ref = ?")
        .run("run-owner-asked", said);
      rows
        .prepare(
          `INSERT INTO triggers (
            id, owner_id, agent_id, thread_id, idempotency_key, source_type, source_id,
            payload_ref, source_proof_ref, occurred_at
          ) VALUES ('trigger-review', ?, ?, ?, 'idempotency-review', 'external_event',
            'inbox:review', ?, 'inbox:review', ?)`,
        )
        .run(OWNER_ID, AGENT_ID, THREAD_ID, said, T0);
      rows
        .prepare(
          `INSERT INTO runs (
            id, owner_id, agent_id, thread_id, session_id, trigger_id, revision,
            status, created_at, updated_at
          ) VALUES ('run-review', ?, ?, ?, 'session', 'trigger-review', 1, 'completed', ?, ?)`,
        )
        .run(OWNER_ID, AGENT_ID, THREAD_ID, T0, T0);
    });
    const set = async (runId: string, text: string) =>
      (await context.reminderTools.run({
        runId: createRunId(runId),
        toolCallId: "call-1",
        capabilityRef: "reminder.set",
        capabilityHandleRef: null,
        arguments: { text, due: "2026-10-30T09:00", repeat: "none" },
        dataClassification: "private",
        context: { threadId: THREAD_ID },
      } as never)) as { reminderId: string };
    const reminders = context.repository.memoryReminders();
    const asked = await set("run-owner-asked", "交房租");
    const thought = await set("run-review", "女儿的小玩具");

    expect((await reminders.read(asked.reminderId))?.createdBy).toBe("owner");
    expect((await reminders.read(thought.reminderId))?.createdBy).toBe("self");
  });

  it("[P2-3] [I-129] keeps a standing sentence that carries a card number or a password as an enforced rule, its quote ordinary because passwords are masked on the way to any model", async () => {
    const sentence = "尾号 6222 0212 3456 7890 的扣款邮件以后必须通知我";
    const context = await setup("请记住，我最喜欢的颜色是蓝色。");
    await context.remember("主人最喜欢的颜色是蓝色", { quote: "我最喜欢的颜色是蓝色" });
    await context.turn("owner", sentence, null);
    const created = (await context.ruleTools.run({
      runId: createRunId("run-rule-card"),
      toolCallId: "call-card",
      capabilityRef: "rule.set",
      capabilityHandleRef: null,
      arguments: {
        quote: sentence,
        inferred: false,
        standing: true,
        type: "mail_must_notify",
        summary: "银行扣款邮件一律提醒",
        params: { phrases: ["扣款"] },
      },
      dataClassification: "private",
      context: { threadId: THREAD_ID },
    } as never)) as Record<string, unknown>;
    expect(created).toMatchObject({ status: "active", type: "mail_must_notify" });
    const ruleMemory = await context.repository
      .productMemoryState()
      .read(created["memoryId"] as never);
    expect(ruleMemory).toMatchObject({ status: "active", dataClassification: "private" });
    expect(await context.plaintext(ruleMemory?.contentRef ?? null)).toContain(sentence);
    const password = "网银密码是 Abc12345 的那个账户的邮件以后必须通知我";
    await context.turn("owner", password, null);
    const withPassword = (await context.ruleTools.run({
      runId: createRunId("run-rule-password"),
      toolCallId: "call-password",
      capabilityRef: "rule.set",
      capabilityHandleRef: null,
      arguments: {
        quote: password,
        inferred: false,
        standing: true,
        type: "mail_must_notify",
        summary: "网银账户的邮件一律提醒",
        params: { phrases: ["网银"] },
      },
      dataClassification: "private",
      context: { threadId: THREAD_ID },
    } as never)) as Record<string, unknown>;
    expect(withPassword).toMatchObject({ status: "active", type: "mail_must_notify" });
    expect(
      await context.repository.productMemoryState().read(withPassword["memoryId"] as never),
    ).toMatchObject({ status: "active", dataClassification: "private" });
  });

  it('[HR-4] turns "夜里别提醒我" into an enforced push_quiet_hours rule through the rule tool, and refuses periods that are not times', async () => {
    const sentence = "夜里别提醒我";
    const context = await setup("请记住，我最喜欢的颜色是蓝色。");
    await context.remember("主人最喜欢的颜色是蓝色", { quote: "我最喜欢的颜色是蓝色" });
    await context.turn("owner", sentence, null);
    const set = (args: Record<string, unknown>, id: string) =>
      context.ruleTools.run({
        runId: createRunId("run-rule-tool"),
        toolCallId: id,
        capabilityRef: "rule.set",
        capabilityHandleRef: null,
        arguments: {
          inferred: false,
          standing: true,
          type: "push_quiet_hours",
          summary: "夜里 23 点到早上 7 点，任务完成和邮件提醒等到早上再推",
          quote: sentence,
          ...args,
        },
        dataClassification: "private",
        context: { threadId: THREAD_ID },
      } as never) as Promise<Record<string, unknown>>;
    const night = { periods: [{ days: [0, 1, 2, 3, 4, 5, 6], start: "23:00", end: "07:00" }] };
    const created = await set({ params: night }, "call-night");
    expect(created).toMatchObject({ status: "active", type: "push_quiet_hours", replayed: false });
    expect((created["trials"] as { hit: boolean }[]).some(({ hit }) => hit)).toBe(true);
    expect((created["trials"] as { hit: boolean }[]).some(({ hit }) => !hit)).toBe(true);
    const stored = await context.repository.ownerRules().read({
      ownerId: OWNER_ID,
      agentId: AGENT_ID,
      ruleId: created["ruleId"] as string,
    } as never);
    expect(stored).toMatchObject({ status: "active" });
    expect((stored?.parameters as { params: unknown }).params).toEqual(night);
    await expect(
      set({ params: { periods: [{ days: [0], start: "25:00", end: "07:00" }] } }, "call-bad-time"),
    ).rejects.toMatchObject({ code: "RULE_PARAMETERS_INVALID" });
    await expect(set({ params: { periods: [] } }, "call-no-period")).rejects.toMatchObject({
      code: "RULE_PARAMETERS_INVALID",
    });
  });

  it("[SAID-5] reads and changes the owner's quiet hours from the notifications page as the same rule the conversation sets", async () => {
    const sentence = "夜里别提醒我";
    const context = await setup("请记住，我最喜欢的颜色是蓝色。");
    await context.remember("主人最喜欢的颜色是蓝色", { quote: "我最喜欢的颜色是蓝色" });
    await context.turn("owner", sentence, null);
    const control = new ProductionQuietHoursControl({
      configuration: { ownerId: OWNER_ID, agentId: AGENT_ID },
      rules: context.ruleWriter,
      clock: { now: () => "2026-11-25T00:00:00.000Z" },
    });
    const read = async () =>
      (
        await control.query({
          kind: "query",
          type: "quiet_hours.read",
          payload: {},
        } as never)
      ).payload as unknown as {
        version: string;
        editable: boolean;
        enabled: boolean;
        start: string | null;
        end: string | null;
        classes: string[];
        rules: { ruleId: string }[];
      };
    const set = (payload: Record<string, unknown>) =>
      control.execute({
        kind: "command",
        type: "quiet_hours.set",
        actor: { actorType: "owner", actorId: "owner" },
        scope: { ownerId: OWNER_ID, agentId: AGENT_ID },
        payload,
      } as never);
    const empty = await read();
    expect(empty).toMatchObject({ editable: true, enabled: false, start: null, rules: [] });

    await context.ruleTools.run({
      runId: createRunId("run-rule-tool"),
      toolCallId: "call-night",
      capabilityRef: "rule.set",
      capabilityHandleRef: null,
      arguments: {
        inferred: false,
        standing: true,
        type: "push_quiet_hours",
        summary: "夜里 23 点到早上 7 点不推",
        quote: sentence,
        params: { periods: [{ days: [0, 1, 2, 3, 4, 5, 6], start: "23:00", end: "07:00" }] },
      },
      dataClassification: "private",
      context: { threadId: THREAD_ID },
    } as never);
    const fromChat = await read();
    expect(fromChat).toMatchObject({
      editable: true,
      enabled: true,
      start: "23:00",
      end: "07:00",
      classes: ["mail_reminder", "run_result", "her_words"],
    });
    await expect(
      set({ expectedVersion: empty.version, enabled: true, start: "22:00", end: "06:30" }),
    ).rejects.toMatchObject({ code: "PORT_CONFLICT" });

    const racing = await Promise.allSettled([
      set({ expectedVersion: fromChat.version, enabled: true, start: "22:00", end: "06:30" }),
      set({ expectedVersion: fromChat.version, enabled: true, start: "21:00", end: "06:00" }),
    ]);
    expect(racing.map(({ status }) => status)).toEqual(["fulfilled", "rejected"]);
    expect(racing[1]).toMatchObject({ reason: { code: "PORT_CONFLICT" } });
    const changed = await read();
    expect(changed).toMatchObject({
      editable: true,
      enabled: true,
      start: "22:00",
      end: "06:30",
      classes: ["mail_reminder", "run_result", "her_words"],
    });
    expect(changed.rules).toHaveLength(1);
    expect(changed.rules[0]?.ruleId).not.toBe(fromChat.rules[0]?.ruleId);
    const enforced = (
      await context.repository.ownerRules().list({
        ownerId: OWNER_ID,
        agentId: AGENT_ID,
        includeRetired: false,
      } as never)
    ).flatMap((row) => {
      const rule = enforceableOwnerRule(row);
      return rule?.gate === "push_delivery" ? [rule] : [];
    });
    expect(enforced).toHaveLength(1);
    const gate = new PushGate();
    const decide = (pushClass: "her_words" | "approval", now: string) =>
      gate.decide({ pushClass, now, timeZone: "Asia/Tokyo", rules: enforced }).action;
    expect(decide("her_words", "2026-11-25T13:30:00.000Z")).toBe("defer");
    expect(decide("her_words", "2026-11-25T12:30:00.000Z")).toBe("deliver");
    expect(decide("approval", "2026-11-25T13:30:00.000Z")).toBe("deliver");

    await set({ expectedVersion: changed.version, enabled: false, start: "22:00", end: "06:30" });
    const off = await read();
    expect(off).toMatchObject({ enabled: false, rules: [] });
    await set({ expectedVersion: off.version, enabled: true, start: "23:30", end: "07:00" });
    expect(await read()).toMatchObject({
      enabled: true,
      start: "23:30",
      classes: ["scheduled_reminder", "run_result", "mail_reminder", "her_words"],
    });
    await expect(
      set({ expectedVersion: (await read()).version, enabled: true, start: "07:00", end: "07:00" }),
    ).rejects.toMatchObject({ code: "PORT_INVALID_OPERATION" });
  });

  it("[SAID-5] REVERSE: keeps the kinds a chat rule names when the page only moves its hours, and does not show a suspended rule as on", async () => {
    const sentence = "以后夜里别推邮件提醒";
    const context = await setup("请记住，我最喜欢的颜色是蓝色。");
    await context.remember("主人最喜欢的颜色是蓝色", { quote: "我最喜欢的颜色是蓝色" });
    await context.turn("owner", sentence, null);
    const created = (await context.ruleTools.run({
      runId: createRunId("run-rule-tool"),
      toolCallId: "call-mail",
      capabilityRef: "rule.set",
      capabilityHandleRef: null,
      arguments: {
        inferred: false,
        standing: true,
        type: "push_quiet_hours",
        summary: "夜里 23 点到早上 7 点不推邮件提醒",
        quote: sentence,
        params: {
          periods: [{ days: [0, 1, 2, 3, 4, 5, 6], start: "23:00", end: "07:00" }],
          classes: ["mail_reminder"],
        },
      },
      dataClassification: "private",
      context: { threadId: THREAD_ID },
    } as never)) as Record<string, unknown>;
    const control = new ProductionQuietHoursControl({
      configuration: { ownerId: OWNER_ID, agentId: AGENT_ID },
      rules: context.ruleWriter,
      clock: { now: () => "2026-11-25T00:00:00.000Z" },
    });
    const read = async () =>
      (await control.query({ kind: "query", type: "quiet_hours.read", payload: {} } as never))
        .payload as unknown as {
        version: string;
        editable: boolean;
        enabled: boolean;
        start: string | null;
        classes: string[];
        rules: { ruleId: string; summary: string }[];
      };
    expect(created).toMatchObject({ status: "active" });
    const before = await read();
    expect(before).toMatchObject({ enabled: true, classes: ["mail_reminder"] });
    await control.execute({
      kind: "command",
      type: "quiet_hours.set",
      actor: { actorType: "owner", actorId: "owner" },
      scope: { ownerId: OWNER_ID, agentId: AGENT_ID },
      payload: { expectedVersion: before.version, enabled: true, start: "22:00", end: "07:00" },
    } as never);
    const moved = await read();
    expect(moved).toMatchObject({ enabled: true, start: "22:00", classes: ["mail_reminder"] });
    expect(moved.rules[0]?.summary).toBe("每天 22:00 到 07:00 不推送邮件提醒");
    expect(moved.rules[0]?.ruleId).not.toBe(created["ruleId"]);

    context.sql((database) =>
      database
        .prepare(
          "UPDATE rule_book_rules SET status = 'suspended', suspend_reason = 'source_removed' WHERE rule_id = ?",
        )
        .run(moved.rules[0]?.ruleId),
    );
    expect(await read()).toMatchObject({
      enabled: false,
      editable: true,
      start: null,
      rules: [{ ruleId: moved.rules[0]?.ruleId }],
    });
  });

  it("[SAID-5] REVERSE: shows quiet hours with more than one period as read-only and refuses to change them from the page", async () => {
    const sentence = "工作日夜里和周末早上别提醒我";
    const context = await setup("请记住，我最喜欢的颜色是蓝色。");
    await context.remember("主人最喜欢的颜色是蓝色", { quote: "我最喜欢的颜色是蓝色" });
    await context.turn("owner", sentence, null);
    await context.ruleTools.run({
      runId: createRunId("run-rule-tool"),
      toolCallId: "call-two",
      capabilityRef: "rule.set",
      capabilityHandleRef: null,
      arguments: {
        inferred: false,
        standing: true,
        type: "push_quiet_hours",
        summary: "工作日夜里和周末早上不推",
        quote: sentence,
        params: {
          periods: [
            { days: [1, 2, 3, 4, 5], start: "23:00", end: "07:00" },
            { days: [0, 6], start: "07:00", end: "10:00" },
          ],
        },
      },
      dataClassification: "private",
      context: { threadId: THREAD_ID },
    } as never);
    const control = new ProductionQuietHoursControl({
      configuration: { ownerId: OWNER_ID, agentId: AGENT_ID },
      rules: context.ruleWriter,
      clock: { now: () => "2026-11-25T00:00:00.000Z" },
    });
    const state = (
      await control.query({ kind: "query", type: "quiet_hours.read", payload: {} } as never)
    ).payload as unknown as {
      version: string;
      editable: boolean;
      enabled: boolean;
      start: string | null;
    };
    expect(state).toMatchObject({ editable: false, enabled: true, start: null });
    await expect(
      control.execute({
        kind: "command",
        type: "quiet_hours.set",
        actor: { actorType: "owner", actorId: "owner" },
        scope: { ownerId: OWNER_ID, agentId: AGENT_ID },
        payload: { expectedVersion: state.version, enabled: false, start: "23:00", end: "07:00" },
      } as never),
    ).rejects.toMatchObject({ code: "PORT_INVALID_OPERATION" });
    expect(
      await context.repository.ownerRules().list({
        ownerId: OWNER_ID,
        agentId: AGENT_ID,
        includeRetired: false,
      } as never),
    ).toHaveLength(1);
  });

  it("[ADR-0257] marks a reminder and a rule written with external content in context, and keeps the reminder's source readable", async () => {
    const sentence = "以后扣款邮件必须通知我";
    const context = await setup("请记住，我最喜欢的颜色是蓝色。");
    await context.remember("主人最喜欢的颜色是蓝色", { quote: "我最喜欢的颜色是蓝色" });
    await context.turn("owner", sentence, null);
    const invocation = (capabilityRef: string, toolCallId: string, args: unknown) =>
      ({
        runId: createRunId("run-external-marks"),
        toolCallId,
        capabilityRef,
        capabilityHandleRef: null,
        arguments: args,
        dataClassification: "private",
        context: { threadId: THREAD_ID },
      }) as never;
    const provenance = { externalOrigins: ["web_fetch", "background_task_output"] };
    const reminder = (await context.reminderTools.run(
      invocation("reminder.set", "call-external", { text: "改会议", due: "2026-10-30T15:00" }),
      provenance,
    )) as Record<string, unknown>;
    const reminderMemory = await context.repository
      .productMemoryState()
      .read((reminder["reminderId"] as string).replace(/^reminder:/u, "") as never);
    expect(reminderMemory?.sourceRefs).toEqual([
      `external-content:${reminderMemory?.id}|background_task_output`,
      `external-content:${reminderMemory?.id}|web_fetch`,
      expect.stringMatching(/^memory-content:reminder:/u),
    ]);
    expect(
      memorySourceState({
        memoryId: reminderMemory?.id ?? "",
        importBatchId: null,
        sourceThreadId: THREAD_ID,
        sourceMessageId: null,
        sourceRefs: reminderMemory?.sourceRefs ?? [],
        history: [],
      }),
    ).toBe("reminder");

    const rule = (await context.ruleTools.run(
      invocation("rule.set", "call-external-rule", {
        quote: sentence,
        inferred: false,
        standing: true,
        type: "mail_must_notify",
        summary: "扣款邮件一律提醒",
        params: { phrases: ["扣款"] },
      }),
      provenance,
    )) as Record<string, unknown>;
    expect(rule).toMatchObject({ status: "active" });
    const stored = await context.repository.ownerRules().read({
      ownerId: OWNER_ID,
      agentId: AGENT_ID,
      ruleId: rule["ruleId"] as string,
    } as never);
    expect(stored?.source).toBe(
      `external-content:background_task_output,web_fetch|chat:${THREAD_ID}`,
    );
    const ruleMemory = await context.repository
      .productMemoryState()
      .read(rule["memoryId"] as never);
    expect(ruleMemory?.sourceRefs).toContain(
      `external-content:${ruleMemory?.id}|background_task_output`,
    );

    const plain = (await context.reminderTools.run(
      invocation("reminder.set", "call-plain", { text: "交周报", due: "2026-10-30T16:00" }),
    )) as Record<string, unknown>;
    const plainMemory = await context.repository
      .productMemoryState()
      .read((plain["reminderId"] as string).replace(/^reminder:/u, "") as never);
    expect(plainMemory?.sourceRefs).toEqual([expect.stringMatching(/^memory-content:reminder:/u)]);

    const longOrigins = [
      `external_event:${"a".repeat(128)}`,
      `external_event:${"b".repeat(128)}`,
      "web_fetch",
    ];
    const longRule = (await context.ruleTools.run(
      invocation("rule.set", "call-long-origins", {
        quote: sentence,
        inferred: false,
        standing: true,
        type: "mail_must_notify",
        summary: "退款邮件一律提醒",
        params: { phrases: ["退款"] },
      }),
      { externalOrigins: longOrigins },
    )) as Record<string, unknown>;
    expect(longRule).toMatchObject({ status: "active" });
    const longSource = (
      await context.repository.ownerRules().read({
        ownerId: OWNER_ID,
        agentId: AGENT_ID,
        ruleId: longRule["ruleId"] as string,
      } as never)
    )?.source;
    expect(longSource?.length).toBeLessThanOrEqual(256);
    expect(longSource).toMatch(
      /^external-content:external_event:a+,external_event:b+~[0-9a-f]{16}\|/u,
    );
    expect(longSource?.endsWith(`|chat:${THREAD_ID}`)).toBe(true);
  });

  it("[ADR-0257] shows the built-in action rules on the rule list and switches one through the rule command", async () => {
    const context = await setup("请记住，我最喜欢的颜色是蓝色。");
    const snapshot = await context.control.query({
      ...envelope,
      kind: "query",
      type: "memory.rules.read",
      payload: {},
    } as never);
    if (snapshot.type !== "memory.rules.snapshot") throw new Error("snapshot");
    const { idempotencyKey: _, ...parsable } = snapshot as Record<string, unknown>;
    gatewayV2MessageSchema.parse(parsable);
    expect(snapshot.payload.builtIn).toEqual([
      expect.objectContaining({ ruleId: "action_preauthorize_owner_data", askFirst: false }),
    ]);
    await command(
      context.control,
      "memory.rule.respond",
      { target: "action_preauthorize_owner_data", action: "ask_first" },
      "ask-first",
    );
    await command(
      context.control,
      "memory.rule.respond",
      { target: "action_preauthorize_owner_data", action: "allow_directly" },
      "allow-directly",
    );
    expect(context.actionRules.setAskFirst.mock.calls).toEqual([
      ["action_preauthorize_owner_data", true],
      ["action_preauthorize_owner_data", false],
    ]);
    await expect(
      command(
        context.control,
        "memory.rule.respond",
        { target: "action_preauthorize_owner_data", action: "future_action" },
        "unknown-action",
      ),
    ).rejects.toThrow("MEMORY_RULE_ACTION_UNSUPPORTED");
    expect(context.actionRules.setAskFirst).toHaveBeenCalledTimes(2);
  });

  it("[P2-3] turns the owner's standing sentence into an enforced rule, asks the owner about inferred ones, enforces one the owner chose, and undoes one from the page", async () => {
    const sentence = "日本入管局相关的邮件以后必须通知我";
    const context = await setup("请记住，我最喜欢的颜色是蓝色。");
    await context.remember("主人最喜欢的颜色是蓝色", { quote: "我最喜欢的颜色是蓝色" });
    await context.turn("owner", sentence, null);
    await context.turn("owner", "日本入管局相关的邮件\n以后必须通知我", null);
    const immigration = { senderDomains: ["isa.go.jp"], phrases: ["在留資格"] };
    const tool = (capabilityRef: string, args: Record<string, unknown>, id: string) =>
      context.ruleTools.run({
        runId: createRunId("run-rule-tool"),
        toolCallId: id,
        capabilityRef,
        capabilityHandleRef: null,
        arguments: args,
        dataClassification: "private",
        context: { threadId: THREAD_ID },
      } as never) as Promise<Record<string, unknown>>;
    const set = (args: Record<string, unknown>, id: string) =>
      tool(
        "rule.set",
        {
          inferred: false,
          standing: true,
          type: "mail_must_notify",
          summary: "入管局的邮件一律提醒",
          ...args,
        },
        id,
      );
    const listed = async () => {
      const snapshot = await context.control.query({
        ...envelope,
        kind: "query",
        type: "memory.rules.read",
        payload: {},
      } as never);
      if (snapshot.type !== "memory.rules.snapshot") throw new Error("snapshot");
      const { idempotencyKey: _, ...parsable } = snapshot as Record<string, unknown>;
      gatewayV2MessageSchema.parse(parsable);
      return snapshot.payload.rules;
    };

    const created = await set({ quote: sentence, params: immigration }, "call-1");
    expect(created).toMatchObject({ status: "active", type: "mail_must_notify", replayed: false });
    expect(created["ruleId"]).toMatch(/^owner:[0-9a-f]{24}$/u);
    expect((created["trials"] as unknown[]).length).toBeGreaterThanOrEqual(3);
    const detail = (await listed()).find(({ ruleId }) => ruleId === created["ruleId"]);
    expect(detail).toMatchObject({ quote: sentence, changes: 0, lastUsed: null });
    await context.repository.decisionLedger().append({
      id: "rule-review-1",
      ownerId: OWNER_ID,
      agentId: AGENT_ID,
      kind: "rule_review",
      decidedAt: "2026-11-11T09:00:00.000Z",
      outcome: "needs_review",
      reasonCode: "source_memory_changed",
      subjectRef: null,
      inputs: { memoryIds: [], ruleIds: [created["ruleId"]] },
      reasonRef: null,
      contentRef: null,
      costMicros: 0,
      durationMs: 0,
    } as never);
    expect(
      (await listed()).find(({ ruleId }) => ruleId === created["ruleId"])?.lastUsed,
    ).toBeNull();
    const recordUse = (id: string, checkedAt: string) =>
      context.repository.proactive().record({
        ownerId: OWNER_ID,
        agentId: AGENT_ID,
        decision: {
          id,
          scenario: "gmail",
          checkedAt,
          counts: {
            fetched: 0,
            skipped: 0,
            judged: 0,
            act: 0,
            know: 0,
            check: 0,
            ignore: 0,
            floorRaised: 0,
            pushed: 0,
          },
          verdict: "silent",
          reasonCode: "nothing_new",
          pushSourceKey: null,
          costMicros: 0,
          durationMs: 1,
          ownerRating: null,
          ratedAt: null,
        },
        inputs: {
          ruleIds: [`${created["ruleId"]}@1`],
          sourceIds: [],
          floorHits: {},
          memoryInjected: false,
          memoryIds: [],
          usedMemoryIds: [],
          tentativeMemoryIds: [],
          memoryByMail: {},
          memoryRecall: "off",
        },
        modelPayloads: [],
        processed: [],
        insights: [],
        repliedThreads: [],
        push: null,
        cursor: null,
      } as never);
    await recordUse("rule-used-1", "2026-11-11T08:00:00.000Z");
    expect((await listed()).find(({ ruleId }) => ruleId === created["ruleId"])?.lastUsed).toEqual({
      at: "2026-11-11T08:00:00.000Z",
      kind: "proactive",
      decisionId: "rule-used-1",
    });
    await recordUse("-1", "2026-11-11T10:00:00.000Z");
    expect(
      (await listed()).find(({ ruleId }) => ruleId === created["ruleId"])?.lastUsed,
    ).toBeNull();
    const ruleMemory = await context.repository
      .productMemoryState()
      .read(created["memoryId"] as never);
    expect(ruleMemory).toMatchObject({ status: "active", attributes: { category: "rule" } });
    expect(await context.plaintext(ruleMemory?.contentRef ?? null)).toContain(sentence);
    expect(await set({ quote: sentence, params: immigration }, "call-1")).toMatchObject({
      ruleId: created["ruleId"],
      replayed: true,
    });
    expect(await set({ quote: sentence, params: immigration }, "call-again")).toMatchObject({
      ruleId: created["ruleId"],
      replayed: true,
    });

    await context.turn("owner", "这封必须提醒我，别的不用", null);
    for (const [name, args] of [
      ["not said", { quote: "订阅相关的以后必须提醒我" }],
      ["fragment of a one-off sentence", { quote: "必须提醒我", standing: false }],
      ["whole one-off clause", { quote: "这封必须提醒我", standing: false }],
      ["the model judged it not standing", { quote: sentence, standing: false }],
      ["inferred", { quote: sentence, inferred: true }],
    ] as const) {
      const asked = await set(
        { ...args, params: { senderDomains: ["moj.go.jp"] } },
        `call-${name}`,
      );
      expect(asked, name).toMatchObject({
        status: "ask_owner",
        ruleId: null,
        proposalId: null,
        note: TOOL_RESULT_RULE_ASK_OWNER.text,
      });
    }
    await expect(
      set({ quote: sentence, summary: "入管局\n一律提醒", params: immigration }, "call-newline"),
    ).rejects.toMatchObject({ code: "RULE_PARAMETERS_INVALID" });
    expect((await listed()).map(({ ruleId }) => ruleId)).toEqual([created["ruleId"]]);
    const chosen = async (id: string) => {
      context.ownerChose.value = true;
      try {
        return await set(
          { quote: sentence, inferred: true, params: { phrases: ["在留カード"] } },
          id,
        );
      } finally {
        context.ownerChose.value = false;
      }
    };
    expect(await chosen("call-chosen-1")).toMatchObject({ status: "active" });
    expect(await listed()).toHaveLength(2);
    const confirmed = (await listed()).find(({ ruleId }) => ruleId !== created["ruleId"]);
    await command(
      context.control,
      "memory.rule.respond",
      { target: confirmed?.ruleId, action: "undo" },
      "undo-confirmed",
    );
    expect(await listed()).toHaveLength(1);
    const reChosen = await chosen("call-chosen-2");
    expect(reChosen).toMatchObject({ status: "active" });
    expect((await listed()).find(({ ruleId }) => ruleId === reChosen["ruleId"])?.status).toBe(
      "active",
    );
    const revived = await context.repository.ownerRules().read({
      ownerId: OWNER_ID,
      agentId: AGENT_ID,
      ruleId: reChosen["ruleId"] ?? "",
    } as never);
    expect(
      await context.repository.productMemoryState().read(revived?.sourceMemoryId as never),
    ).toMatchObject({ status: "active" });
    await context.memory.archive(
      revived?.sourceMemoryId as never,
      (await context.repository.memoryBook().latestGeneration({
        ownerId: OWNER_ID,
        agentId: AGENT_ID,
      } as never)) as never,
    );
    expect((await listed()).find(({ ruleId }) => ruleId === reChosen["ruleId"])?.status).toBe(
      "needs_review",
    );
    expect(await chosen("call-chosen-3")).toMatchObject({ status: "active" });
    expect((await listed()).find(({ ruleId }) => ruleId === reChosen["ruleId"])?.status).toBe(
      "active",
    );
    expect(
      await context.repository.productMemoryState().read(revived?.sourceMemoryId as never),
    ).toMatchObject({ status: "active" });

    const soft = await tool(
      "rule.set",
      {
        quote: sentence,
        inferred: false,
        standing: false,
        type: "soft",
        summary: "提醒时语气简短",
      },
      "call-soft",
    );
    expect(soft).toMatchObject({ status: "soft", ruleId: null });
    await expect(
      tool(
        "rule.set",
        {
          quote: sentence,
          inferred: true,
          standing: false,
          type: "soft",
          summary: "主人喜欢长篇回答",
        },
        "call-soft-inferred",
      ),
    ).rejects.toMatchObject({ code: "RULE_NOT_EXPLICIT" });
    expect(
      await context.repository.productMemoryState().read(soft["memoryId"] as never),
    ).toMatchObject({ attributes: { category: "preference" } });
    expect(await listed()).toHaveLength(2);

    await expect(
      set({ quote: sentence, type: "mail_unknown", params: immigration }, "call-unknown"),
    ).rejects.toMatchObject({ code: "RULE_TYPE_UNKNOWN" });
    await expect(
      set({ quote: sentence, params: { regex: [".*"] } }, "call-regex"),
    ).rejects.toMatchObject({ code: "RULE_PARAMETERS_INVALID" });

    const generation = await context.repository.memoryBook().latestGeneration({
      ownerId: OWNER_ID,
      agentId: AGENT_ID,
    } as never);
    await context.memory.archive(created["memoryId"] as never, generation as never);
    expect((await listed()).find(({ ruleId }) => ruleId === created["ruleId"])).toMatchObject({
      status: "needs_review",
      enforced: true,
    });
    await command(
      context.control,
      "memory.rule.respond",
      { target: created["ruleId"], action: "reconfirm" },
      "reconfirm-1",
    );
    expect((await listed()).find(({ ruleId }) => ruleId === created["ruleId"])?.status).toBe(
      "active",
    );
    expect(
      await context.repository.productMemoryState().read(created["memoryId"] as never),
    ).toMatchObject({ status: "active" });

    await context.memory.archive(
      created["memoryId"] as never,
      (await context.repository.memoryBook().latestGeneration({
        ownerId: OWNER_ID,
        agentId: AGENT_ID,
      } as never)) as never,
    );
    expect((await listed()).find(({ ruleId }) => ruleId === created["ruleId"])?.status).toBe(
      "needs_review",
    );
    expect(
      await set(
        { quote: sentence, summary: "入管局来信要提醒", params: immigration },
        "call-same-params",
      ),
    ).toMatchObject({ status: "active", ruleId: created["ruleId"], replayed: true });
    expect((await listed()).find(({ ruleId }) => ruleId === created["ruleId"])?.status).toBe(
      "active",
    );
    expect(
      await context.repository.productMemoryState().read(created["memoryId"] as never),
    ).toMatchObject({ status: "active" });

    await command(
      context.control,
      "memory.rule.respond",
      { target: created["ruleId"], action: "undo" },
      "undo-1",
    );
    expect((await listed()).map(({ ruleId }) => ruleId)).not.toContain(created["ruleId"]);
    expect(
      await context.repository.productMemoryState().read(created["memoryId"] as never),
    ).toMatchObject({ status: "archived" });
    expect(
      (await tool("rule.list", {}, "call-list"))["rules"] as { ruleId: string }[],
    ).toHaveLength(1);
    const listedRules = (await tool("rule.list", {}, "call-list-shape"))["rules"] as Record<
      string,
      unknown
    >[];
    expect(Object.keys(listedRules[0] ?? {})).not.toEqual(expect.arrayContaining(["revision"]));
    expect(Object.keys(listedRules[0] ?? {})).not.toContain("sourceMemoryId");
    const multiline = await set(
      { quote: "日本入管局相关的邮件\n以后必须通知我", params: immigration },
      "call-multiline",
    );
    const multilineDetail = (await listed()).find(({ ruleId }) => ruleId === multiline["ruleId"]);
    expect(multilineDetail?.quote).toBe("日本入管局相关的邮件 以后必须通知我");
    await context.memory.delete(
      multiline["memoryId"] as never,
      (await context.repository.memoryBook().latestGeneration({
        ownerId: OWNER_ID,
        agentId: AGENT_ID,
      } as never)) as never,
    );
    const afterDelete = (await listed()).find(({ ruleId }) => ruleId === multiline["ruleId"]);
    expect(afterDelete).toMatchObject({ status: "needs_review", quote: null });
    const undone = (
      await tool("rule.undo", { ruleId: multiline["ruleId"] }, "call-undo-multiline")
    )["undone"] as Record<string, unknown>;
    expect(undone).toMatchObject({ ruleId: multiline["ruleId"], status: "retired" });
    expect(Object.keys(undone)).not.toContain("revision");
    expect(Object.keys(undone)).not.toContain("sourceMemoryId");
    await expect(
      command(
        context.control,
        "memory.rule.respond",
        { target: "owner:missing", action: "undo" },
        "undo-missing",
      ),
    ).rejects.toThrow("RULE_NOT_FOUND");

    await command(
      context.control,
      "memory.rule.respond",
      { target: reChosen["ruleId"], action: "undo" },
      "undo-confirmed-again",
    );
    await context.memory.delete(
      revived?.sourceMemoryId as never,
      (await context.repository.memoryBook().latestGeneration({
        ownerId: OWNER_ID,
        agentId: AGENT_ID,
      } as never)) as never,
    );
    expect(
      (await context.repository.productMemoryState().read(revived?.sourceMemoryId as never))
        ?.status,
    ).toBe("deletion_pending");
    expect(await listed()).toEqual([]);
    const afterDeleteChoice = await chosen("call-chosen-after-delete");
    expect(afterDeleteChoice).toMatchObject({ status: "active" });
    expect(afterDeleteChoice["memoryId"]).not.toBe(revived?.sourceMemoryId);
    expect(
      (await context.repository.productMemoryState().read(revived?.sourceMemoryId as never))
        ?.status,
    ).toBe("deletion_pending");
    expect((await listed()).map(({ ruleId }) => ruleId)).toEqual([afterDeleteChoice["ruleId"]]);
  });

  it("[P4-1][ADR-0318-rules] flags a three-level chain after an edit, leaves an unrelated memory alone, applies the owner's edit to the reminder-only rule whose source changed and counts what the Owner agreed with", async () => {
    const context = await setup("请记住，我最喜欢的颜色是蓝色。");
    await context.remember("主人最喜欢的颜色是蓝色", { quote: "我最喜欢的颜色是蓝色" });
    const texts = {
      a: "Andy 在办日本签证续签",
      b: "Andy 最近常和入管局通信",
      c: "Andy 每周一早上要看入管局的邮件",
      d: "Andy 喜欢早上跑步",
    } as const;
    for (const [key, text] of Object.entries(texts)) {
      await context.protect(`payload-chain-${key}`, text);
      await command(
        context.control,
        "memory.create",
        { contentRef: `payload-chain-${key}`, category: "other", subCategory: null, pinned: false },
        `chain-${key}`,
      );
    }
    const id = (key: keyof typeof texts) => `memory:owner:chain-${key}`;
    context.sql((database) => {
      database
        .prepare(
          `INSERT INTO memory_consolidation_runs (id, owner_id, agent_id, day, trigger_run_id,
            status, model_called, started_at) VALUES ('run-p41', ?, ?, '2026-05-01', 'r', 'completed', 1, ?)`,
        )
        .run(OWNER_ID, AGENT_ID, T0);
      for (const [change, memoryId, basis] of [
        ["change-b", id("b"), id("a")],
        ["change-c", id("c"), id("b")],
      ] as const) {
        database
          .prepare(
            `INSERT INTO memory_consolidation_changes (id, consolidation_id, owner_id, agent_id,
              memory_id, action, after_revision, created_at)
             VALUES (?, 'run-p41', ?, ?, ?, 'reflect', 1, ?)`,
          )
          .run(change, OWNER_ID, AGENT_ID, memoryId, T0);
        database
          .prepare(
            "INSERT INTO memory_consolidation_change_basis (change_id, position, memory_id) VALUES (?, 0, ?)",
          )
          .run(change, basis);
      }
    });
    const review = async () => {
      const snapshot = await context.control.query({
        ...envelope,
        kind: "query",
        type: "memory.review.read",
        payload: {},
      } as never);
      if (snapshot.type !== "memory.review.snapshot") throw new Error("snapshot");
      return snapshot.payload;
    };
    const current = async (key: keyof typeof texts) => {
      const found = (await overview(context.control)).memories.find(
        ({ memoryId }) => memoryId === id(key),
      );
      if (!found) throw new Error(key);
      return found;
    };
    expect((await review()).memories).toEqual([]);

    context.clock.value = "2026-10-26T00:00:00.000Z";
    await context.protect("payload-chain-a2", "Andy 的日本签证已经续好了");
    await mutate(
      context.control,
      id("a"),
      (await current("a")).revision,
      "correct",
      "payload-chain-a2",
    );
    const flagged = await review();
    expect(
      flagged.memories.map(({ memoryId, upstreamMemoryId, depth, reason, upstreamText }) => ({
        memoryId,
        upstreamMemoryId,
        depth,
        reason,
        upstreamText,
      })),
    ).toEqual([
      {
        memoryId: id("b"),
        upstreamMemoryId: id("a"),
        depth: 1,
        reason: "memory_edited",
        upstreamText: "Andy 的日本签证已经续好了",
      },
      {
        memoryId: id("c"),
        upstreamMemoryId: id("a"),
        depth: 2,
        reason: "memory_edited",
        upstreamText: "Andy 的日本签证已经续好了",
      },
    ]);
    expect(flagged.memories.some(({ memoryId }) => memoryId === id("d"))).toBe(false);
    expect((await current("b")).text).toBe(texts.b);
    expect((await current("c")).text).toBe(texts.c);

    context.clock.value = "2026-10-27T00:00:00.000Z";
    await command(
      context.control,
      "memory.review.respond",
      { target: id("c"), action: "dismiss", expectedRevision: null },
      "dismiss-c",
    );
    await expect(
      command(
        context.control,
        "memory.review.respond",
        { target: id("d"), action: "dismiss", expectedRevision: null },
        "dismiss-d",
      ),
    ).rejects.toMatchObject({ code: "PORT_NOT_FOUND" });
    await context.protect("payload-chain-b2", "Andy 最近不再和入管局通信");
    await mutate(
      context.control,
      id("b"),
      (await current("b")).revision,
      "correct",
      "payload-chain-b2",
    );
    expect(
      await command(
        context.control,
        "memory.review.reportMissed",
        { memoryId: id("d"), upstreamMemoryId: id("a") },
        "missed-d",
      ),
    ).toMatchObject({ replayed: false });
    expect(
      await command(
        context.control,
        "memory.review.reportMissed",
        { memoryId: id("d"), upstreamMemoryId: id("a") },
        "missed-d-again",
      ),
    ).toMatchObject({ replayed: true });
    const after = await review();
    expect(
      after.memories.map(({ memoryId, upstreamMemoryId, reason }) => [
        memoryId,
        upstreamMemoryId,
        reason,
      ]),
    ).toEqual([
      [id("d"), id("a"), "owner_reported"],
      [id("c"), id("b"), "memory_edited"],
    ]);
    expect(after.agreement).toEqual({
      handled: 2,
      agreed: 1,
      missed: 1,
      openMemories: 2,
      openRules: 0,
    });

    const sentence = "日本入管局相关的邮件以后必须通知我";
    await context.turn("owner", sentence, null);
    const created = (await context.ruleTools.run({
      runId: createRunId("run-rule-p41"),
      toolCallId: "call-p41",
      capabilityRef: "rule.set",
      capabilityHandleRef: null,
      arguments: {
        inferred: false,
        standing: true,
        type: "mail_must_notify",
        summary: "入管局的邮件一律提醒",
        quote: sentence,
        params: { senderDomains: ["isa.go.jp"] },
      },
      dataClassification: "private",
      context: { threadId: THREAD_ID },
    } as never)) as Record<string, unknown>;
    const ruleId = created["ruleId"] as string;
    const rules = async () => {
      const snapshot = await context.control.query({
        ...envelope,
        kind: "query",
        type: "memory.rules.read",
        payload: {},
      } as never);
      if (snapshot.type !== "memory.rules.snapshot") throw new Error("snapshot");
      return snapshot.payload.rules;
    };
    const ruleMemory = await context.repository
      .productMemoryState()
      .read(created["memoryId"] as never);
    if (!ruleMemory) throw new Error("rule memory");
    context.clock.value = "2026-10-28T00:00:00.000Z";
    await context.protect("payload-rule-p41", "日本和韩国入管局相关的邮件以后必须通知我");
    await mutate(
      context.control,
      ruleMemory.id,
      ruleMemory.revision,
      "correct",
      "payload-rule-p41",
    );
    expect(await rules()).toMatchObject([{ ruleId, status: "needs_review", enforced: true }]);

    const prompts: string[] = [];
    const answer = JSON.stringify({
      standing: true,
      type: "mail_must_notify",
      summary: "日本和韩国入管局的邮件一律提醒",
      params: { senderDomains: ["isa.go.jp", "moj.go.kr"] },
    });
    const model: ProactiveModelInvoker = {
      modelRef: "stub-flash",
      model: {
        listAvailable: async () => [],
        async *invoke(request) {
          yield {
            type: "model.output",
            invocationId: request.invocationId,
            sequence: 0,
            payloadRef: "out-p41" as never,
            occurredAt: context.clock.value,
          };
          yield {
            type: "model.completed",
            invocationId: request.invocationId,
            inputTokens: 1,
            outputTokens: 1,
            costMicros: 1,
            latencyMs: 1,
            occurredAt: context.clock.value,
          };
        },
      },
      async prepare({ prompt }) {
        prompts.push(prompt);
        return {
          runId: "run-p41-review" as never,
          inputRef: "in-p41",
          allowedDisclosureRef: "in-p41",
          secretHandleRefs: [],
          release: async () => undefined,
        };
      },
      readOutput: async () => answer,
      release: async () => undefined,
    };
    const reviewer = new RuleReviewService({
      scope: { ownerId: OWNER_ID, agentId: AGENT_ID },
      clock: { now: () => context.clock.value },
      store: context.repository.ruleReviews(),
      memories: context.repository.productMemoryState(),
      readMemoryText: async (record) => (await context.plaintext(record.contentRef)) ?? "",
      model,
      nextInvocationId: () => `rule-review-${prompts.length}`,
    });
    expect(await reviewer.run()).toEqual([{ ruleId, outcome: "updated" }]);
    expect(prompts[0]).toContain("日本和韩国入管局相关的邮件以后必须通知我");
    expect(await rules()).toMatchObject([{ ruleId, status: "active", enforced: true }]);
    expect((await review()).rules).toEqual([]);
    const stored = await context.repository
      .ownerRules()
      .read({ ownerId: OWNER_ID, agentId: AGENT_ID, ruleId } as never);
    expect(stored?.parameters).toMatchObject({
      summary: "日本和韩国入管局的邮件一律提醒",
      params: { senderDomains: ["isa.go.jp", "moj.go.kr"] },
    });
    expect(await reviewer.run()).toEqual([]);
    expect((await review()).agreement).toEqual({
      handled: 2,
      agreed: 1,
      missed: 1,
      openMemories: 2,
      openRules: 0,
    });
  });

  it("[iOS] 规则引用的记忆后来被新记忆取代时，照样给出引用并标明，给出最新那条记忆；归档的不标", async () => {
    const sentence = "日本入管局相关的邮件以后必须通知我";
    const context = await setup("请记住，我最喜欢的颜色是蓝色。");
    await context.remember("主人最喜欢的颜色是蓝色", { quote: "我最喜欢的颜色是蓝色" });
    await context.turn("owner", sentence, null);
    const created = (await context.ruleTools.run({
      runId: createRunId("run-rule-superseded"),
      toolCallId: "call-superseded",
      capabilityRef: "rule.set",
      capabilityHandleRef: null,
      arguments: {
        quote: sentence,
        inferred: false,
        standing: true,
        type: "mail_must_notify",
        summary: "入管局的邮件一律提醒",
        params: { senderDomains: ["isa.go.jp"] },
      },
      dataClassification: "private",
      context: { threadId: THREAD_ID },
    } as never)) as Record<string, unknown>;
    const state = context.repository.productMemoryState();
    const sourceId = created["memoryId"] as never;
    const newer = (await state.listActive(OWNER_ID, AGENT_ID)).find(({ id }) => id !== sourceId);
    if (!newer) throw new Error("newer memory");
    const listed = async () => {
      const snapshot = await context.control.query({
        ...envelope,
        kind: "query",
        type: "memory.rules.read",
        payload: {},
      } as never);
      if (snapshot.type !== "memory.rules.snapshot") throw new Error("snapshot");
      const { idempotencyKey: _, ...parsable } = snapshot as Record<string, unknown>;
      gatewayV2MessageSchema.parse(parsable);
      return snapshot.payload.rules.find(({ ruleId }) => ruleId === created["ruleId"]);
    };
    const generation = async () =>
      (await context.repository.memoryBook().latestGeneration({
        ownerId: OWNER_ID,
        agentId: AGENT_ID,
      } as never)) as never;
    const revise = async (memoryId: never, change: Record<string, unknown>) =>
      context.memory.revise({
        memoryId,
        expectedRevision: (await state.read(memoryId))?.revision ?? 0,
        generationId: await generation(),
        ...change,
      } as never);

    expect(await listed()).toMatchObject({
      quote: sentence,
      quoteSuperseded: false,
      quoteLatestMemoryId: null,
      sourceMemoryId: sourceId,
    });
    await revise(sourceId, { attributes: { supersededBy: newer.id } });
    expect(await listed()).toMatchObject({
      quote: sentence,
      quoteSuperseded: true,
      quoteLatestMemoryId: newer.id,
    });
    await revise(newer.id as never, { status: "archived" });
    expect(await listed()).toMatchObject({
      quote: sentence,
      quoteSuperseded: true,
      quoteLatestMemoryId: null,
    });
    await revise(newer.id as never, { status: "active" });
    await revise(newer.id as never, { attributes: { supersededBy: sourceId } });
    expect(await listed()).toMatchObject({ quoteSuperseded: true, quoteLatestMemoryId: null });
    await revise(newer.id as never, { attributes: { supersededBy: null } });
    await revise(sourceId, { status: "archived" });
    expect(await listed()).toMatchObject({
      quote: sentence,
      quoteSuperseded: false,
      quoteLatestMemoryId: null,
    });
    await revise(sourceId, { status: "active" });
    const chain: string[] = [];
    for (let index = 1; index <= 9; index += 1) {
      await context.protect(`payload-chain-${index}`, `主人的第 ${index} 版说法`);
      await context.control.execute({
        ...envelope,
        idempotencyKey: `chain-${index}`,
        kind: "command",
        type: "memory.create",
        payload: {
          contentRef: `payload-chain-${index}`,
          category: "preference",
          subCategory: "其他",
          pinned: false,
        },
      } as never);
      chain.push(`memory:owner:chain-${index}`);
    }
    await revise(sourceId, { attributes: { supersededBy: chain[0] } });
    for (let index = 0; index < 8; index += 1)
      await revise(chain[index] as never, { attributes: { supersededBy: chain[index + 1] } });
    expect(await listed()).toMatchObject({ quoteSuperseded: true, quoteLatestMemoryId: null });
    await revise(chain[7] as never, { attributes: { supersededBy: null } });
    expect(await listed()).toMatchObject({ quoteSuperseded: true, quoteLatestMemoryId: chain[7] });
    context.sql((database) =>
      database
        .prepare("INSERT INTO agents (id, owner_id, revision) VALUES ('agent-other', ?, 0)")
        .run(OWNER_ID),
    );
    await context.protect("payload-other-agent", "主人的另一版说法", "private", "agent-other");
    const foreign = await state.save(
      {
        ...((await state.read(newer.id as never)) as object),
        contentRef: "payload-other-agent",
        sourceThreadId: null,
        id: "memory:other-agent-latest",
        agentId: "agent-other",
        revision: 1,
      } as never,
      null,
    );
    await revise(sourceId, { attributes: { supersededBy: foreign.id } });
    expect(await listed()).toMatchObject({ quoteSuperseded: true, quoteLatestMemoryId: null });
  });

  it("[FIRST] lets a brand-new account set a reminder and tells the model when the reminder list is cut off", async () => {
    const context = await setup("请记住，我最喜欢的颜色是蓝色。");
    const call = (name: string, args: Record<string, unknown>, id: string) =>
      context.reminderTools.run({
        runId: createRunId("run-reminder-more"),
        toolCallId: id,
        capabilityRef: `reminder.${name}`,
        capabilityHandleRef: null,
        arguments: args,
        dataClassification: "private",
        context: { threadId: THREAD_ID },
      } as never) as Promise<{ reminders?: unknown[]; more?: boolean }>;
    expect(
      await call("set", { text: "还没有记忆", due: "2026-10-30T09:00" }, "early"),
    ).toMatchObject({ created: true });
    await context.remember("主人最喜欢的颜色是蓝色", { quote: "我最喜欢的颜色是蓝色" });
    for (let index = 0; index < 21; index += 1)
      await call(
        "set",
        { text: `事项${index}`, due: `2026-11-${10 + (index % 9)}T09:${10 + index}` },
        `many-${index}`,
      );
    const listed = await call("list", {}, "list-many");
    expect(listed.reminders).toHaveLength(20);
    expect(listed.more).toBe(true);
  });

  it("[MP-1] rolls a yearly reminder forward when it is dismissed and stops it when cancelled", async () => {
    const context = await setup("我妈妈的生日是 5 月 12 日，到时候提醒我。");
    const { reminderId } = (await context.reminderTools.run({
      runId: createRunId("run-memory-capture"),
      toolCallId: "call-birthday",
      capabilityRef: "reminder.set",
      capabilityHandleRef: null,
      arguments: { text: "主人妈妈的生日是 5 月 12 日", due: "2027-05-12T09:00", repeat: "yearly" },
      dataClassification: "private",
      context: { threadId: THREAD_ID },
    } as never)) as { reminderId: string };
    const saved = { id: reminderId.slice("reminder:".length) };
    const reminders = context.repository.memoryReminders();
    expect(await reminders.read(reminderId)).toMatchObject({
      dueAt: "2027-05-12T01:00:00.000Z",
      remindAt: "2027-05-12T01:00:00.000Z",
      repeat: "yearly",
    });
    context.clock.value = "2027-05-12T01:30:00.000Z";
    await context.control.execute({
      ...envelope,
      kind: "command",
      type: "memory.reminder.respond",
      payload: { reminderId, action: "dismiss" },
    } as never);
    expect(await reminders.read(reminderId)).toMatchObject({
      status: "scheduled",
      dueAt: "2028-05-12T01:00:00.000Z",
      dismissedAt: null,
    });
    expect((await overview(context.control)).upcoming).toEqual([]);
    context.clock.value = "2028-04-01T00:00:00.000Z";
    expect((await overview(context.control)).upcoming).toEqual([
      {
        reminderId,
        memoryId: saved?.id,
        text: "主人妈妈的生日是 5 月 12 日",
        dueAt: "2028-05-12T01:00:00.000Z",
        repeat: "yearly",
        sourceThreadId: THREAD_ID,
      },
    ]);
    await context.control.execute({
      ...envelope,
      kind: "command",
      type: "memory.reminder.respond",
      payload: { reminderId, action: "cancel" },
    } as never);
    expect(await reminders.read(reminderId)).toMatchObject({
      status: "cancelled",
      dueAt: "2028-05-12T01:00:00.000Z",
    });
    expect((await overview(context.control)).upcoming).toEqual([]);
  });

  const command = (control: ProductionMemoryControl, type: string, payload: unknown, key = type) =>
    control.execute({
      ...envelope,
      idempotencyKey: key,
      kind: "command",
      type,
      payload,
    } as never);
  it("[MP-1] lists category, sub-category, state, upcoming reminders and the pause switch", async () => {
    const context = await setup("我最喜欢的颜色是蓝色，11 月 3 日下午 3 点和房东视频看房。");
    await context.protect("payload-color", "主人最喜欢的颜色是蓝色");
    await command(
      context.control,
      "memory.create",
      {
        contentRef: "payload-color",
        category: "preference",
        subCategory: "颜色",
        pinned: false,
      },
      "create-color",
    );
    await context.reminderTools.run({
      runId: createRunId("run-memory-capture"),
      toolCallId: "call-house",
      capabilityRef: "reminder.set",
      capabilityHandleRef: null,
      arguments: { text: "主人 11 月 3 日下午 3 点和房东视频看房", due: "2026-11-03T15:00" },
      dataClassification: "private",
      context: { threadId: THREAD_ID },
    } as never);
    const view = await overview(context.control);
    const color = view.memories.find(({ text }) => text.includes("蓝色"));
    expect(color).toMatchObject({
      category: "preference",
      subCategory: "颜色",
      status: "active",
      recordedAt: T0,
      lastUsedAt: null,
      importBatchId: null,
    });
    expect(view.memories.some(({ text }) => text.includes("看房"))).toBe(false);
    expect(view.upcoming).toEqual([
      expect.objectContaining({
        text: "主人 11 月 3 日下午 3 点和房东视频看房",
        dueAt: "2026-11-03T07:00:00.000Z",
        repeat: "none",
      }),
    ]);
    expect(view.capturePaused).toBe(false);
    expect(view).toMatchObject({ people: [], personSuggestions: [], imports: [] });
  });

  it("[MP-2] keeps a deleted Memory in recent deletions for seven days and can bring it back", async () => {
    const context = await setup("请记住，我最喜欢的颜色是蓝色。");
    await context.remember("主人最喜欢的颜色是蓝色", { quote: "我最喜欢的颜色是蓝色" });
    const [memory] = (await overview(context.control)).memories;
    if (!memory) throw new Error("memory");
    await mutate(context.control, memory.memoryId, memory.revision, "delete", null);
    const [trashed] = (await overview(context.control)).memories;
    expect(trashed).toMatchObject({ memoryId: memory.memoryId, status: "trashed" });
    if (!trashed) throw new Error("trashed");
    await context.memory.runProjectionBatch(5);
    await mutate(context.control, memory.memoryId, trashed.revision, "recover", null);
    const [recovered] = (await overview(context.control)).memories;
    expect(recovered).toMatchObject({ memoryId: memory.memoryId, status: "active" });
    if (!recovered) throw new Error("recovered");
    await mutate(context.control, memory.memoryId, recovered.revision, "delete", null);
    context.clock.value = "2026-11-01T11:59:00.000Z";
    expect((await overview(context.control)).memories).toHaveLength(1);
    context.clock.value = "2026-11-01T12:00:01.000Z";
    expect((await overview(context.control)).memories).toEqual([]);
    expect(
      (await context.repository.productMemoryState().read(memory.memoryId as never))?.status,
    ).toBe("deletion_pending");
  });

  it("[MP-3][FIRST] lets the Owner add a Memory before Himawari learned anything and stores a card number as typed", async () => {
    const context = await setup("请记住，我最喜欢的颜色是蓝色。");
    await context.protect("payload-manual", "主人喜欢早上跑步");
    expect((await overview(context.control)).manualAddReady).toBe(true);
    await context.remember("主人最喜欢的颜色是蓝色", { quote: "我最喜欢的颜色是蓝色" });
    expect((await overview(context.control)).manualAddReady).toBe(true);
    await command(
      context.control,
      "memory.create",
      {
        contentRef: "payload-manual",
        category: "preference",
        subCategory: "运动",
        pinned: false,
      },
      "manual-1",
    );
    const added = (await overview(context.control)).memories.find(({ text }) =>
      text.includes("跑步"),
    );
    expect(added).toMatchObject({
      memoryId: "memory:owner:manual-1",
      category: "preference",
      subCategory: "运动",
      status: "active",
      sourceThreadId: null,
    });
    await context.memory.runProjectionBatch(5);
    expect(context.provider.upserts.map(({ content }) => content)).toContain("主人喜欢早上跑步");
    await context.protect("payload-card", "我的卡号是 6222020200112233445");
    await command(
      context.control,
      "memory.create",
      {
        contentRef: "payload-card",
        category: "finance",
        subCategory: null,
        pinned: false,
      },
      "manual-2",
    );
    expect(
      (await overview(context.control)).memories.some(({ text }) =>
        text.includes("6222020200112233445"),
      ),
    ).toBe(true);
  });

  it("[MEM-PIN] lets the Owner decide which memories every conversation brings", async () => {
    const context = await setup("请记住，我最喜欢的颜色是蓝色。");
    await context.remember("主人最喜欢的颜色是蓝色", {
      quote: "我最喜欢的颜色是蓝色",
      category: "preference",
    });
    await context.protect("payload-coffee", "我每天必须喝咖啡");
    await context.protect("payload-run", "主人喜欢早上跑步");
    await command(
      context.control,
      "memory.create",
      {
        contentRef: "payload-coffee",
        category: "preference",
        subCategory: null,
        pinned: true,
      },
      "manual-pinned",
    );
    await command(
      context.control,
      "memory.create",
      {
        contentRef: "payload-run",
        category: "preference",
        subCategory: null,
        pinned: false,
      },
      "manual-plain",
    );
    let view = await overview(context.control);
    const byText = (needle: string) => {
      const found = view.memories.find(({ text }) => text.includes(needle));
      if (!found) throw new Error(`missing ${needle}`);
      return found;
    };
    const profiled = () => view.profile.flatMap(({ lines }) => lines.map(({ text }) => text));
    expect(byText("跑步")).toMatchObject({ importance: 500, profilePin: null });
    expect(byText("咖啡")).toMatchObject({ importance: 500, profilePin: "on" });
    expect(byText("蓝色")).toMatchObject({ importance: 500, profilePin: null });
    const dated = (text: string) =>
      expect.stringMatching(new RegExp(`^${text}（记于 2026-10-25）$`, "u"));
    expect(profiled()).toEqual([dated("我每天必须喝咖啡")]);
    const saved = byText("蓝色");
    await command(
      context.control,
      "memory.mutate",
      {
        memoryId: saved.memoryId,
        action: "pin",
        expectedRevision: saved.revision,
        contentRef: null,
      },
      "pin-blue",
    );
    view = await overview(context.control);
    expect(byText("蓝色").profilePin).toBe("on");
    expect(profiled()).toEqual([dated("主人最喜欢的颜色是蓝色"), dated("我每天必须喝咖啡")]);
    expect(view.profileUsage).toEqual({
      used: profiled().reduce((sum, text) => sum + text.length + 3, 0),
      limit: 2000,
      pinned: profiled().reduce((sum, text) => sum + text.length + 3, 0),
      queued: [],
    });
    const blue = byText("蓝色");
    await command(
      context.control,
      "memory.mutate",
      {
        memoryId: blue.memoryId,
        action: "unpin",
        expectedRevision: blue.revision,
        contentRef: null,
      },
      "unpin-blue",
    );
    view = await overview(context.control);
    expect(byText("蓝色").profilePin).toBe("off");
    expect(profiled()).toEqual([dated("我每天必须喝咖啡")]);
    expect(view.profileUsage.used).toBe(profiled().reduce((sum, text) => sum + text.length + 3, 0));
    expect(view.lastViewedAt).toBeNull();
    await command(context.control, "memory.page.viewed", {}, "viewed-1");
    expect((await overview(context.control)).lastViewedAt).toBe(context.clock.value);
  });

  it("[MEM-PIN][RULE-memory-visible] pins by category, so a sensitive relationship memory can be pinned but health cannot", async () => {
    const context = await setup("请记住，我最喜欢的颜色是蓝色。");
    await context.remember("主人最喜欢的颜色是蓝色", { quote: "我最喜欢的颜色是蓝色" });
    await context.protect("payload-mood", "主人最近有点抑郁", "sensitive");
    await command(
      context.control,
      "memory.create",
      {
        contentRef: "payload-mood",
        category: "health",
        subCategory: null,
        pinned: false,
      },
      "manual-mood",
    );
    const mood = (await overview(context.control)).memories.find(({ text }) =>
      text.includes("抑郁"),
    );
    if (!mood) throw new Error("missing mood");
    await expect(
      command(
        context.control,
        "memory.mutate",
        {
          memoryId: mood.memoryId,
          action: "pin",
          expectedRevision: mood.revision,
          contentRef: null,
        },
        "pin-mood",
      ),
    ).rejects.toThrow("MEMORY_NOT_PINNABLE");
    await context.protect("payload-sister", "主人的妹妹在大阪做护士", "sensitive");
    await command(
      context.control,
      "memory.create",
      {
        contentRef: "payload-sister",
        category: "relationship",
        subCategory: null,
        pinned: false,
      },
      "manual-sister",
    );
    const sister = (await overview(context.control)).memories.find(({ text }) =>
      text.includes("妹妹"),
    );
    if (!sister) throw new Error("missing sister");
    await command(
      context.control,
      "memory.mutate",
      {
        memoryId: sister.memoryId,
        action: "pin",
        expectedRevision: sister.revision,
        contentRef: null,
      },
      "pin-sister",
    );
    expect(
      (await overview(context.control)).memories.find(({ text }) => text.includes("妹妹"))
        ?.profilePin,
    ).toBe("on");
    const pinnedView = await overview(context.control);
    const sisterLine = pinnedView.profile
      .flatMap(({ lines }) => lines.map(({ text }) => text))
      .find((text) => text.startsWith("主人的妹妹在大阪做护士"));
    expect(sisterLine).toBeDefined();
    expect(pinnedView.profileUsage.pinned).toBe((sisterLine ?? "").length + 3);
  });

  it("[MEM-CAT] moves a memory to another topic and keeps everything else", async () => {
    const context = await setup("请记住，我最喜欢的颜色是蓝色。");
    await context.remember("主人最喜欢的颜色是蓝色", { quote: "我最喜欢的颜色是蓝色" });
    await context.protect("payload-coffee", "我每天必须喝咖啡");
    await context.protect("payload-mood", "主人最近有点抑郁", "sensitive");
    await command(
      context.control,
      "memory.create",
      {
        contentRef: "payload-coffee",
        category: "identity",
        subCategory: "饮食",
        pinned: true,
      },
      "manual-coffee",
    );
    await command(
      context.control,
      "memory.create",
      {
        contentRef: "payload-mood",
        category: "health",
        subCategory: null,
        pinned: false,
      },
      "manual-mood",
    );
    const find = async (needle: string) => {
      const found = (await overview(context.control)).memories.find(({ text }) =>
        text.includes(needle),
      );
      if (!found) throw new Error(`missing ${needle}`);
      return found;
    };
    const before = await find("咖啡");
    expect(before.category).toBe("identity");
    await command(
      context.control,
      "memory.category.set",
      { memoryId: before.memoryId, expectedRevision: before.revision, category: "preference" },
      "recategorize-coffee",
    );
    const after = await find("咖啡");
    expect(after).toMatchObject({
      category: "preference",
      subCategory: "饮食",
      text: before.text,
      sourceThreadId: before.sourceThreadId,
      sourceRefs: before.sourceRefs,
      inference: before.inference,
      importance: before.importance,
      dataClassification: before.dataClassification,
      profilePin: "on",
      status: "active",
      recordedAt: before.recordedAt,
      revision: before.revision + 1,
    });
    await expect(
      command(
        context.control,
        "memory.category.set",
        { memoryId: before.memoryId, expectedRevision: before.revision, category: "goal" },
        "recategorize-stale",
      ),
    ).rejects.toThrow("MEMORY_REVISION_CHANGED");
    const mood = await find("抑郁");
    await command(
      context.control,
      "memory.category.set",
      { memoryId: mood.memoryId, expectedRevision: mood.revision, category: "other" },
      "recategorize-mood",
    );
    expect((await find("抑郁")).category).toBe("other");
    await context.memory.runProjectionBatch(10);
    expect(
      context.provider.upserts.filter(({ memory }) => memory.id === after.memoryId).at(-1),
    ).toMatchObject({
      content: "我每天必须喝咖啡",
      memory: { attributes: { category: "preference" } },
    });
    const profiled = async () =>
      (await overview(context.control)).profile.flatMap(({ lines }) =>
        lines.map(({ text }) => text),
      );
    const coffee = (lines: readonly string[]) =>
      lines.some((text) => text.startsWith("我每天必须喝咖啡（记于 "));
    expect(coffee(await profiled())).toBe(true);
    const preference = await find("咖啡");
    await command(
      context.control,
      "memory.category.set",
      { memoryId: preference.memoryId, expectedRevision: preference.revision, category: "event" },
      "recategorize-event",
    );
    expect(coffee(await profiled())).toBe(false);
    const eventMemory = await find("咖啡");
    expect(eventMemory).toMatchObject({ category: "event", profilePin: "on" });
    await command(
      context.control,
      "memory.category.set",
      { memoryId: eventMemory.memoryId, expectedRevision: eventMemory.revision, category: "rule" },
      "recategorize-rule",
    );
    const sections = (await overview(context.control)).profile
      .filter(({ lines }) => lines.some(({ text }) => text === "我每天必须喝咖啡"))
      .map(({ kind }) => kind);
    expect(sections).toEqual(["rules"]);
    const ruleMemory = await find("咖啡");
    expect(ruleMemory.category).toBe("rule");
    await command(
      context.control,
      "memory.category.set",
      { memoryId: ruleMemory.memoryId, expectedRevision: ruleMemory.revision, category: "event" },
      "recategorize-event-again",
    );
    const eventAgain = await find("咖啡");
    await command(
      context.control,
      "memory.mutate",
      {
        memoryId: eventAgain.memoryId,
        action: "delete",
        expectedRevision: eventAgain.revision,
        contentRef: null,
      },
      "trash-coffee",
    );
    const trashed = await find("咖啡");
    expect(trashed.status).toBe("trashed");
    await expect(
      command(
        context.control,
        "memory.category.set",
        { memoryId: trashed.memoryId, expectedRevision: trashed.revision, category: "goal" },
        "recategorize-trashed",
      ),
    ).rejects.toThrow("cannot be revised from trashed");
    expect((await find("咖啡")).category).toBe("event");
  });

  it("[MP-4] stops learning from conversations while memory is paused", async () => {
    const context = await setup("我最喜欢的颜色是蓝色。");
    await command(context.control, "memory.settings.set", { capturePaused: true });
    expect((await overview(context.control)).capturePaused).toBe(true);
    await expect(
      context.remember("主人最喜欢的颜色是蓝色", { quote: "我最喜欢的颜色是蓝色" }),
    ).rejects.toThrow("MEMORY_WRITE_PAUSED");
    expect(
      await context.repository.productMemoryState().listActive(OWNER_ID, AGENT_ID),
    ).toHaveLength(0);
    await command(context.control, "memory.settings.set", { capturePaused: false }, "resume");
    expect((await overview(context.control)).capturePaused).toBe(false);
    await context.remember("主人最喜欢的颜色是蓝色", { quote: "我最喜欢的颜色是蓝色" });
    expect(
      await context.repository.productMemoryState().listActive(OWNER_ID, AGENT_ID),
    ).toHaveLength(1);
  });

  it("[MP-6] remembers people and their relations and merges a person the Owner confirms", async () => {
    const context = await setup("张伟是我研究生时的导师，王磊是他以前带过的学生。");
    await context.save({
      text: "张伟是主人研究生时的导师，王磊是张伟以前带过的学生",
      source: "owner_said",
      quote: "张伟是我研究生时的导师，王磊是他以前带过的学生",
      category: "relationship",
      people: [{ name: "张伟", relation: "导师" }, { name: "王磊" }],
    });
    const first = await overview(context.control);
    const zhang = first.people.find(({ name }) => name === "张伟");
    const wang = first.people.find(({ name }) => name === "王磊");
    if (!zhang || !wang) throw new Error("people");
    expect(zhang).toMatchObject({ relation: "导师" });
    expect(wang).toMatchObject({ relation: null });
    await context.turn("owner", "张老师说我简历里项目写得太散。", "run-people-2");
    const later = await context.save(
      {
        text: "张老师认为主人简历里的项目写得太散",
        source: "owner_said",
        quote: "张老师说我简历里项目写得太散",
        category: "event",
      },
      { runId: "run-people-2" },
    );
    await context.repository.memoryBook().recordPeople({
      ownerId: OWNER_ID,
      agentId: AGENT_ID,
      memoryId: (await context.memoryIdOf(later.number)) as never,
      people: [
        {
          name: "张老师",
          aliases: [],
          relation: null,
          reverseRelation: null,
          personId: null,
          maybeSameAs: zhang.personId,
        },
      ],
      links: [],
      now: T0,
    });
    const second = await overview(context.control);
    expect(second.people).toHaveLength(3);
    const [suggestion] = second.personSuggestions;
    expect(suggestion?.candidateId).toBe(zhang.personId);
    if (!suggestion) throw new Error("suggestion");
    await command(context.control, "memory.person.respond", {
      suggestionId: suggestion.suggestionId,
      merge: true,
    });
    const merged = await overview(context.control);
    expect(merged.personSuggestions).toEqual([]);
    expect(merged.people).toHaveLength(2);
    const kept = merged.people.find(({ personId }) => personId === zhang.personId);
    expect(kept?.aliases).toEqual(["张老师"]);
    expect(kept?.memoryIds).toHaveLength(2);
    await expect(
      command(
        context.control,
        "memory.person.respond",
        {
          suggestionId: suggestion.suggestionId,
          merge: true,
        },
        "again",
      ),
    ).rejects.toThrow("MEMORY_PERSON_NOT_FOUND");
  });

  it("[P1-1] points a captured memory at the Owner's message and says nothing for imported, hand-written or orphaned ones", async () => {
    const context = await setup("请记住，我最喜欢的颜色是蓝色。");
    await context.remember("主人最喜欢的颜色是蓝色", { quote: "我最喜欢的颜色是蓝色" });
    await context.protect("payload-import-1", "回答一律用简体中文");
    await command(
      context.control,
      "memory.import.commit",
      {
        batchId: "memory-import-codex-2",
        source: "codex",
        items: [{ contentRef: "payload-import-1", category: "rule", subCategory: null }],
      },
      "import-p11",
    );
    const sourceOf = async () =>
      Object.fromEntries(
        (await overview(context.control)).memories.map((item) => [
          item.importBatchId ? "imported" : "captured",
          item.sourceMessageId,
        ]),
      );
    expect(await sourceOf()).toEqual({ captured: "message-1", imported: null });
    context.sql((database) =>
      database.prepare("DELETE FROM thread_messages WHERE thread_id = ?").run(THREAD_ID),
    );
    expect(await sourceOf()).toEqual({ captured: null, imported: null });
  });

  it("[P1-1] only an Owner's committed message in a live conversation counts, the earliest wins, and many references are searched in batches", async () => {
    const context = await setup("请记住，我最喜欢的颜色是蓝色。");
    await context.remember("主人最喜欢的颜色是蓝色", { quote: "我最喜欢的颜色是蓝色" });
    const memoryId = (await overview(context.control)).memories[0]?.memoryId as string;
    const sourceOf = async () =>
      (await overview(context.control)).memories.find((item) => item.memoryId === memoryId)
        ?.sourceMessageId;
    const setReferences = (...refs: string[]) =>
      context.sql((database) => {
        database.prepare("DELETE FROM memory_provenance WHERE memory_id = ?").run(memoryId);
        for (const ref of refs)
          database
            .prepare(
              `INSERT INTO memory_provenance (memory_id, source_type, source_id, source_deleted)
              VALUES (?, 'reference', ?, 0)`,
            )
            .run(memoryId, ref);
      });
    expect(await sourceOf()).toBe("message-1");
    const agentRef = await context.turn("agent", "好的，记下了", null);
    const laterOwnerRef = await context.turn("owner", "我再说一遍，我最喜欢蓝色", null);
    setReferences(agentRef);
    expect(await sourceOf()).toBeNull();
    await context.protect("payload-shared", "共用的一句话");
    context.sql((database) => {
      database
        .prepare(
          `INSERT INTO thread_messages (
            id, owner_id, agent_id, thread_id, revision, sequence, role, content_ref,
            classification, committed_at
          ) VALUES ('message-agent-shared', ?, ?, ?, 0, 90, 'agent', ?, 'private', ?)`,
        )
        .run(OWNER_ID, AGENT_ID, THREAD_ID, "payload-shared", T0);
      database
        .prepare(
          `INSERT INTO thread_messages (
            id, owner_id, agent_id, thread_id, revision, sequence, role, content_ref,
            classification, committed_at
          ) VALUES ('message-owner-shared', ?, ?, ?, 0, 91, 'owner', ?, 'private', ?)`,
        )
        .run(OWNER_ID, AGENT_ID, THREAD_ID, "payload-shared", T0);
    });
    setReferences("payload-shared");
    expect(await sourceOf()).toBe("message-owner-shared");
    context.sql((database) =>
      database.prepare("DELETE FROM thread_messages WHERE id = 'message-owner-shared'").run(),
    );
    expect(await sourceOf()).toBeNull();
    setReferences(laterOwnerRef, "payload-owner-1");
    expect(await sourceOf()).toBe("message-1");
    setReferences(laterOwnerRef);
    expect(await sourceOf()).toBe("message-3");
    setReferences(
      ...Array.from({ length: 450 }, (_, index) => `unmatched-${String(index).padStart(3, "0")}`),
      "payload-owner-1",
    );
    expect(await sourceOf()).toBe("message-1");
    context.sql((database) =>
      database.prepare("UPDATE thread_messages SET message_status = 'partial'").run(),
    );
    expect(await sourceOf()).toBeNull();
    context.sql((database) =>
      database.prepare("UPDATE thread_messages SET message_status = 'committed'").run(),
    );
    expect(await sourceOf()).toBe("message-1");
    for (const status of ["trashed", "deletion_pending", "deleted_verified"]) {
      context.sql((database) =>
        database.prepare("UPDATE threads SET status = ? WHERE id = ?").run(status, THREAD_ID),
      );
      expect(await sourceOf(), status).toBeNull();
    }
  });

  it("[P1-1] a reference longer than the limit is neither listed nor used to find the message", async () => {
    const context = await setup("请记住，我最喜欢的颜色是蓝色。");
    await context.remember("主人最喜欢的颜色是蓝色", { quote: "我最喜欢的颜色是蓝色" });
    const memoryId = (await overview(context.control)).memories[0]?.memoryId as string;
    const longRef = `payload-${"x".repeat(MEMORY_SOURCE_REF_MAX_LENGTH)}`;
    const exactRef = `payload-${"y".repeat(MEMORY_SOURCE_REF_MAX_LENGTH - "payload-".length)}`;
    await context.protect(longRef, "超长引用的句子");
    await context.protect(exactRef, "刚好满限制的句子");
    context.sql((database) => {
      for (const [id, sequence, ref] of [
        ["message-long", 70, longRef],
        ["message-exact", 71, exactRef],
      ] as const)
        database
          .prepare(
            `INSERT INTO thread_messages (
              id, owner_id, agent_id, thread_id, revision, sequence, role, content_ref,
              classification, committed_at
            ) VALUES (?, ?, ?, ?, 0, ?, 'owner', ?, 'private', ?)`,
          )
          .run(id, OWNER_ID, AGENT_ID, THREAD_ID, sequence, ref, T0);
      database.prepare("DELETE FROM memory_provenance WHERE memory_id = ?").run(memoryId);
      for (const ref of [longRef, exactRef])
        database
          .prepare(
            `INSERT INTO memory_provenance (memory_id, source_type, source_id, source_deleted)
            VALUES (?, 'reference', ?, 0)`,
          )
          .run(memoryId, ref);
    });
    const [memory] = (await overview(context.control)).memories;
    expect(memory?.sourceRefs).toEqual([exactRef]);
    expect(memory?.sourceMessageId).toBe("message-exact");
    context.sql((database) =>
      database.prepare("DELETE FROM thread_messages WHERE id = 'message-exact'").run(),
    );
    expect((await overview(context.control)).memories[0]?.sourceMessageId).toBeNull();
  });

  it("[MP-7] imports chosen memories as one batch the Owner can undo", async () => {
    const context = await setup("请记住，我最喜欢的颜色是蓝色。");
    await context.remember("主人最喜欢的颜色是蓝色", { quote: "我最喜欢的颜色是蓝色" });
    await context.protect("payload-import-1", "回答一律用简体中文");
    await context.protect("payload-import-2", "Andy 在准备 AI 应用工程师岗位的面试");
    const commit = () =>
      command(
        context.control,
        "memory.import.commit",
        {
          batchId: "memory-import-codex-1",
          source: "codex",
          items: [
            {
              contentRef: "payload-import-1",
              category: "rule",
              subCategory: "回答方式",
            },
            { contentRef: "payload-import-2", category: "goal", subCategory: null },
          ],
        },
        "import-1",
      );
    expect(await commit()).toEqual({ resultRef: "memory-import-codex-1", replayed: false });
    expect(await commit()).toEqual({ resultRef: "memory-import-codex-1", replayed: true });
    const imported = await overview(context.control);
    expect(
      imported.memories.filter(({ importBatchId }) => importBatchId === "memory-import-codex-1"),
    ).toHaveLength(2);
    expect(imported.imports).toEqual([
      {
        batchId: "memory-import-codex-1",
        source: "codex",
        itemCount: 2,
        createdAt: T0,
        undone: false,
      },
    ]);
    await command(context.control, "memory.import.undo", { batchId: "memory-import-codex-1" });
    const undone = await overview(context.control);
    expect(
      undone.memories
        .filter(({ importBatchId }) => importBatchId === "memory-import-codex-1")
        .map(({ status }) => status),
    ).toEqual(["trashed", "trashed"]);
    expect(undone.imports[0]?.undone).toBe(true);
    await expect(
      command(context.control, "memory.import.undo", { batchId: "memory-import-codex-1" }, "u2"),
    ).rejects.toThrow("MEMORY_IMPORT_NOT_FOUND");
  });

  it("[MP-7] keeps an imported password line with its original text", async () => {
    const context = await setup("请记住，我最喜欢的颜色是蓝色。");
    await context.remember("主人最喜欢的颜色是蓝色", { quote: "我最喜欢的颜色是蓝色" });
    await context.protect("payload-import-pwd", "pwd: hunter2abc", "sensitive");
    await command(
      context.control,
      "memory.import.commit",
      {
        batchId: "memory-import-sensitive-1",
        source: "assistant",
        items: [{ contentRef: "payload-import-pwd", category: "other", subCategory: null }],
      },
      "import-sensitive-1",
    );
    const imported = (await overview(context.control)).memories.filter(
      ({ importBatchId }) => importBatchId === "memory-import-sensitive-1",
    );
    expect(imported.map(({ text, dataClassification }) => [text, dataClassification])).toEqual([
      ["pwd: hunter2abc", "private"],
    ]);
  });

  it("[import-preview] splits a file into entries on the server, sorts and checks them, and the phone imports what it ticked", async () => {
    const context = await setup("请记住，我最喜欢的颜色是蓝色。");
    await context.remember("主人最喜欢的颜色是蓝色", { quote: "我最喜欢的颜色是蓝色" });
    await context.protect(
      "payload-file-1",
      [
        "# User Profile",
        "我最喜欢的颜色是蓝色。我每天早上跑步",
        "我的身份证号是 110101199003071234",
        "",
        "## General Tips",
        "- 用 pnpm 而不是 npm",
      ].join("\n"),
    );
    await context.protect("payload-file-2", "not json");
    context.classifyOutputs.push(
      JSON.stringify({
        items: [
          { id: "0", category: "preference", classification: "private", topic: null },
          { id: "1", category: "preference", classification: "private", topic: null },
          { id: "2", category: "other" },
          { id: "3", category: "project" },
        ],
      }),
    );
    context.duplicateAnswers.push(
      { matchKey: "m0", probabilityPermille: 920 },
      { matchKey: null, probabilityPermille: 0 },
      { matchKey: null, probabilityPermille: 0 },
      { matchKey: null, probabilityPermille: 0 },
    );
    const snapshot = await context.control.query({
      ...envelope,
      kind: "query",
      type: "memory.import.preview.read",
      payload: {
        source: "codex",
        files: [{ name: "MEMORY.md", contentRef: "payload-file-1" }],
      },
    } as never);
    if (snapshot.type !== "memory.import.preview.snapshot") throw new Error("snapshot");
    expect(snapshot.payload.files).toEqual([{ name: "MEMORY.md", state: "read", found: 4 }]);
    expect(snapshot.payload.found).toBe(4);
    expect(
      snapshot.payload.items.map(({ text, category, flag, selectable, checked }) => ({
        text,
        category,
        flag,
        selectable,
        checked,
      })),
    ).toEqual([
      {
        text: "我最喜欢的颜色是蓝色",
        category: "preference",
        flag: "duplicate",
        selectable: false,
        checked: false,
      },
      {
        text: "我每天早上跑步",
        category: "preference",
        flag: null,
        selectable: true,
        checked: true,
      },
      {
        text: "我的身份证号是 110101199003071234",
        category: "other",
        flag: null,
        selectable: true,
        checked: true,
      },
      {
        text: "用 pnpm 而不是 npm",
        category: "project",
        flag: "coding",
        selectable: true,
        checked: false,
      },
    ]);
    const ticked = snapshot.payload.items.filter(({ checked }) => checked);
    await command(
      context.control,
      "memory.import.commit",
      {
        batchId: "memory-import-preview",
        source: "codex",
        items: ticked.map(({ contentRef, category, subCategory }) => ({
          contentRef,
          category,
          subCategory,
        })),
      },
      "import-preview",
    );
    const imported = (await overview(context.control)).memories.filter(
      ({ importBatchId }) => importBatchId === "memory-import-preview",
    );
    expect(
      imported.map(({ text, dataClassification }) => [text, dataClassification]).toSorted(),
    ).toEqual(
      [
        ["我每天早上跑步", "private"],
        ["我的身份证号是 110101199003071234", "private"],
      ].toSorted(),
    );

    const unreadable = await context.control.query({
      ...envelope,
      kind: "query",
      type: "memory.import.preview.read",
      payload: {
        source: "himawari",
        files: [{ name: "himawari-memories.json", contentRef: "payload-file-2" }],
      },
    } as never);
    if (unreadable.type !== "memory.import.preview.snapshot") throw new Error("snapshot");
    expect(unreadable.payload).toEqual({
      files: [{ name: "himawari-memories.json", state: "unreadable", found: 0 }],
      found: 0,
      items: [],
    });
  });

  it("[A4] judges an imported entry against the owner's private memories with the model and never compares words", async () => {
    const context = await setup("请记住，我对乳制品不耐受。");
    await context.remember("主人对乳制品不耐受", { quote: "我对乳制品不耐受" });
    await context.protect("payload-d1", "喝不了牛奶");
    await context.protect("payload-d2", "对乳制品不耐受，每次喝都难受");
    await context.protect("payload-d3", "我的密码是 Tr0ub4dor&3xyz");
    await context.protect("payload-d4", "我得了抑郁症", "sensitive");
    const duplicates = async (contentRefs: readonly string[]) => {
      const snapshot = await context.control.query({
        ...envelope,
        kind: "query",
        type: "memory.import.duplicates.read",
        payload: { contentRefs },
      } as never);
      if (snapshot.type !== "memory.import.duplicates.snapshot") throw new Error("snapshot");
      return snapshot.payload.items.map(({ contentRef, verdict, memoryId }) => [
        contentRef,
        verdict,
        memoryId === null ? null : memoryId.length > 0,
      ]);
    };
    context.duplicateAnswers.push(
      { matchKey: "m0", probabilityPermille: 920 },
      { matchKey: null, probabilityPermille: 0 },
      { matchKey: null, probabilityPermille: 0 },
    );
    expect(await duplicates(["payload-d1", "payload-d2", "payload-d3", "payload-d4"])).toEqual([
      ["payload-d1", "same", true],
      ["payload-d2", "different", null],
      ["payload-d3", "skipped", null],
      ["payload-d4", "different", null],
    ]);
    expect(context.duplicateRequests).toHaveLength(1);
    const request = context.duplicateRequests[0];
    expect(request?.existing.map(({ text }) => text)).toEqual(["主人对乳制品不耐受"]);
    expect(request?.candidates.map(({ text }) => text)).toEqual([
      "喝不了牛奶",
      "对乳制品不耐受，每次喝都难受",
      "我得了抑郁症",
    ]);
    expect(JSON.stringify(context.duplicateRequests)).not.toContain("Tr0ub4dor");
    await context.protect("payload-d5", "我最近总睡不好");
    context.classifyOutputs.push(
      JSON.stringify({
        items: [{ id: "0", category: "health", classification: "sensitive", topic: "health" }],
      }),
    );
    await context.control.query({
      ...envelope,
      kind: "query",
      type: "memory.classify.read",
      payload: { contentRefs: ["payload-d5"] },
    } as never);
    const before = context.duplicateRequests.length;
    context.duplicateAnswers.push({ matchKey: null, probabilityPermille: 0 });
    expect(await duplicates(["payload-d5"])).toEqual([["payload-d5", "different", null]]);
    expect(context.duplicateRequests).toHaveLength(before + 1);
  });

  it("[A4] never calls an entry different when older memories were left out of the comparison", async () => {
    const context = await setup("请记住，我最喜欢的颜色是蓝色。");
    await context.remember("主人最喜欢的颜色是蓝色", { quote: "我最喜欢的颜色是蓝色" });
    await context.protect("payload-t1", "每周跑三次步");
    await command(
      context.control,
      "memory.import.commit",
      {
        batchId: "memory-import-two",
        source: "assistant",
        items: [{ contentRef: "payload-t1", category: "other", subCategory: null }],
      },
      "import-two",
    );
    context.duplicateSettings.maximumExistingMemories = 1;
    await context.protect("payload-t2", "喜欢吃辣");
    context.duplicateAnswers.push({ matchKey: null, probabilityPermille: 0 });
    const snapshot = await context.control.query({
      ...envelope,
      kind: "query",
      type: "memory.import.duplicates.read",
      payload: { contentRefs: ["payload-t2"] },
    } as never);
    if (snapshot.type !== "memory.import.duplicates.snapshot") throw new Error("snapshot");
    expect(snapshot.payload.items.map(({ verdict }) => verdict)).toEqual(["skipped"]);
    expect(context.duplicateRequests[0]?.existing).toHaveLength(1);
  });

  it("[A4][I-129] answers without asking the model when a password was the only thing said, and never counts it against the limit", async () => {
    const context = await setup("我月薪三万。");
    await context.protect("payload-s2", "喜欢蓝色");
    const snapshot = await context.control.query({
      ...envelope,
      kind: "query",
      type: "memory.import.duplicates.read",
      payload: { contentRefs: ["payload-s2"] },
    } as never);
    if (snapshot.type !== "memory.import.duplicates.snapshot") throw new Error("snapshot");
    expect(snapshot.payload.items.map(({ verdict }) => verdict)).toEqual(["different"]);
    expect(context.duplicateRequests).toHaveLength(0);
    await context.protect("payload-s3", "每周跑三次步");
    await command(
      context.control,
      "memory.import.commit",
      {
        batchId: "memory-import-a-private",
        source: "assistant",
        items: [{ contentRef: "payload-s3", category: "other", subCategory: null }],
      },
      "import-a-private",
    );
    context.duplicateSettings.maximumExistingMemories = 1;
    context.duplicateAnswers.push({ matchKey: null, probabilityPermille: 0 });
    const limited = await context.control.query({
      ...envelope,
      kind: "query",
      type: "memory.import.duplicates.read",
      payload: { contentRefs: ["payload-s2"] },
    } as never);
    if (limited.type !== "memory.import.duplicates.snapshot") throw new Error("snapshot");
    expect(limited.payload.items.map(({ verdict }) => verdict)).toEqual(["different"]);
    expect(context.duplicateRequests[0]?.existing).toHaveLength(1);
  });

  it("[T5][I-129] sorts hand-added memories with the model, keeps passwords away from it and treats a broken answer as unsorted", async () => {
    const context = await setup("请记住，我最喜欢的颜色是蓝色。");
    await context.protect("payload-c1", "我不吃药，身体一直很好");
    await context.protect("payload-c2", "每天早上吃一片降压药");
    await context.protect("payload-c3", "我的身份证号是 110101199003071234");
    await context.protect("payload-c4", "回答不要用表情符号");
    await context.protect("payload-c6", "我的密码是 Tr0ub4dor&3xyz");
    const classify = async (contentRefs: readonly string[]) => {
      const snapshot = await context.control.query({
        ...envelope,
        kind: "query",
        type: "memory.classify.read",
        payload: { contentRefs },
      } as never);
      if (snapshot.type !== "memory.classify.snapshot") throw new Error("snapshot");
      return snapshot.payload.items;
    };
    const sorted = (contentRef: string, category: string, failed = false) => ({
      contentRef,
      category,
      failed,
    });
    context.classifyOutputs.push(
      JSON.stringify({
        items: [
          { id: "0", category: "preference" },
          { id: "1", category: "health", classification: "sensitive", topic: "health" },
          { id: "2", category: "identity" },
          { id: "3", category: "made-up" },
        ],
      }),
    );
    expect(
      await classify(["payload-c1", "payload-c2", "payload-c3", "payload-c4", "payload-c6"]),
    ).toEqual([
      sorted("payload-c1", "preference"),
      sorted("payload-c2", "health"),
      sorted("payload-c3", "identity"),
      sorted("payload-c4", "other"),
      sorted("payload-c6", "other"),
    ]);
    expect(context.classifyPrompts).toHaveLength(1);
    expect(context.classifyPrompts[0]).toContain("我不吃药，身体一直很好");
    expect(context.classifyPrompts[0]).toContain("110101199003071234");
    expect(context.classifyPrompts[0]).not.toContain("Tr0ub4dor");
    await context.protect("payload-c5", "我最近心情很低落", "sensitive");
    context.classifyOutputs.push(JSON.stringify({ items: [{ id: "0", category: "health" }] }));
    expect(await classify(["payload-c5"])).toEqual([sorted("payload-c5", "health")]);
    expect(context.classifyPrompts).toHaveLength(2);
    context.classifyOutputs.push("not json", '{"items":"nope"}');
    expect(await classify(["payload-c1"])).toEqual([sorted("payload-c1", "other", true)]);
    expect(context.classifyFailures).toHaveLength(1);
  });

  it("[T5][I-129] stores a hand-added memory as ordinary whatever its category or text", async () => {
    const context = await setup("请记住，我最喜欢的颜色是蓝色。");
    await context.remember("主人最喜欢的颜色是蓝色", { quote: "我最喜欢的颜色是蓝色" });
    await context.protect("payload-id", "我的身份证号是 110101199003071234");
    await context.protect("payload-bp", "每天早上吃一片降压药");
    await context.protect("payload-bp-topic", "我在吃抗抑郁的药");
    await context.protect("payload-plain", "我喜欢早上跑步");
    await context.protect("payload-password", "我的网银密码是 Tr0ub4dor&3xyz");
    const add = (contentRef: string, category: string, key: string) =>
      command(
        context.control,
        "memory.create",
        { contentRef, category, subCategory: null, pinned: false },
        key,
      );
    await add("payload-id", "identity", "t5-id");
    await add("payload-bp", "health", "t5-bp");
    await add("payload-bp-topic", "preference", "t5-topic");
    await add("payload-plain", "preference", "t5-plain");
    await add("payload-password", "other", "t5-password");
    const stored = Object.fromEntries(
      (await overview(context.control)).memories
        .filter(({ memoryId }) => memoryId.startsWith("memory:owner:t5-"))
        .map(({ memoryId, dataClassification, sourceRefs }) => [
          memoryId.slice("memory:owner:".length),
          {
            dataClassification,
            raised: sourceRefs.some((ref) => ref.startsWith("memory-raised:")),
          },
        ]),
    );
    const ordinary = { dataClassification: "private", raised: false };
    expect(stored).toEqual({
      "t5-id": ordinary,
      "t5-bp": ordinary,
      "t5-topic": ordinary,
      "t5-plain": ordinary,
      "t5-password": ordinary,
    });
  });
});
