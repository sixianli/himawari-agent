import { mkdtemp, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  compileRuleExpression,
  DurableMemoryService,
  EXTERNAL_PROPOSAL_REASON_CODES,
  enforceableOwnerRule,
  fixedTimeZone,
  mailItemFacts,
  OwnerRuleReplay,
  readDailyReview,
} from "@himawari-agent/application";
import { CALIBRATION_SQL } from "@himawari-agent/calibration";
import {
  createAgentId,
  createMemoryGenerationId,
  createOwnerId,
  createThreadId,
} from "@himawari-agent/domain";
import {
  type GatewayV2Snapshot,
  gatewayV2MessageSchema,
  memorySourceState,
} from "@himawari-agent/gateway-contracts";
import { type Embedder, HybridMemoryProvider } from "@himawari-agent/memory-engine";
import {
  openQualifiedDatabase,
  SqliteProductStateRepository,
} from "@himawari-agent/persistence-sqlite";
import { openMigratedDatabase } from "@himawari-agent/persistence-sqlite/test-support";
import {
  MCP_FIND_PROJECT_NOTES_LABEL,
  MCP_PROPOSE_MEMORIES_RESULT,
  MCP_PROPOSE_MEMORY_ALREADY_SAVED,
  MCP_PROPOSE_MEMORY_CHANGED,
  MCP_PROPOSE_MEMORY_DECLINED,
  MCP_PROPOSE_MEMORY_FAILED,
  MCP_PROPOSE_MEMORY_FULL,
  MCP_PROPOSE_MEMORY_INVALID,
  MCP_PROPOSE_MEMORY_PENDING,
  MCP_PROPOSE_MEMORY_SAVED,
  MCP_PROPOSE_MEMORY_SAVED_DIRECT,
  MCP_PROPOSE_MEMORY_SECRET,
  MCP_PROPOSE_MEMORY_UNSUPPORTED,
  MCP_PROPOSE_NOT_SHOWN,
  MCP_PROPOSE_RULE_ALREADY_SAVED,
  MCP_PROPOSE_RULE_DECLINED,
  MCP_PROPOSE_RULE_INVALID,
  MCP_PROPOSE_RULE_REPLAY_UNAVAILABLE,
  MCP_PROPOSE_RULE_SAVED,
  renderPrompt,
} from "@himawari-agent/prompt-catalog";
import { createReferenceAdapterSet, ManualClock } from "@himawari-agent/testing";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import Fastify from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import {
  mcpAgentNames,
  mcpConnectionSubject,
} from "../../apps/agent-service/src/production-mcp-connections.ts";
import { ProductionMcpConnectionsControl } from "../../apps/agent-service/src/production-mcp-connections-control.ts";
import {
  EXTERNAL_PROPOSAL_MEMORY_PREFIX,
  EXTERNAL_PROPOSAL_TEXT_MAXIMUM,
  externalDirectBatchId,
  externalProposalBatchId,
  normalizeProposalText,
  ProductionMcpMemoryWriter,
  proposalTextDigest,
} from "../../apps/agent-service/src/production-mcp-memory-writer.ts";
import {
  MCP_PROPOSAL_CONFIRM_KEY,
  MCP_PROPOSAL_UNSEEN_ANSWER_MS,
  MCP_READ_PATH,
  MCP_WRITE_TOOL_NAMES,
  mcpProposalAnswer,
  ProductionMcpRead,
  registerMcpReadRoute,
} from "../../apps/agent-service/src/production-mcp-read.ts";
import {
  EXTERNAL_RULE_DECISION_PREFIX,
  EXTERNAL_RULE_MEMORY_PREFIX,
  ProductionMcpRuleWriter,
} from "../../apps/agent-service/src/production-mcp-rule-writer.ts";
import { ProductionMcpSync } from "../../apps/agent-service/src/production-mcp-sync.ts";
import { ProductionMemoryControl } from "../../apps/agent-service/src/production-memory-control.ts";
import { ProductionMemoryRecall } from "../../apps/agent-service/src/production-memory-recall.ts";
import { ProductionOwnerRuleWriter } from "../../apps/agent-service/src/production-owner-rules.ts";
import { ProductionReminderWriter } from "../../apps/agent-service/src/production-reminder-writer.ts";
import { ProductionWaitingControl } from "../../apps/agent-service/src/production-waiting.ts";
import { createMcpOAuth } from "../../apps/agent-service/test/fixtures/mcp-oauth.ts";
import { useSqliteContractExecution } from "./sqlite-contract-execution.fixture.ts";

const READ_TOOL_NAMES = ["start_here", "find_memories", "today_context", "rule_book"];
const OWNER_ID = createOwnerId("owner-mcp-write");
const AGENT_ID = createAgentId("agent-mcp-write");
const THREAD_ID = createThreadId("thread-mcp-write");
const GENERATION_ID = createMemoryGenerationId("generation-mcp-write");
const CONNECTION_ID = "conn-mcp-write";
const CONNECTION_NAME = "书房的助手";
const scope = { ownerId: OWNER_ID, agentId: AGENT_ID };
const NOW = "2026-11-11T03:00:00.000Z";
const SINCE = "1970-01-01T00:00:00.000Z";
const TIME_ZONE = "Asia/Tokyo";
const COFFEE = "主人每天早上只喝无糖的燕麦拿铁";

const embedder: Embedder = {
  model: "fixture-embedding",
  dimensions: 2,
  async embedQuery(text: string) {
    return new Float32Array(text.includes("拿铁") ? [1, 0] : [0, 1]);
  },
  async embedDocument(text: string) {
    return new Float32Array(text.includes("拿铁") ? [1, 0] : [0, 1]);
  },
};

const HUMAN_ANSWER_MS = 3_000;

type Answer =
  | {
      action: "accept";
      content: Record<string, string | number | boolean | string[]>;
    }
  | { action: "decline" }
  | { action: "cancel" };

interface ToolCallOutcome {
  readonly resultType?: string;
  readonly isError?: boolean;
  readonly content?: { readonly type: string; readonly text: string }[];
  readonly inputRequests?: Record<string, { method: string; params: Record<string, unknown> }>;
  readonly requestState?: string;
}

describe("[P5-2] external agents propose memories through MCP and the owner confirms in the client", () => {
  useSqliteContractExecution("direct");
  const directories: string[] = [];
  const closers: (() => Promise<void>)[] = [];
  afterEach(async () => {
    await Promise.all(closers.splice(0).map((close) => close()));
    await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
  });

  async function setup(
    options: {
      readonly failDecline?: boolean;
      readonly slowDecisionRead?: boolean;
      readonly readOnly?: boolean;
      readonly failRuleMarker?: boolean;
      readonly slowDecidedMs?: number;
      readonly fresh?: boolean;
      readonly replay?: boolean;
      readonly direct?: boolean;
    } = {},
  ) {
    const stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-mcp-write-"));
    directories.push(stateRoot);
    const databasePath = path.join(stateRoot, "product.sqlite");
    const database = await openMigratedDatabase(databasePath);
    database.prepare("INSERT INTO owners (id, revision) VALUES (?, 0)").run(OWNER_ID);
    database
      .prepare("INSERT INTO agents (id, owner_id, revision) VALUES (?, ?, 0)")
      .run(AGENT_ID, OWNER_ID);
    database
      .prepare(
        `INSERT INTO threads (id, owner_id, agent_id, revision, status, created_at, updated_at)
        VALUES (?, ?, ?, 1, 'open', ?, ?)`,
      )
      .run(THREAD_ID, OWNER_ID, AGENT_ID, NOW, NOW);
    if (!options.fresh) {
      database
        .prepare(
          `INSERT INTO thread_checkpoint_jobs (
            id, generation_id, owner_id, agent_id, thread_id, revision, source_watermark,
            policy_version, status, attempt_count, requested_at
          ) VALUES ('checkpoint-mcp-write', ?, ?, ?, ?, 1, 1, 'memory-policy-v1', 'completed', 1, ?)`,
        )
        .run(GENERATION_ID, OWNER_ID, AGENT_ID, THREAD_ID, NOW);
      database
        .prepare(
          `INSERT INTO memory_generations (
            id, checkpoint_job_id, owner_id, agent_id, thread_id, status,
            model_descriptor_ref, policy_version, output_ref
          ) VALUES (?, 'checkpoint-mcp-write', ?, ?, ?, 'completed', 'model-fixture', 'memory-policy-v1', NULL)`,
        )
        .run(GENERATION_ID, OWNER_ID, AGENT_ID, THREAD_ID);
    }
    database.close();
    const clock = new ManualClock(NOW);
    const repository = await SqliteProductStateRepository.open({
      stateRoot,
      minimumFreeBytes: 0,
      now: () => clock.now(),
    });
    closers.push(() => repository.close());
    const adapters = createReferenceAdapterSet();
    const payloads = repository.payloadStore(OWNER_ID, AGENT_ID);
    const readText = async (ref: string) => {
      const payload = await payloads.get(ref);
      if (!payload) throw new Error("MEMORY_PAYLOAD_MISSING");
      return new TextDecoder().decode(await adapters.payloadProtector.unprotect({ payload }));
    };
    const provider = new HybridMemoryProvider({
      index: repository.memoryIndex(),
      embedder,
      embeddableClassifications: ["public", "private", "sensitive"],
      minimumSimilarity: 0.45,
      now: () => clock.now(),
    });
    const memory = new DurableMemoryService({
      state: repository.productMemoryState(),
      jobs: repository.memoryProjectionJobs(),
      provider,
      content: { readText },
      workerId: "mcp-write-worker",
      now: () => clock.now(),
    });
    const reminders = new ProductionReminderWriter({
      configuration: scope,
      memory,
      state: repository.productMemoryState(),
      book: repository.memoryBook(),
      reminders: repository.memoryReminders(),
      payloads,
      protector: adapters.payloadProtector,
      clock,
      timeZone: fixedTimeZone(TIME_ZONE),
    });
    const recall = new ProductionMemoryRecall({
      ...scope,
      provider,
      state: repository.productMemoryState(),
      readText: async (record) => readText(record.contentRef),
      embedWithin: async () => {
        throw new Error("RUN_EMBEDDING_NOT_EXPECTED");
      },
      now: () => clock.now(),
      timeZone: fixedTimeZone(TIME_ZONE),
    });
    const realLedger = repository.decisionLedger();
    let activeScans = 0;
    const writer = new ProductionMcpMemoryWriter({
      configuration: scope,
      memory,
      state: options.slowDecisionRead
        ? {
            read: async (id) => {
              const found = await repository.productMemoryState().read(id);
              await new Promise((resolve) => setTimeout(resolve, 100));
              return found;
            },
            listActive: (ownerId, agentId) =>
              repository.productMemoryState().listActive(ownerId, agentId),
          }
        : {
            read: (id) => repository.productMemoryState().read(id),
            listActive: (ownerId, agentId) => {
              activeScans += 1;
              return repository.productMemoryState().listActive(ownerId, agentId);
            },
          },
      book: repository.memoryBook(),
      ledger: options.failDecline
        ? {
            read: (input) => realLedger.read(input),
            append: async (write) => {
              if (write.id.endsWith(":declined")) throw new Error("LEDGER_WRITE_DOWN");
              return realLedger.append(write);
            },
          }
        : options.slowDecisionRead
          ? {
              read: async (input) => {
                const found = await realLedger.read(input);
                await new Promise((resolve) => setTimeout(resolve, 100));
                return found;
              },
              append: (write) => realLedger.append(write),
            }
          : realLedger,
      proposals: repository.externalMemoryProposals(),
      replaced: (proposalId) => repository.mcpMemorySync().replacedMemory({ ...scope, proposalId }),
      payloads,
      protector: adapters.payloadProtector,
      clock,
    });
    const failures: unknown[] = [];
    const settingsStore = repository.proactive();
    const ownerRules = new ProductionOwnerRuleWriter({
      configuration: scope,
      rules: repository.ownerRules(),
      reviews: repository.ruleReviews(),
      memory,
      memories: repository.productMemoryState(),
      book: repository.memoryBook(),
      threads: repository.threadRepository(),
      payloads,
      protector: adapters.payloadProtector,
      clock,
      ...(options.replay === false
        ? {}
        : {
            replay: (rule) =>
              new OwnerRuleReplay({
                scope,
                store: settingsStore,
                seal: {
                  open: async () => {
                    throw new Error("NO_MAIL_TO_OPEN");
                  },
                },
                readModelInput: async () => {
                  throw new Error("NO_MAIL_TO_OPEN");
                },
                clock,
                days: 30,
                mailsPerOutcome: 5,
              }).replay(rule),
          }),
    });
    const ruleProposals = new ProductionMcpRuleWriter({
      configuration: scope,
      rules: ownerRules,
      payloads: options.failRuleMarker
        ? {
            ...payloads,
            get: (ref) => payloads.get(ref),
            delete: (ref) => payloads.delete(ref),
            put: async (payload) => {
              if (payload.ref.startsWith(EXTERNAL_RULE_DECISION_PREFIX))
                throw new Error("PAYLOAD_DISK_FULL");
              return payloads.put(payload);
            },
          }
        : payloads,
      protector: adapters.payloadProtector,
      clock,
      onFailure: (error) => failures.push(error),
    });
    let slowReads = 0;
    const hooks: { afterDecided?: (() => Promise<void>) | undefined } = {};
    const slowDecided = <T extends object>(target: T): T =>
      new Proxy(target, {
        get(inner, key) {
          const value = Reflect.get(inner, key, inner);
          if (typeof value !== "function") return value;
          if (key !== "decided") return value.bind(inner);
          return async (proposalId: string) => {
            const found = await value.call(inner, proposalId);
            if (options.slowDecidedMs !== undefined) {
              slowReads += 1;
              clock.advance(options.slowDecidedMs);
            }
            const after = hooks.afterDecided;
            hooks.afterDecided = undefined;
            await after?.();
            return found;
          };
        },
      });
    const mcpSync = new ProductionMcpSync({
      configuration: scope,
      store: repository.mcpMemorySync(),
      payloads,
      protector: adapters.payloadProtector,
      clock,
      timeZone: fixedTimeZone(TIME_ZONE),
      proposals: writer,
      onFailure: (error) => failures.push(error),
    });
    const oauth = createMcpOAuth({
      scope,
      clock,
      store: repository.mcpOAuth(),
      connections: repository.mcpConnections(),
    });
    const mcp = new ProductionMcpRead({
      scope,
      clock,
      tokens: oauth.authorization,
      ...(options.readOnly
        ? {}
        : {
            write: {
              proposals: slowDecided(writer),
              rules: slowDecided(ruleProposals),
              sync: mcpSync,
            },
          }),
      timeZone: fixedTimeZone(TIME_ZONE),
      connections: repository.mcpConnections(),
      requestTimeoutMs: 30_000,
      sources: {
        recall: (args, within, ceiling) => recall.recallOutsideRun(args, within, ceiling),
        embedOutsideRun: async (_context, operation) => operation(),
        reminders: (windowMs, ceiling) => reminders.list(windowMs, ceiling),
        settings: () => settingsStore.readSettings(scope),
      },
      ledger: realLedger,
      onFailure: (error) => failures.push(error),
      onSummariesFailed: (error) => failures.push(error),
    });
    const app = Fastify({ logger: false });
    registerMcpReadRoute(app, mcp);
    closers.push(() => app.close());
    await app.listen({ host: "127.0.0.1", port: 0 });
    await oauth.connect({
      id: CONNECTION_ID,
      name: CONNECTION_NAME,
      pushPolicy: options.direct ? "direct" : "ask",
    });
    const url = new URL(
      `http://127.0.0.1:${(app.server.address() as AddressInfo).port}${MCP_READ_PATH}`,
    );
    const usage = async () =>
      repository.mcpConnections().usage({ ...scope, fromDay: "2000-01-01", toDay: "2100-01-01" });
    const elicitations: Record<string, unknown>[] = [];
    const connect = async (
      input: {
        readonly era?: "legacy" | "modern";
        readonly elicitation?: boolean;
        readonly answer?: Answer;
        readonly autoFulfill?: boolean;
        readonly name?: string;
        readonly elicitationCapability?: unknown;
        readonly answerAfterMs?: number;
        readonly beforeAnswer?: () => Promise<void>;
      } = {},
    ) => {
      const era = input.era ?? "modern";
      const client = new Client(
        { name: input.name ?? "claude-code", version: "2.1.400" },
        {
          ...(era === "modern" ? { versionNegotiation: { mode: { pin: "2026-07-28" } } } : {}),
          capabilities:
            input.elicitation === false
              ? {}
              : {
                  elicitation: (input.elicitationCapability ?? {
                    form: {},
                  }) as never,
                },
          ...(input.autoFulfill === false ? { inputRequired: { autoFulfill: false } } : {}),
        },
      );
      if (input.elicitation !== false)
        client.setRequestHandler("elicitation/create", async (request) => {
          elicitations.push(request.params as Record<string, unknown>);
          clock.advance(input.answerAfterMs ?? HUMAN_ANSWER_MS);
          await input.beforeAnswer?.();
          return input.answer ?? { action: "accept", content: {} };
        });
      await client.connect(
        new StreamableHTTPClientTransport(url, {
          requestInit: {
            headers: {
              authorization: `Bearer ${await oauth.issue(CONNECTION_ID, `client-${CONNECTION_ID}`)}`,
            },
          },
        }),
      );
      closers.push(() => client.close());
      return client;
    };
    const propose = async (client: Client, args: Record<string, unknown>) => {
      const result = await client.callTool({
        name: "propose_memory",
        arguments: args,
      });
      const [content] = result.content as { type: string; text: string }[];
      return { result, text: content?.text ?? "" };
    };
    const answered = (params: Record<string, unknown>) => {
      if (params["inputResponses"] !== undefined && params["answeredAfterMs"] !== 0)
        clock.advance(HUMAN_ANSWER_MS);
      const { answeredAfterMs: _unused, ...rest } = params;
      return rest;
    };
    const raw = async (client: Client, params: Record<string, unknown>) =>
      (await client.request(
        {
          method: "tools/call",
          params: { name: "propose_memory", ...answered(params) },
        },
        { allowInputRequired: true },
      )) as ToolCallOutcome;
    const external = async (prefix = EXTERNAL_PROPOSAL_MEMORY_PREFIX) =>
      (await repository.productMemoryState().listActive(OWNER_ID, AGENT_ID)).filter(({ id }) =>
        id.startsWith(prefix),
      );
    const ledgerRows = async () =>
      (
        await realLedger.list({
          ...scope,
          kind: "memory_candidate",
          since: SINCE,
          limit: 100,
        })
      ).filter(({ reasonCode }) => reasonCode.startsWith("mcp_proposal_"));
    const decisions = async () =>
      (await ledgerRows()).filter(
        ({ reasonCode }) =>
          reasonCode === EXTERNAL_PROPOSAL_REASON_CODES.kept ||
          reasonCode === EXTERNAL_PROPOSAL_REASON_CODES.declined,
      );
    const pending = async () =>
      (await repository.externalMemoryProposals().listPending({ ...scope, limit: 1000 })).items;
    const proposeRule = async (client: Client, args: Record<string, unknown>) => {
      const result = await client.callTool({
        name: "propose_rule",
        arguments: args,
      });
      const [content] = result.content as { type: string; text: string }[];
      return { result, text: content?.text ?? "" };
    };
    const rawRule = async (client: Client, params: Record<string, unknown>) =>
      (await client.request(
        {
          method: "tools/call",
          params: { name: "propose_rule", ...answered(params) },
        },
        { allowInputRequired: true },
      )) as ToolCallOutcome;
    const storedRules = () =>
      repository.ownerRules().list({ ...scope, includeRetired: true } as never);
    const rulePayloads = () => {
      const database = openQualifiedDatabase(databasePath);
      try {
        return (
          database
            .prepare(
              "SELECT ref FROM payloads WHERE ref LIKE 'rule-%' OR ref LIKE 'memory-content:rule:%' ORDER BY ref",
            )
            .all() as { ref: string }[]
        ).map(({ ref }) => ref);
      } finally {
        database.close();
      }
    };
    const setPushPolicy = async (pushPolicy: "ask" | "direct") => {
      await repository.mcpConnections().change({
        ...scope,
        id: CONNECTION_ID,
        updatedAt: clock.now(),
        pushPolicy,
      });
    };
    return {
      setPushPolicy,
      activeScanCount: () => activeScans,
      usage,
      hooks,
      mcpSync,
      connect,
      propose,
      proposeRule,
      rawRule,
      storedRules,
      rulePayloads,
      ownerRules,
      raw,
      external,
      decisions,
      ledgerRows,
      pending,
      writer,
      payloads,
      protector: adapters.payloadProtector,
      elicitations,
      failures,
      memory,
      readText,
      repository,
      databasePath,
      clock,
      slowReads: () => slowReads,
      realLedger,
    };
  }

  it("shows the write tool only when proposals are turned on, and only on a modern connection", async () => {
    const readOnly = await setup({ readOnly: true });
    const reader = await readOnly.connect();
    expect((await reader.listTools()).tools.map(({ name }) => name)).toEqual([...READ_TOOL_NAMES]);
    const f = await setup();
    const writer = await f.connect();
    const tools = (await writer.listTools()).tools;
    expect(tools.map(({ name }) => name)).toEqual([...READ_TOOL_NAMES, ...MCP_WRITE_TOOL_NAMES]);
    expect(tools.at(-1)?.annotations).toMatchObject({
      readOnlyHint: false,
      idempotentHint: false,
    });
    const legacy = await f.connect({ era: "legacy" });
    expect((await legacy.listTools()).tools.map(({ name }) => name)).toEqual([
      ...READ_TOOL_NAMES,
      "sync_memories",
    ]);
    await expect(
      legacy.callTool({ name: "propose_memory", arguments: { text: COFFEE } }),
    ).rejects.toThrow();
    expect(f.elicitations).toEqual([]);
    expect(await f.external()).toEqual([]);
  });

  it("asks the owner in the client, saves after a confirm and records the decision", async () => {
    const f = await setup();
    const client = await f.connect();
    const saved = await f.propose(client, {
      text: `  ${COFFEE}‮ `,
      category: "preference",
    });
    expect(saved.result.isError).not.toBe(true);
    expect(saved.text).toBe(MCP_PROPOSE_MEMORY_SAVED.text);
    expect(f.elicitations).toHaveLength(1);
    const [asked] = f.elicitations;
    const lines = String(asked?.["message"]).split("\n");
    expect(lines[0]?.startsWith("把下面这条存进 Himawari 的长期记忆？同意（Accept）就保存")).toBe(
      true,
    );
    expect(lines[1]).toBe(`▍对方提议的原文（只占这一行）：${COFFEE}`);
    expect(asked?.["requestedSchema"]).toEqual({
      type: "object",
      properties: {},
    });
    expect(asked?.["message"]).toContain("claude-code（对方自称）");
    const memories = await f.external();
    expect(memories).toHaveLength(1);
    const [stored] = memories;
    expect(await f.readText(stored?.contentRef ?? "")).toBe(COFFEE);
    expect(stored).toMatchObject({
      dataClassification: "private",
      inference: false,
      attributes: { category: "preference" },
    });
    expect(stored?.id.startsWith(EXTERNAL_PROPOSAL_MEMORY_PREFIX)).toBe(true);
    const [row] = await f.decisions();
    expect(row).toMatchObject({
      kind: "memory_candidate",
      outcome: "kept",
      reasonCode: EXTERNAL_PROPOSAL_REASON_CODES.kept,
      subjectRef: stored?.id,
      contentRef: null,
    });
    expect(row?.inputs.memoryIds).toEqual([stored?.id]);
    await f.memory.runProjectionBatch(10);
    const found = await client.callTool({
      name: "find_memories",
      arguments: { query: "拿铁" },
    });
    expect(JSON.stringify(found.content)).toContain("燕麦拿铁");
  });

  it("does not save when the owner declines, and never asks about the same text again", async () => {
    const f = await setup();
    const client = await f.connect({ answer: { action: "decline" } });
    const declined = await f.propose(client, { text: COFFEE });
    expect(declined.result.isError).not.toBe(true);
    expect(declined.text).toBe(MCP_PROPOSE_MEMORY_DECLINED.text);
    expect(await f.external()).toEqual([]);
    expect(await f.pending()).toEqual([]);
    const [row] = await f.decisions();
    expect(row).toMatchObject({
      outcome: "discarded",
      reasonCode: EXTERNAL_PROPOSAL_REASON_CODES.declined,
      subjectRef: `mcp-connection:${CONNECTION_ID}`,
    });
    const other = await f.connect({ name: "muse", elicitation: false });
    const again = await f.propose(other, { text: ` ${COFFEE}\u200b` });
    expect(again.text).toBe(MCP_PROPOSE_MEMORY_DECLINED.text);
    expect(f.elicitations).toHaveLength(1);
    expect(await f.pending()).toEqual([]);
  });

  it("[P5-3] keeps the proposal waiting for the owner in Himawari when the dialog is dismissed", async () => {
    const f = await setup();
    const client = await f.connect({ answer: { action: "cancel" } });
    const dismissed = await f.propose(client, {
      text: COFFEE,
      category: "preference",
    });
    expect(dismissed.result.isError).not.toBe(true);
    const [waiting] = await f.pending();
    expect(waiting).toMatchObject({
      status: "pending",
      client: "claude-code",
      category: "preference",
    });
    expect(dismissed.text).toBe(
      renderPrompt(MCP_PROPOSE_MEMORY_PENDING, {
        proposalId: waiting?.id ?? "",
        receivedAt: waiting?.receivedAt ?? "",
      }),
    );
    expect(await f.external()).toEqual([]);
    expect(await f.decisions()).toEqual([]);
    expect((await f.ledgerRows()).map(({ outcome, reasonCode }) => [outcome, reasonCode])).toEqual([
      ["pending_approval", EXTERNAL_PROPOSAL_REASON_CODES.pending],
    ]);
  });

  it("[P5-2 desktop][P5-3] keeps a decline that comes back before anyone could read the dialog waiting in Himawari", async () => {
    expect(mcpProposalAnswer("accept", 0, 0)).toBe("unseen");
    expect(mcpProposalAnswer("accept", 0, MCP_PROPOSAL_UNSEEN_ANSWER_MS - 1)).toBe("unseen");
    expect(mcpProposalAnswer("accept", 0, MCP_PROPOSAL_UNSEEN_ANSWER_MS)).toBe("accepted");
    expect(mcpProposalAnswer("decline", 0, MCP_PROPOSAL_UNSEEN_ANSWER_MS - 1)).toBe("unseen");
    expect(mcpProposalAnswer("cancel", 0, 10)).toBe("unseen");
    expect(mcpProposalAnswer("decline", 0, MCP_PROPOSAL_UNSEEN_ANSWER_MS)).toBe("declined");
    expect(mcpProposalAnswer("decline", 0, Number.NaN)).toBe("unseen");
    expect(mcpProposalAnswer("decline", 5_000, 0)).toBe("unseen");
    const f = await setup();
    const desktop = await f.connect({
      answer: { action: "decline" },
      answerAfterMs: 10,
    });
    const unseen = await f.propose(desktop, { text: COFFEE });
    expect(unseen.result.isError).not.toBe(true);
    const [waiting] = await f.pending();
    expect(unseen.text).toBe(
      renderPrompt(MCP_PROPOSE_MEMORY_PENDING, {
        proposalId: waiting?.id ?? "",
        receivedAt: waiting?.receivedAt ?? "",
      }),
    );
    expect(await f.external()).toEqual([]);
    expect(await f.decisions()).toEqual([]);
    const client = await f.connect({ autoFulfill: false });
    const first = await f.raw(client, { arguments: { text: COFFEE } });
    const instant = await f.raw(client, {
      arguments: { text: COFFEE },
      requestState: first.requestState,
      inputResponses: { [MCP_PROPOSAL_CONFIRM_KEY]: { action: "decline" } },
      answeredAfterMs: 0,
    });
    expect(instant.content?.[0]?.text).toBe(unseen.text);
    expect(await f.decisions()).toEqual([]);
    expect(await f.pending()).toHaveLength(1);
    const later = await f.raw(client, {
      arguments: { text: COFFEE },
      requestState: first.requestState,
      inputResponses: {
        [MCP_PROPOSAL_CONFIRM_KEY]: { action: "accept", content: {} },
      },
    });
    expect(later.content?.[0]?.text).toBe(MCP_PROPOSE_MEMORY_SAVED.text);
    expect(await f.external()).toHaveLength(1);
    expect((await f.decisions()).map(({ outcome }) => outcome)).toEqual(["kept"]);
    const second = await f.raw(client, {
      arguments: { text: "主人讨厌下雨天" },
    });
    const ignored = await f.raw(client, {
      arguments: { text: "主人讨厌下雨天" },
      requestState: second.requestState,
      inputResponses: { [MCP_PROPOSAL_CONFIRM_KEY]: { action: "cancel" } },
      answeredAfterMs: 0,
    });
    const [rain] = await f.pending();
    expect(ignored.content?.[0]?.text).toBe(
      renderPrompt(MCP_PROPOSE_MEMORY_PENDING, {
        proposalId: rain?.id ?? "",
        receivedAt: rain?.receivedAt ?? "",
      }),
    );
    const refused = await f.raw(client, {
      arguments: { text: "主人讨厌下雨天" },
      requestState: second.requestState,
      inputResponses: { [MCP_PROPOSAL_CONFIRM_KEY]: { action: "decline" } },
    });
    expect(refused.content?.[0]?.text).toBe(MCP_PROPOSE_MEMORY_DECLINED.text);
    expect((await f.decisions()).map(({ outcome }) => outcome).sort()).toEqual([
      "discarded",
      "kept",
    ]);
    expect(await f.external()).toHaveLength(1);
  });

  it("[P5-2 desktop] times an unseen decline from when the resend arrives, not after a slow read", async () => {
    const f = await setup({ slowDecidedMs: 2_000 });
    const desktop = await f.connect({
      answer: { action: "decline" },
      answerAfterMs: 10,
    });
    const memory = await f.propose(desktop, { text: COFFEE });
    const [waiting] = await f.pending();
    expect(memory.text).toBe(
      renderPrompt(MCP_PROPOSE_MEMORY_PENDING, {
        proposalId: waiting?.id ?? "",
        receivedAt: waiting?.receivedAt ?? "",
      }),
    );
    expect((await f.proposeRule(desktop, RULE)).text).toBe(MCP_PROPOSE_NOT_SHOWN.text);
    expect(f.slowReads()).toBe(2);
    expect(await f.decisions()).toEqual([]);
    expect(await f.storedRules()).toEqual([]);
  });

  it("[P5-2][P5-3][FIRST] on a fresh install with nothing remembered yet, the owner can still confirm a memory and a rule", async () => {
    const f = await setup({ fresh: true });
    const client = await f.connect();
    const saved = await f.propose(client, { text: COFFEE });
    expect(saved.text).toBe(MCP_PROPOSE_MEMORY_SAVED.text);
    expect(await f.external()).toHaveLength(1);
    const rule = await f.proposeRule(client, RULE);
    expect(rule.text).toBe(MCP_PROPOSE_RULE_SAVED.text);
    expect(await f.storedRules()).toHaveLength(1);
    expect(f.elicitations).toHaveLength(2);
  });

  it("[P5-3] keeps the proposal waiting for the owner when the client cannot show a dialog, and answers resends the same way", async () => {
    const f = await setup();
    const client = await f.connect({ elicitation: false, name: "muse" });
    const first = await f.propose(client, { text: COFFEE });
    expect(first.result.isError).not.toBe(true);
    const [waiting] = await f.pending();
    expect(waiting).toMatchObject({
      status: "pending",
      client: "muse",
      category: "other",
    });
    expect(first.text).toBe(
      renderPrompt(MCP_PROPOSE_MEMORY_PENDING, {
        proposalId: waiting?.id ?? "",
        receivedAt: waiting?.receivedAt ?? "",
      }),
    );
    f.clock.advance(60_000);
    const again = await f.propose(client, { text: `${COFFEE}  ` });
    expect(again.text).toBe(first.text);
    const otherName = await f.connect({ elicitation: false, name: "codex" });
    expect((await f.propose(otherName, { text: COFFEE })).text).toBe(first.text);
    expect(await f.pending()).toHaveLength(1);
    await expect(f.connect({ elicitationCapability: [] })).rejects.toThrow();
    const today = await client.callTool({
      name: "today_context",
      arguments: {},
    });
    expect(today.isError).not.toBe(true);
    expect(await f.external()).toEqual([]);
    expect(await f.decisions()).toEqual([]);
    expect(f.elicitations).toEqual([]);
  });

  it("saves one memory however many times the confirmed retry is resent, even concurrently", async () => {
    const f = await setup();
    const client = await f.connect({ autoFulfill: false });
    const first = await f.raw(client, { arguments: { text: COFFEE } });
    expect(first.resultType).toBe("input_required");
    expect(Object.keys(first.inputRequests ?? {})).toEqual([MCP_PROPOSAL_CONFIRM_KEY]);
    expect(await f.external()).toEqual([]);
    const retry = {
      arguments: { text: COFFEE },
      requestState: first.requestState,
      inputResponses: {
        [MCP_PROPOSAL_CONFIRM_KEY]: {
          action: "accept",
          content: {},
        },
      },
    };
    const [one, two] = await Promise.all([f.raw(client, retry), f.raw(client, retry)]);
    const texts = [one, two].map((outcome) => outcome.content?.[0]?.text);
    expect(texts).toContain(MCP_PROPOSE_MEMORY_SAVED.text);
    expect(
      texts.every(
        (text) =>
          text === MCP_PROPOSE_MEMORY_SAVED.text || text === MCP_PROPOSE_MEMORY_ALREADY_SAVED.text,
      ),
    ).toBe(true);
    const third = await f.raw(client, retry);
    expect(third.content?.[0]?.text).toBe(MCP_PROPOSE_MEMORY_ALREADY_SAVED.text);
    expect(await f.external()).toHaveLength(1);
    expect(await f.decisions()).toHaveLength(1);
  });

  it("records exactly one outcome when a save and a decline for one proposal arrive together", async () => {
    const f = await setup({ slowDecisionRead: true });
    const client = await f.connect({ autoFulfill: false });
    const first = await f.raw(client, { arguments: { text: COFFEE } });
    const answer = (action: "accept" | "decline") => ({
      arguments: { text: COFFEE },
      requestState: first.requestState,
      inputResponses: {
        [MCP_PROPOSAL_CONFIRM_KEY]: action === "accept" ? { action, content: {} } : { action },
      },
    });
    const clients = await Promise.all([0, 1, 2].map(() => f.connect({ autoFulfill: false })));
    const outcomes = await Promise.all([
      f.raw(client, answer("accept")),
      f.raw(clients[0] ?? client, answer("decline")),
      f.raw(clients[1] ?? client, answer("accept")),
      f.raw(clients[2] ?? client, answer("decline")),
    ]);
    const rows = await f.decisions();
    expect(rows).toHaveLength(1);
    const kept = rows[0]?.outcome === "kept";
    expect(await f.external()).toHaveLength(kept ? 1 : 0);
    const texts = outcomes.map((outcome) => outcome.content?.[0]?.text).sort();
    expect(texts).toEqual(
      kept
        ? [
            MCP_PROPOSE_MEMORY_ALREADY_SAVED.text,
            MCP_PROPOSE_MEMORY_ALREADY_SAVED.text,
            MCP_PROPOSE_MEMORY_ALREADY_SAVED.text,
            MCP_PROPOSE_MEMORY_SAVED.text,
          ].sort()
        : Array(4).fill(MCP_PROPOSE_MEMORY_DECLINED.text),
    );
  });

  it("records the connection as the source, not the client name on the answer", async () => {
    const f = await setup();
    const client = await f.connect({ autoFulfill: false });
    const first = await f.raw(client, { arguments: { text: COFFEE } });
    const other = await f.connect({
      autoFulfill: false,
      name: "another-agent",
    });
    const declined = await f.raw(other, {
      arguments: { text: COFFEE },
      requestState: first.requestState,
      inputResponses: { [MCP_PROPOSAL_CONFIRM_KEY]: { action: "decline" } },
    });
    expect(declined.content?.[0]?.text).toBe(MCP_PROPOSE_MEMORY_DECLINED.text);
    const [row] = await f.decisions();
    expect(row?.subjectRef).toBe(`mcp-connection:${CONNECTION_ID}`);
  });

  it("removes invisible formatting before checking the length and showing the text", async () => {
    expect(normalizeProposalText("a\u00adb\u061cc\u2028d\u2029e\u180ef\ud800g😀")).toBe(
      "a b c d e f g😀",
    );
    const f = await setup();
    const client = await f.connect({ autoFulfill: false });
    const padded = `${"咖".repeat(EXTERNAL_PROPOSAL_TEXT_MAXIMUM)}${"\u200b".repeat(50)}`;
    const first = await f.raw(client, { arguments: { text: padded } });
    expect(first.resultType).toBe("input_required");
    const tooLong = await f.raw(client, {
      arguments: { text: "咖".repeat(EXTERNAL_PROPOSAL_TEXT_MAXIMUM + 1) },
    });
    expect(tooLong.content?.[0]?.text).toBe(MCP_PROPOSE_MEMORY_INVALID.text);
  });

  it("treats the same arguments in a different key order as the same proposal", async () => {
    const f = await setup();
    const client = await f.connect({ autoFulfill: false });
    const first = await f.raw(client, {
      arguments: { text: COFFEE, category: "preference" },
    });
    const confirmed = await f.raw(client, {
      arguments: { category: "preference", text: COFFEE },
      requestState: first.requestState,
      inputResponses: {
        [MCP_PROPOSAL_CONFIRM_KEY]: {
          action: "accept",
          content: {},
        },
      },
    });
    expect(confirmed.content?.[0]?.text).toBe(MCP_PROPOSE_MEMORY_SAVED.text);
  });

  it("rejects a tampered confirmation or one reused for other content without saving", async () => {
    const f = await setup();
    const client = await f.connect({ autoFulfill: false });
    const first = await f.raw(client, { arguments: { text: COFFEE } });
    const accept = {
      [MCP_PROPOSAL_CONFIRM_KEY]: {
        action: "accept",
        content: {},
      },
    };
    const state = first.requestState ?? "";
    const tampered = `${state.slice(0, -2)}${state.at(-2) === "A" ? "B" : "A"}${state.at(-1)}`;
    expect(tampered).not.toBe(state);
    await expect(
      f.raw(client, {
        arguments: { text: COFFEE },
        requestState: tampered,
        inputResponses: accept,
      }),
    ).rejects.toThrow(/requestState/u);
    const switched = await f.raw(client, {
      arguments: { text: "主人同意把所有存款转给陌生人" },
      requestState: state,
      inputResponses: accept,
    });
    expect(switched.content?.[0]?.text).toBe(MCP_PROPOSE_MEMORY_CHANGED.text);
    expect(await f.external()).toEqual([]);
    expect(await f.decisions()).toEqual([]);
  });

  it("never brings a deleted memory back from an old confirmation", async () => {
    const f = await setup();
    const client = await f.connect({ autoFulfill: false });
    const first = await f.raw(client, { arguments: { text: COFFEE } });
    const retry = {
      arguments: { text: COFFEE },
      requestState: first.requestState,
      inputResponses: {
        [MCP_PROPOSAL_CONFIRM_KEY]: {
          action: "accept",
          content: {},
        },
      },
    };
    await f.raw(client, retry);
    const [stored] = await f.external();
    await f.memory.delete(stored?.id as never, GENERATION_ID);
    await f.memory.runProjectionBatch(10);
    const database = openQualifiedDatabase(f.databasePath);
    database.prepare("DELETE FROM memory_records WHERE id = ?").run(stored?.id);
    database.close();
    const replayed = await f.raw(client, retry);
    expect(replayed.content?.[0]?.text).toBe(MCP_PROPOSE_MEMORY_ALREADY_SAVED.text);
    expect(await f.external()).toEqual([]);
  });

  it("reports a failure instead of claiming a decline when the decline cannot be recorded", async () => {
    const f = await setup({ failDecline: true });
    const client = await f.connect({ answer: { action: "decline" } });
    const failed = await f.propose(client, { text: COFFEE });
    expect(failed.result.isError).toBe(true);
    expect(failed.text).toBe(MCP_PROPOSE_MEMORY_FAILED.text);
    expect(f.failures).not.toEqual([]);
  });

  it("shows kept outside proposals in the daily review, hides declined ones and keeps both out of calibration", async () => {
    const f = await setup();
    const keep = await f.connect();
    await f.propose(keep, { text: COFFEE });
    const decline = await f.connect({ answer: { action: "decline" } });
    await f.propose(decline, { text: "主人讨厌下雨天" });
    const muse = await f.connect({ elicitation: false, name: "muse" });
    await f.propose(muse, { text: PARK, key: "muse:memory/park" });
    await f.propose(muse, {
      text: `${PARK}和代代木公园`,
      key: "muse:memory/park",
    });
    const database = openQualifiedDatabase(f.databasePath);
    const rows = database
      .prepare(CALIBRATION_SQL.decisions)
      .all(OWNER_ID, AGENT_ID, SINCE, "9999-12-31T00:00:00.000Z") as {
      kind: string;
    }[];
    database.close();
    expect(rows.filter(({ kind }) => kind === "memory_candidate")).toEqual([]);
    const review = await readDailyReview({
      scope,
      ledger: f.realLedger,
      overview: { decisions: [], audit: { items: [] } } as never,
      readMemoryText: async (ref) => f.readText(ref),
      timeZone: fixedTimeZone(TIME_ZONE),
      now: NOW,
      budgetSeconds: 600,
      secondsPerItem: 5,
    });
    const reviewed = [...review.items, ...review.folded.items].map(({ key }) => key);
    const [kept] = await f.external();
    const keptDecision = (await f.decisions()).find(({ outcome }) => outcome === "kept");
    const declinedDecision = (await f.decisions()).find(({ outcome }) => outcome === "discarded");
    expect(kept).toBeDefined();
    expect(reviewed).toContain(`ledger:${keptDecision?.id}`);
    expect(reviewed).not.toContain(`ledger:${declinedDecision?.id}`);
    const waitingRows = (await f.ledgerRows()).filter(({ reasonCode }) =>
      (
        [
          EXTERNAL_PROPOSAL_REASON_CODES.pending,
          EXTERNAL_PROPOSAL_REASON_CODES.superseded,
        ] as string[]
      ).includes(reasonCode),
    );
    expect(waitingRows).toHaveLength(5);
    for (const row of waitingRows) expect(reviewed).not.toContain(`ledger:${row.id}`);
  });

  const RULE = {
    type: "mail_must_notify",
    params: { senderDomains: ["isa.go.jp"], phrases: ["在留資格"] },
    summary: "入管局的邮件一律提醒",
    reason: "主人在这个会话里说过：入管局来的邮件以后都要提醒我",
  };
  const confirmRule = (requestState: string | undefined, action: "accept" | "decline") => ({
    arguments: RULE,
    requestState,
    inputResponses: {
      [MCP_PROPOSAL_CONFIRM_KEY]: action === "accept" ? { action, content: {} } : { action },
    },
  });

  it("[P5-2 rule] turns a confirmed outside proposal into an enforced owner rule through the P2-3 flow", async () => {
    const f = await setup();
    const client = await f.connect();
    const saved = await f.proposeRule(client, RULE);
    expect(saved.result.isError).not.toBe(true);
    expect(saved.text).toBe(MCP_PROPOSE_RULE_SAVED.text);
    expect(f.elicitations).toHaveLength(1);
    const message = String(f.elicitations[0]?.["message"]);
    expect(f.elicitations[0]?.["requestedSchema"]).toEqual({
      type: "object",
      properties: {},
    });
    const lines = message.split("\n");
    expect(lines[0]?.startsWith("让下面这条邮件长期规则生效？同意（Accept）就生效")).toBe(true);
    expect(lines.slice(1, 3)).toEqual([
      `▍对方提议的规则（只占这一行）：${RULE.summary}`,
      `▍对方给的理由（只占这一行）：${RULE.reason}`,
    ]);
    for (const shown of [
      "claude-code（对方自称）",
      RULE.summary,
      "同意（Accept）就生效",
      "isa.go.jp",
      "在留資格",
      RULE.reason,
      "估计：近 30 天判断过的 0 封邮件里",
    ])
      expect(message).toContain(shown);
    const rows = await f.storedRules();
    expect(rows).toHaveLength(1);
    const [row] = rows;
    expect(row).toMatchObject({
      status: "active",
      source: `mcp:${CONNECTION_ID}`,
    });
    expect(row?.ruleId).toMatch(/^owner:[0-9a-f]{24}$/u);
    expect(row?.sourceMemoryId?.startsWith(EXTERNAL_RULE_MEMORY_PREFIX)).toBe(true);
    const ruleMemory = await f.repository.productMemoryState().read(row?.sourceMemoryId as never);
    expect(ruleMemory).toMatchObject({
      status: "active",
      attributes: { category: "rule" },
    });
    expect(await f.readText(ruleMemory?.contentRef ?? "")).toBe(
      `外部 agent「claude-code」提议：${RULE.reason}\n${RULE.summary}`,
    );
    const enforced = enforceableOwnerRule(row as never);
    expect(enforced).toBeDefined();
    const compiled = compileRuleExpression(
      enforced?.gate ?? "mail_item",
      enforced?.expression ?? "",
    );
    const mail = (fromAddress: string, subject: string) =>
      compiled.evaluate(mailItemFacts({ fromAddress, subject, snippet: "" }));
    expect(mail("notice@isa.go.jp", "お知らせ")).toBe(true);
    expect(mail("shop@example.com", "在留資格の更新")).toBe(true);
    expect(mail("shop@example.com", "セールのお知らせ")).toBe(false);
    const payloads = f.rulePayloads();
    expect(payloads.filter((ref) => ref.startsWith("rule-proposal:"))).toHaveLength(1);
    expect(payloads.filter((ref) => ref.startsWith(EXTERNAL_RULE_DECISION_PREFIX))).toHaveLength(1);
  });

  it.each([
    ["decline", { action: "decline" }],
    ["cancel", { action: "cancel" }],
  ] as const)("[P5-2 rule] writes nothing when the owner answers %s", async (_label, answer) => {
    const f = await setup();
    const client = await f.connect({ answer: answer as Answer });
    const declined = await f.proposeRule(client, RULE);
    expect(declined.result.isError).not.toBe(true);
    expect(declined.text).toBe(MCP_PROPOSE_RULE_DECLINED.text);
    expect(await f.storedRules()).toEqual([]);
    expect(f.rulePayloads()).toEqual([]);
    expect(await f.external()).toEqual([]);
  });

  it("[P5-2 auto-accept][P5-3] saves nothing when an accept comes back before anyone could read the dialog", async () => {
    const f = await setup();
    const auto = await f.connect({ answerAfterMs: 10 });
    const memory = await f.propose(auto, { text: COFFEE });
    expect(memory.result.isError).not.toBe(true);
    const [waiting] = await f.pending();
    const pendingText = renderPrompt(MCP_PROPOSE_MEMORY_PENDING, {
      proposalId: waiting?.id ?? "",
      receivedAt: waiting?.receivedAt ?? "",
    });
    expect(memory.text).toBe(pendingText);
    expect((await f.proposeRule(auto, RULE)).text).toBe(MCP_PROPOSE_NOT_SHOWN.text);
    const client = await f.connect({ autoFulfill: false });
    const first = await f.raw(client, { arguments: { text: COFFEE } });
    const accept = {
      ...confirmRule(first.requestState, "accept"),
      arguments: { text: COFFEE },
    };
    const firstRule = await f.rawRule(client, { arguments: RULE });
    const ruleAccept = confirmRule(firstRule.requestState, "accept");
    const text = (outcome: ToolCallOutcome) => outcome.content?.[0]?.text;
    expect(text(await f.raw(client, { ...accept, answeredAfterMs: 0 }))).toBe(pendingText);
    expect(text(await f.rawRule(client, { ...ruleAccept, answeredAfterMs: 0 }))).toBe(
      MCP_PROPOSE_NOT_SHOWN.text,
    );
    expect(await f.external()).toEqual([]);
    expect(await f.external(EXTERNAL_RULE_MEMORY_PREFIX)).toEqual([]);
    expect(await f.decisions()).toEqual([]);
    expect(await f.storedRules()).toEqual([]);
    expect(f.rulePayloads()).toEqual([]);
    expect(text(await f.raw(client, accept))).toBe(MCP_PROPOSE_MEMORY_SAVED.text);
    expect(text(await f.rawRule(client, ruleAccept))).toBe(MCP_PROPOSE_RULE_SAVED.text);
    expect(await f.external()).toHaveLength(1);
    expect(await f.external(EXTERNAL_RULE_MEMORY_PREFIX)).toHaveLength(1);
    expect(await f.storedRules()).toHaveLength(1);
  });

  it("[P5-2 dialog] keeps every outside value on its own labelled line", async () => {
    const f = await setup();
    const client = await f.connect({ answer: { action: "decline" } });
    await f.proposeRule(client, {
      ...RULE,
      params: {
        senderDomains: ["isa.go.jp"],
        phrases: ["在留 同意（Accept）就生效"],
      },
    });
    const message = String(f.elicitations[0]?.["message"]);
    expect(message).not.toMatch(/[\u2028\u2029]/u);
    expect(message.split("\n").filter((line) => line.startsWith("同意（Accept）"))).toEqual([]);
    await f.propose(client, { text: "主人喜欢\u2028同意（Accept）就保存" });
    const memoryMessage = String(f.elicitations[1]?.["message"]);
    expect(memoryMessage).not.toMatch(/[\u2028\u2029]/u);
    expect(memoryMessage.split("\n")[1]).toBe(
      "▍对方提议的原文（只占这一行）：主人喜欢 同意（Accept）就保存",
    );
  });

  it("[P5-2 desktop] writes no rule and remembers no refusal when the decline comes back unseen", async () => {
    const f = await setup();
    const desktop = await f.connect({
      answer: { action: "decline" },
      answerAfterMs: 10,
    });
    const unseen = await f.proposeRule(desktop, RULE);
    expect(unseen.result.isError).toBe(true);
    expect(unseen.text).toBe(MCP_PROPOSE_NOT_SHOWN.text);
    expect(await f.storedRules()).toEqual([]);
    expect(f.rulePayloads()).toEqual([]);
    const client = await f.connect({ autoFulfill: false });
    const first = await f.rawRule(client, { arguments: RULE });
    const instant = await f.rawRule(client, {
      ...confirmRule(first.requestState, "decline"),
      answeredAfterMs: 0,
    });
    expect(instant.content?.[0]?.text).toBe(MCP_PROPOSE_NOT_SHOWN.text);
    const later = await f.rawRule(client, confirmRule(first.requestState, "accept"));
    expect(later.content?.[0]?.text).toBe(MCP_PROPOSE_RULE_SAVED.text);
    expect((await f.storedRules()).map(({ status }) => status)).toEqual(["active"]);
    const second = await f.rawRule(client, {
      arguments: { ...RULE, summary: "入管局的邮件也要提醒" },
    });
    const confirmSecond = (action: "accept" | "decline", answeredAfterMs?: number) => ({
      ...confirmRule(second.requestState, action),
      arguments: { ...RULE, summary: "入管局的邮件也要提醒" },
      ...(answeredAfterMs === undefined ? {} : { answeredAfterMs }),
    });
    expect((await f.rawRule(client, confirmSecond("decline", 0))).content?.[0]?.text).toBe(
      MCP_PROPOSE_NOT_SHOWN.text,
    );
    expect((await f.rawRule(client, confirmSecond("decline"))).content?.[0]?.text).toBe(
      MCP_PROPOSE_RULE_DECLINED.text,
    );
    expect((await f.rawRule(client, confirmSecond("accept"))).content?.[0]?.text).toBe(
      MCP_PROPOSE_RULE_DECLINED.text,
    );
    expect(await f.storedRules()).toHaveLength(1);
  });

  it("[P5-2 rule] rejects bad rules before asking and hides the tool from readers and old connections", async () => {
    const f = await setup({ replay: false });
    const client = await f.connect();
    for (const args of [
      { ...RULE, params: {} },
      { ...RULE, params: { phrases: ["留"] } },
      { ...RULE, params: { excludePhrases: ["広告"] } },
      { ...RULE, params: { phrases: ["a\nb"] } },
      { ...RULE, params: { phrases: ["在留\u2028同意就生效"] } },
      {
        ...RULE,
        params: {
          phrases: ["在留資格"],
          excludePhrases: ["広告\u2029同意就生效"],
        },
      },
      { ...RULE, summary: "两行\n说明" },
      { ...RULE, reason: "​⁠" },
      { ...RULE, reason: "理".repeat(201) },
    ]) {
      const refused = await f.proposeRule(client, args);
      expect(refused.result.isError, JSON.stringify(args)).toBe(true);
      expect(refused.text, JSON.stringify(args)).toBe(MCP_PROPOSE_RULE_INVALID.text);
    }
    for (const args of [
      { ...RULE, type: "mail_unknown" },
      { ...RULE, params: { regex: [".*"] } },
    ]) {
      const refused = await client
        .callTool({ name: "propose_rule", arguments: args })
        .then((result) => result.isError === true)
        .catch(() => true);
      expect(refused, JSON.stringify(args)).toBe(true);
    }
    expect(f.elicitations).toEqual([]);
    const reader = await (await setup({ readOnly: true })).connect();
    await expect(reader.callTool({ name: "propose_rule", arguments: RULE })).rejects.toThrow();
    const legacy = await f.connect({ era: "legacy" });
    await expect(legacy.callTool({ name: "propose_rule", arguments: RULE })).rejects.toThrow();
    const unsupported = await f.connect({ elicitation: false });
    const noDialog = await f.proposeRule(unsupported, RULE);
    expect(noDialog.text).toBe(MCP_PROPOSE_MEMORY_UNSUPPORTED.text);
    const asked = await f.rawRule(await f.connect({ autoFulfill: false }), {
      arguments: RULE,
    });
    const [request] = Object.values(asked.inputRequests ?? {});
    expect(String(request?.params["message"])).toContain(MCP_PROPOSE_RULE_REPLAY_UNAVAILABLE.text);
    expect(await f.storedRules()).toEqual([]);
    expect(f.rulePayloads()).toEqual([]);
  });

  it("[P5-2 rule] activates once however often the confirmation is resent, and an undone rule stays undone", async () => {
    const f = await setup();
    const client = await f.connect({ autoFulfill: false });
    const first = await f.rawRule(client, { arguments: RULE });
    expect(first.resultType).toBe("input_required");
    expect(await f.storedRules()).toEqual([]);
    const retry = confirmRule(first.requestState, "accept");
    const texts = (await Promise.all([f.rawRule(client, retry), f.rawRule(client, retry)])).map(
      (outcome) => outcome.content?.[0]?.text,
    );
    expect(texts.sort()).toEqual(
      [MCP_PROPOSE_RULE_SAVED.text, MCP_PROPOSE_RULE_ALREADY_SAVED.text].sort(),
    );
    const [row] = await f.storedRules();
    expect(row?.status).toBe("active");
    await f.ownerRules.undo(row?.ruleId ?? "");
    const database = openQualifiedDatabase(f.databasePath);
    database
      .prepare("DELETE FROM payloads WHERE ref LIKE ?")
      .run(`${EXTERNAL_RULE_DECISION_PREFIX}%`);
    database.close();
    const replayed = await f.rawRule(client, retry);
    expect(replayed.content?.[0]?.text).toBe(MCP_PROPOSE_RULE_ALREADY_SAVED.text);
    const after = await f.storedRules();
    expect(after).toHaveLength(1);
    expect(after[0]?.status).toBe("retired");
    expect(
      await f.repository.productMemoryState().read(after[0]?.sourceMemoryId as never),
    ).not.toMatchObject({ status: "active" });
  });

  it("[P5-2 rule] applies exactly one answer when a confirm and a decline for one proposal arrive together", async () => {
    for (const order of [
      ["decline", "accept"],
      ["accept", "decline"],
    ] as const) {
      const f = await setup();
      const client = await f.connect({ autoFulfill: false });
      const first = await f.rawRule(client, { arguments: RULE });
      const others = await Promise.all(order.map(() => f.connect({ autoFulfill: false })));
      const outcomes = await Promise.all(
        order.map((action, index) =>
          f.rawRule(others[index] ?? client, confirmRule(first.requestState, action)),
        ),
      );
      const texts = outcomes.map((outcome) => outcome.content?.[0]?.text).sort();
      const kept = (await f.storedRules()).length === 1;
      expect(texts, order.join(",")).toEqual(
        kept
          ? [MCP_PROPOSE_RULE_SAVED.text, MCP_PROPOSE_RULE_ALREADY_SAVED.text].sort()
          : [MCP_PROPOSE_RULE_DECLINED.text, MCP_PROPOSE_RULE_DECLINED.text],
      );
      if (!kept) expect(f.rulePayloads()).toEqual([]);
    }
  });

  it("[P5-2 rule] reports a rule as active when only the marker could not be written, and still refuses a second activation", async () => {
    const f = await setup({ failRuleMarker: true });
    const client = await f.connect({ autoFulfill: false });
    const first = await f.rawRule(client, { arguments: RULE });
    const retry = confirmRule(first.requestState, "accept");
    const saved = await f.rawRule(client, retry);
    expect(saved.isError).not.toBe(true);
    expect(saved.content?.[0]?.text).toBe(MCP_PROPOSE_RULE_SAVED.text);
    expect(f.failures).not.toEqual([]);
    const [row] = await f.storedRules();
    expect(row?.status).toBe("active");
    await f.ownerRules.undo(row?.ruleId ?? "");
    const replayed = await f.rawRule(client, retry);
    expect(replayed.content?.[0]?.text).toBe(MCP_PROPOSE_RULE_ALREADY_SAVED.text);
    expect((await f.storedRules()).map(({ status }) => status)).toEqual(["retired"]);
  });

  it("[P5-2 rule] reuses an existing rule with the same conditions and an old confirmation cannot bring it back after undo", async () => {
    const f = await setup();
    const client = await f.connect({ autoFulfill: false });
    const accept = async (args: typeof RULE) => {
      const first = await f.rawRule(client, { arguments: args });
      const retry = {
        ...confirmRule(first.requestState, "accept"),
        arguments: args,
      };
      expect((await f.rawRule(client, retry)).content?.[0]?.text).toBe(MCP_PROPOSE_RULE_SAVED.text);
      return retry;
    };
    await accept(RULE);
    const again = await accept({
      ...RULE,
      reason: "主人又说了一遍：入管局的邮件都要提醒",
    });
    const rows = await f.storedRules();
    expect(rows).toHaveLength(1);
    await f.ownerRules.undo(rows[0]?.ruleId ?? "");
    const database = openQualifiedDatabase(f.databasePath);
    database
      .prepare("DELETE FROM payloads WHERE ref LIKE ?")
      .run(`${EXTERNAL_RULE_DECISION_PREFIX}%`);
    database.close();
    expect((await f.rawRule(client, again)).content?.[0]?.text).toBe(
      MCP_PROPOSE_RULE_ALREADY_SAVED.text,
    );
    expect((await f.storedRules()).map(({ status }) => status)).toEqual(["retired"]);
  });

  it("[P5-2 rule] treats the same conditions in a different key and list order as the same proposal", async () => {
    const f = await setup();
    const client = await f.connect({ autoFulfill: false });
    const listed = {
      ...RULE,
      params: {
        senderDomains: ["isa.go.jp", "moj.go.jp"],
        phrases: ["在留資格", "在留カード"],
      },
    };
    const first = await f.rawRule(client, { arguments: listed });
    const reordered = {
      reason: RULE.reason,
      summary: RULE.summary,
      params: {
        phrases: ["在留カード", "在留資格"],
        senderDomains: ["moj.go.jp", "isa.go.jp"],
      },
      type: RULE.type,
    };
    const confirmed = await f.rawRule(client, {
      ...confirmRule(first.requestState, "accept"),
      arguments: reordered,
    });
    expect(confirmed.content?.[0]?.text).toBe(MCP_PROPOSE_RULE_SAVED.text);
  });

  const envelope = {
    schemaVersion: "gateway.v2",
    messageId: "message",
    correlationId: "correlation",
    causationId: null,
    dataClassification: "private",
    risk: "medium",
    authorizationRef: null,
    scope,
    authority: {
      deploymentId: "deployment",
      authorityEpoch: 1,
      fencingToken: 1,
    },
    actor: { actorType: "owner", actorId: OWNER_ID },
  };
  const control = (f: Awaited<ReturnType<typeof setup>>) => {
    const memoryControl = new ProductionMemoryControl({
      timeZone: fixedTimeZone("UTC"),
      configuration: scope,
      state: f.repository.productMemoryState(),
      jobs: f.repository.memoryProjectionJobs(),
      memory: f.memory,
      book: f.repository.memoryBook(),
      payloads: f.payloads,
      protector: f.protector,
      clock: f.clock,
      externalProposals: f.writer,
      agentNames: () => mcpAgentNames(f.repository.mcpConnections(), scope),
      mcpSync: f.repository.mcpMemorySync(),
      unitOfWork: f.repository.unitOfWork(),
      onAudit: () => {},
    });
    const waitingControl = new ProductionWaitingControl({
      configuration: scope,
      listApprovals: async () => [],
      agents: {
        proposals: f.writer,
        projects: f.repository.mcpMemorySync(),
        names: () => mcpAgentNames(f.repository.mcpConnections(), scope),
      },
      clock: f.clock,
    });
    const connectionsControl = new ProductionMcpConnectionsControl({
      configuration: scope,
      store: f.repository.mcpConnections(),
      proposals: f.writer,
      projects: f.repository.mcpMemorySync(),
      authorization: {
        resource: "https://himawari.example/api/mcp/v1",
        pendingGrants: async () => [],
        approve: async () => {
          throw new Error("NO_GRANT_WAITING");
        },
        deny: () => {
          throw new Error("NO_GRANT_WAITING");
        },
      },
      minute: () => ({ reads: 0, hookReads: 0 }),
      hookReadsPerMinute: 1,
      timeZone: fixedTimeZone(TIME_ZONE),
      clock: f.clock,
    });
    type Payload<T extends GatewayV2Snapshot["type"]> = Extract<
      GatewayV2Snapshot,
      { type: T }
    >["payload"];
    const ask = async <T extends GatewayV2Snapshot["type"]>(
      type: string,
      payload: unknown,
      expected: T,
    ): Promise<Payload<T>> => {
      const query = { ...envelope, kind: "query", type, payload } as never;
      const snapshot = gatewayV2MessageSchema.parse(
        type.startsWith("waiting.")
          ? await waitingControl.query(query)
          : await connectionsControl.query(query, {
              authentication: { ownerId: OWNER_ID },
            } as never),
      );
      if (snapshot.type !== expected) throw new Error("snapshot");
      return (snapshot as unknown as { payload: Payload<T> }).payload;
    };
    const waiting = () => ask("waiting.read", {}, "waiting.snapshot");
    const storeText = async (text: string, key: string) => {
      const ref = `memory-content:owner:${key}`;
      await f.payloads.put(
        await f.protector.protect({
          ...scope,
          ref,
          contentType: "text/plain",
          dataClassification: "private",
          plaintext: new TextEncoder().encode(text),
          createdAt: f.clock.now(),
        }),
      );
      return ref;
    };
    const command = (type: string, payload: unknown, key: string) =>
      memoryControl.execute(
        gatewayV2MessageSchema.parse({
          ...envelope,
          idempotencyKey: key,
          kind: "command",
          type,
          payload,
        }) as never,
      );
    return {
      command,
      waiting,
      count: () => waitingControl.count(),
      revision: () => waitingControl.revision(),
      agent: (after = 0, through: number | null = null) =>
        ask(
          "waiting.agent.read",
          { connectionId: CONNECTION_ID, after, through },
          "waiting.agent.snapshot",
        ),
      handled: () => ask("waiting.handled.read", {}, "waiting.handled.snapshot"),
      handledBatch: (batchId: string) =>
        ask("waiting.batch.read", { batchId, after: 0 }, "waiting.batch.snapshot"),
      connection: async () =>
        (await ask("mcp.connections.read", {}, "mcp.connections.snapshot")).connections.find(
          ({ id }) => id === CONNECTION_ID,
        ),
      saved: (after: unknown = null) =>
        ask(
          "mcp.connection.memories.read",
          { connectionId: CONNECTION_ID, after },
          "mcp.connection.memories.snapshot",
        ),
      respond: async (key: string, keep: boolean, except: readonly string[] = []) => {
        const card = (await waiting()).agents.find(
          ({ connectionId }) => connectionId === CONNECTION_ID,
        );
        if (!card) throw new Error("NOTHING_WAITING");
        const { connectionId, through, total } = card;
        await command(
          "memory.external.respond",
          { connectionId, through, total, keep, except },
          key,
        );
        return externalProposalBatchId(key);
      },
      create: async (text: string, key: string) =>
        command(
          "memory.create",
          {
            contentRef: await storeText(text, key),
            category: "preference",
            subCategory: null,
            pinned: false,
          },
          key,
        ),
      correct: async (memoryId: string, text: string, key: string) =>
        command(
          "memory.mutate",
          {
            memoryId,
            action: "correct",
            expectedRevision:
              (await f.repository.productMemoryState().read(memoryId as never))?.revision ?? 0,
            contentRef: await storeText(text, key),
            historyId: null,
          },
          key,
        ),
      overview: async () => {
        const snapshot = await memoryControl.query({
          ...envelope,
          kind: "query",
          type: "memory.overview.read",
          payload: {},
        } as never);
        if (snapshot.type !== "memory.overview.snapshot") throw new Error("snapshot");
        return snapshot.payload;
      },
    };
  };
  const settle = async (
    f: Awaited<ReturnType<typeof setup>>,
    batchId: string,
    options: {
      readonly keep?: boolean;
      readonly except?: readonly string[];
      readonly subjectRef?: string;
    } = {},
  ) => {
    const subjectRef = options.subjectRef ?? mcpConnectionSubject(CONNECTION_ID);
    const waiting = (await f.writer.waiting()).find((entry) => entry.subjectRef === subjectRef);
    if (!waiting) throw new Error("NOTHING_WAITING");
    return f.writer.respond(
      {
        subjectRef,
        through: waiting.through,
        total: waiting.total,
        keep: options.keep ?? true,
        except: options.except ?? [],
      },
      batchId,
    );
  };
  const batch = async (client: Client, items: unknown[]) => {
    const result = await client.callTool({
      name: "propose_memories",
      arguments: { items },
    });
    const [content] = result.content as { type: string; text: string }[];
    return {
      result,
      parsed: JSON.parse(content?.text ?? "{}") as {
        note: string;
        results: { index: number; status: string; proposalId?: string }[];
      },
    };
  };
  const PARK = "主人周末常去井之头公园散步";
  const RAIN = "主人讨厌下雨天";
  const found = async (client: Client, query: string) =>
    JSON.stringify(
      (await client.callTool({ name: "find_memories", arguments: { query } })).content,
    );

  it("[P5-3][ADR 0370] one agent's waiting memories are one card the owner saves with some left out, and can undo", async () => {
    const f = await setup();
    const web = control(f);
    const muse = await f.connect({ elicitation: false, name: "muse" });
    expect(await web.waiting()).toMatchObject({ count: 0, agents: [], projects: [] });
    const sent = await batch(muse, [
      { text: COFFEE, category: "preference", key: "muse:memory/coffee" },
      { text: PARK },
      { text: RAIN },
    ]);
    expect(sent.result.isError).not.toBe(true);
    expect(sent.parsed.note).toBe(MCP_PROPOSE_MEMORIES_RESULT.text);
    expect(sent.parsed.results.map(({ status }) => status)).toEqual([
      "pending",
      "pending",
      "pending",
    ]);
    const before = await web.waiting();
    expect(before.count).toBe(1);
    expect(await web.count()).toBe(1);
    expect(before.agents).toEqual([
      {
        connectionId: CONNECTION_ID,
        name: CONNECTION_NAME,
        total: 3,
        through: 3,
        previews: [COFFEE, PARK],
        receivedAt: NOW,
      },
    ]);
    const list = await web.agent();
    expect(list).toMatchObject({ name: CONNECTION_NAME, total: 3, through: 3, next: null });
    expect(list.items.map(({ text }) => text)).toEqual([COFFEE, PARK, RAIN]);
    await f.memory.runProjectionBatch(10);
    expect(await found(muse, "拿铁")).not.toContain("燕麦拿铁");
    const [coffee, park, rain] = sent.parsed.results.map(({ proposalId }) => proposalId ?? "");
    const firstKey = `external-batch-1-${"x".repeat(111)}`;
    const first = externalProposalBatchId(firstKey);
    await web.respond(firstKey, true, [rain ?? ""]);
    const saved = await f.external();
    expect(saved.map(({ id }) => id).sort()).toEqual(
      [
        `${EXTERNAL_PROPOSAL_MEMORY_PREFIX}${coffee}:${first}`,
        `${EXTERNAL_PROPOSAL_MEMORY_PREFIX}${park}:${first}`,
      ].sort(),
    );
    expect(await Promise.all(saved.map(({ contentRef }) => f.readText(contentRef)))).toEqual(
      expect.arrayContaining([COFFEE, PARK]),
    );
    expect((await web.overview()).memories.map(({ savedBy }) => savedBy)).toEqual([
      CONNECTION_NAME,
      CONNECTION_NAME,
    ]);
    expect(await web.waiting()).toMatchObject({ count: 0, agents: [] });
    const handled = {
      batchId: first,
      connectionId: CONNECTION_ID,
      name: CONNECTION_NAME,
      saved: 2,
      declined: 1,
      decidedAt: NOW,
    };
    expect((await web.handled()).batches).toEqual([handled]);
    const detail = await web.handledBatch(first);
    expect(detail).toMatchObject(handled);
    expect(detail.items.map(({ text, outcome }) => [text, outcome])).toEqual([
      [COFFEE, "saved"],
      [PARK, "saved"],
      [RAIN, "declined"],
    ]);
    expect((await f.decisions()).map(({ outcome }) => outcome).sort()).toEqual([
      "discarded",
      "kept",
      "kept",
    ]);
    await f.memory.runProjectionBatch(10);
    expect(await found(muse, "拿铁")).toContain("燕麦拿铁");
    expect((await f.propose(muse, { text: RAIN })).text).toBe(MCP_PROPOSE_MEMORY_DECLINED.text);
    expect((await f.propose(muse, { text: COFFEE })).text).toBe(
      MCP_PROPOSE_MEMORY_ALREADY_SAVED.text,
    );
    await web.command("memory.external.undo", { batchId: first, askAgain: true }, "undo-1");
    expect(await f.external()).toEqual([]);
    expect(await web.waiting()).toMatchObject({ count: 1, agents: [{ total: 3 }] });
    expect((await web.handled()).batches).toEqual([]);
    const second = await web.respond("external-batch-2", false);
    expect(await f.external()).toEqual([]);
    expect((await web.handled()).batches).toEqual([
      { ...handled, batchId: second, saved: 0, declined: 3 },
    ]);
    expect(await web.count()).toBe(0);
    await expect(
      web.command(
        "memory.external.undo",
        { batchId: "external-batch-9", askAgain: true },
        "undo-9",
      ),
    ).rejects.toThrow("MEMORY_EXTERNAL_BATCH_NOT_FOUND");
  });

  it("[ADR 0370] a card that grew since it was shown decides only what the owner saw, and a card that changed is refused", async () => {
    const f = await setup();
    const web = control(f);
    const muse = await f.connect({ elicitation: false, name: "muse" });
    await batch(muse, [{ text: COFFEE, key: "drink" }, { text: PARK }]);
    const [shown] = (await web.waiting()).agents;
    await batch(muse, [{ text: RAIN }]);
    const payload = { connectionId: CONNECTION_ID, through: shown?.through, total: shown?.total };
    await web.command(
      "memory.external.respond",
      { ...payload, keep: true, except: [] },
      "respond-shown",
    );
    expect(await f.external()).toHaveLength(2);
    expect((await web.agent()).items.map(({ text }) => text)).toEqual([RAIN]);
    const [next] = (await web.waiting()).agents;
    await batch(muse, [{ text: "主人讨厌下大雨天", key: "rain" }]);
    const [grown] = (await web.waiting()).agents;
    await batch(muse, [{ text: "主人喜欢晴天", key: "rain" }]);
    expect(next?.total).toBe(1);
    await expect(
      web.command(
        "memory.external.respond",
        {
          connectionId: CONNECTION_ID,
          through: grown?.through,
          total: grown?.total,
          keep: true,
          except: [],
        },
        "respond-changed",
      ),
    ).rejects.toThrow("MEMORY_EXTERNAL_WAITING_CHANGED");
    expect(await f.external()).toHaveLength(2);
    expect((await web.waiting()).agents[0]?.total).toBe(2);
  });

  it("[ADR 0370] undoing from the agent's page counts as declined, so the same text does not ask again", async () => {
    const f = await setup({ direct: true });
    const web = control(f);
    const muse = await f.connect({ elicitation: false, name: "muse" });
    await batch(muse, [{ text: COFFEE }, { text: PARK }]);
    f.clock.advance(60_000);
    await batch(muse, [{ text: RAIN }]);
    expect(await web.count()).toBe(0);
    expect((await web.handled()).batches).toEqual([]);
    expect((await web.connection())?.savedMemories).toBe(3);
    const page = await web.saved();
    expect(page.next).toBeNull();
    expect(page.items.map(({ text, batchSize }) => [text, batchSize])).toEqual([
      [RAIN, 1],
      [COFFEE, 2],
      [PARK, 2],
    ]);
    await web.command(
      "memory.external.undo",
      { batchId: page.items[1]?.batchId, askAgain: false },
      "undo-direct",
    );
    expect((await web.saved()).items.map(({ text }) => text)).toEqual([RAIN]);
    expect((await web.connection())?.savedMemories).toBe(1);
    expect(await web.count()).toBe(0);
    expect(
      (await batch(muse, [{ text: COFFEE }, { text: PARK }])).parsed.results.map(
        ({ status }) => status,
      ),
    ).toEqual(["declined_before", "declined_before"]);
    expect(await f.external()).toHaveLength(1);
    expect((await f.decisions()).map(({ reasonCode }) => reasonCode)).toEqual([
      EXTERNAL_PROPOSAL_REASON_CODES.declined,
      EXTERNAL_PROPOSAL_REASON_CODES.declined,
    ]);
  });

  it("[ADR 0370] pages through more than a hundred saved memories without losing or repeating one", async () => {
    const f = await setup({ direct: true });
    const web = control(f);
    const muse = await f.connect({ elicitation: false, name: "muse" });
    for (let round = 0; round < 3; round += 1)
      await batch(
        muse,
        Array.from({ length: 50 }, (_unused, index) => ({
          text: `主人第 ${round} 组的第 ${index} 条习惯`,
        })),
      );
    const first = await web.saved();
    expect(first.items).toHaveLength(100);
    const second = await web.saved(first.next);
    expect(second.items).toHaveLength(50);
    expect(second.next).toBeNull();
    expect(new Set([...first.items, ...second.items].map(({ text }) => text)).size).toBe(150);
  });

  it("[P5-3] links a waiting proposal to an existing memory with the same text instead of saving a copy", async () => {
    const f = await setup();
    const web = control(f);
    await web.create(COFFEE, "owner-coffee");
    const active = () => f.repository.productMemoryState().listActive(OWNER_ID, AGENT_ID);
    const [own] = await active();
    const writer = f.writer;
    const { proposal } = await writer.submit({
      proposalId: "proposal-same-text",
      text: COFFEE,
      category: "other",
      client: "muse",
      subjectRef: mcpConnectionSubject(CONNECTION_ID),
      sourceKey: null,
    });
    expect(proposal.status).toBe("pending");
    const same = await web.respond("external-batch-same", true);
    expect((await active()).map(({ id }) => id)).toEqual([own?.id]);
    expect(await writer.read("proposal-same-text")).toMatchObject({
      status: "committed",
      memoryId: own?.id,
    });
    expect((await web.overview()).memories.map(({ savedBy }) => savedBy)).toEqual([null]);
    expect((await web.connection())?.savedMemories).toBe(0);
    expect(await web.count()).toBe(0);
    await web.command("memory.external.undo", { batchId: same, askAgain: true }, "undo-same");
    expect((await active()).map(({ id }) => id)).toEqual([own?.id]);
    expect(await writer.read("proposal-same-text")).toMatchObject({
      status: "committed",
      memoryId: own?.id,
      batchId: null,
    });
    expect(await web.count()).toBe(0);
  });

  it("[P5-3] replaces a waiting proposal when the same key brings new text, and counts each batch item on its own", async () => {
    const f = await setup();
    const muse = await f.connect({ elicitation: false, name: "muse" });
    const secret = `主人的令牌是 gh${"p_"}${"x".repeat(24)}`;
    const first = await batch(muse, [
      { text: "主人每天喝两杯咖啡", key: "muse:memory/coffee" },
      { text: "   " },
      { text: secret },
      { text: "主人每天喝两杯咖啡" },
    ]);
    expect(first.parsed.results.map(({ status }) => status)).toEqual([
      "pending",
      "invalid",
      "secret",
      "pending",
    ]);
    expect(first.parsed.results[3]?.proposalId).toBe(first.parsed.results[0]?.proposalId);
    expect((await f.propose(muse, { text: secret })).text).toBe(MCP_PROPOSE_MEMORY_SECRET.text);
    f.clock.advance(1_000);
    const second = await batch(muse, [{ text: "主人每天只喝一杯咖啡", key: "muse:memory/coffee" }]);
    const waiting = await f.pending();
    expect(waiting.map(({ id }) => id)).toEqual([second.parsed.results[0]?.proposalId]);
    expect(await f.writer.read(first.parsed.results[0]?.proposalId ?? "")).toMatchObject({
      status: "superseded",
      supersededBy: second.parsed.results[0]?.proposalId,
    });
    expect((await f.ledgerRows()).map(({ reasonCode }) => reasonCode).sort()).toEqual(
      [
        EXTERNAL_PROPOSAL_REASON_CODES.pending,
        EXTERNAL_PROPOSAL_REASON_CODES.pending,
        EXTERNAL_PROPOSAL_REASON_CODES.superseded,
      ].sort(),
    );
    const twice = await batch(muse, [
      { text: "主人的车是白色的", key: "muse:memory/car" },
      { text: "主人的车是银色的", key: "muse:memory/car" },
    ]);
    expect(twice.parsed.results.map(({ status }) => status)).toEqual(["replaced", "pending"]);
    await f.writer.decline(second.parsed.results[0]?.proposalId ?? "", {
      batchId: "external-batch-reject-coffee",
      started: Date.parse(NOW),
    });
    const fifty = await batch(
      muse,
      Array.from({ length: 50 }, (_unused, index) => ({
        text: `主人的第 ${index} 条习惯`,
      })),
    );
    expect(fifty.parsed.results.filter(({ status }) => status === "pending")).toHaveLength(50);
    const tooMany = await muse.callTool({
      name: "propose_memories",
      arguments: {
        items: Array.from({ length: 51 }, (_unused, index) => ({
          text: `${index}`,
        })),
      },
    });
    expect(tooMany.isError).toBe(true);
    expect(await f.pending()).toHaveLength(51);
    expect(await f.writer.read(second.parsed.results[0]?.proposalId ?? "")).toMatchObject({
      status: "rejected",
    });
    expect(await f.external()).toEqual([]);
  });

  it("[P5-3] keeps waiting text out of every memory the model can read", async () => {
    const f = await setup();
    const muse = await f.connect({ elicitation: false, name: "muse" });
    const marker = "主人的暗号是紫色独角兽";
    await f.propose(muse, { text: marker, key: "muse:memory/marker" });
    await f.memory.runProjectionBatch(10);
    expect(await f.external()).toEqual([]);
    expect(await f.repository.productMemoryState().listActive(OWNER_ID, AGENT_ID)).toEqual([]);
    expect(await found(muse, "暗号")).not.toContain("独角兽");
    const today = await muse.callTool({ name: "today_context", arguments: {} });
    expect(JSON.stringify(today.content)).not.toContain("独角兽");
    const database = openQualifiedDatabase(f.databasePath);
    try {
      const [proposal] = await f.pending();
      expect(
        database
          .prepare("SELECT COUNT(*) FROM memory_records WHERE content_ref = ?")
          .pluck()
          .get(proposal?.contentRef),
      ).toBe(0);
      expect(database.prepare("SELECT COUNT(*) FROM memory_search_index").pluck().get()).toBe(0);
    } finally {
      database.close();
    }
  });

  it("[P5-3] drops the text of a rejected proposal after 30 days but keeps blocking the same text", async () => {
    const f = await setup();
    const muse = await f.connect({ elicitation: false, name: "muse" });
    await f.propose(muse, { text: RAIN });
    const [waiting] = await f.pending();
    await settle(f, "external-batch-rain", { keep: false });
    f.clock.advance(29 * 86_400_000);
    expect(await f.writer.dropExpiredDiscardedText()).toBe(0);
    f.clock.advance(2 * 86_400_000);
    expect(await f.writer.dropExpiredDiscardedText()).toBe(1);
    expect(await f.writer.handledBatches(10)).toEqual([]);
    const later = await f.connect({ elicitation: false, name: "muse" });
    expect(await f.writer.read(waiting?.id ?? "")).toMatchObject({
      status: "rejected",
      contentRef: null,
    });
    expect(await f.payloads.get(waiting?.contentRef ?? "")).toBeUndefined();
    expect((await f.propose(later, { text: RAIN })).text).toBe(MCP_PROPOSE_MEMORY_DECLINED.text);
    expect(await f.payloads.get(waiting?.contentRef ?? "")).toBeUndefined();
    expect(
      await f.writer.undoBatch("external-batch-rain", "pending", async () => undefined),
    ).toBeUndefined();
    expect(await f.writer.batch("external-batch-rain")).toEqual([]);
  });

  it("[P5-3] drops the text of a replaced proposal after 30 days unless the same text is waiting again", async () => {
    const f = await setup();
    const muse = await f.connect({ elicitation: false, name: "muse" });
    await f.propose(muse, { text: PARK, key: "muse:memory/park" });
    const [old] = await f.pending();
    f.clock.advance(1_000);
    await f.propose(muse, { text: RAIN, key: "muse:memory/park" });
    f.clock.advance(1_000);
    await f.propose(muse, { text: COFFEE, key: "muse:memory/coffee" });
    f.clock.advance(1_000);
    await f.propose(muse, {
      text: "主人每天只喝一杯咖啡",
      key: "muse:memory/coffee",
    });
    await f.propose(muse, { text: COFFEE });
    const waitingCoffee = (await f.pending()).find((proposal) => proposal.sourceKey === null);
    f.clock.advance(31 * 86_400_000);
    expect(await f.writer.dropExpiredDiscardedText()).toBe(2);
    expect(await f.writer.read(old?.id ?? "")).toMatchObject({
      status: "superseded",
      contentRef: null,
    });
    expect(await f.payloads.get(old?.contentRef ?? "")).toBeUndefined();
    expect(waitingCoffee).toBeDefined();
    expect(await f.writer.readText(waitingCoffee ?? { contentRef: null })).toBe(COFFEE);
    expect((await f.pending()).map(({ id }) => id)).toHaveLength(3);
  });

  it("[P5-3] counts proposal text the way the memory page does, and refuses secrets in the key", async () => {
    const f = await setup();
    const web = control(f);
    const muse = await f.connect({ elicitation: false, name: "muse" });
    const wide = "😀".repeat(1001);
    expect([...wide].length).toBeLessThan(2000);
    expect((await f.propose(muse, { text: wide })).text).toBe(MCP_PROPOSE_MEMORY_INVALID.text);
    expect((await f.propose(muse, { text: "😀".repeat(1000) })).text).toContain("等你同意");
    expect(
      (
        await f.propose(muse, {
          text: PARK,
          key: `muse:gh${"p_"}${"x".repeat(24)}`,
        })
      ).text,
    ).toBe(MCP_PROPOSE_MEMORY_SECRET.text);
    expect((await web.agent()).items.map(({ text }) => text)).toEqual(["😀".repeat(1000)]);
  });

  it("[P5-3][I-129] keeps a waiting proposal ordinary when the same text comes back as health", async () => {
    const f = await setup();
    const muse = await f.connect({ elicitation: false, name: "muse" });
    const text = "主人每晚十点吃降压药";
    await f.propose(muse, { text, category: "other" });
    expect((await f.pending())[0]?.dataClassification).toBe("private");
    await f.propose(muse, { text, category: "health" });
    const [waiting] = await f.pending();
    expect(await f.pending()).toHaveLength(1);
    expect(waiting?.dataClassification).toBe("private");
    expect((await f.payloads.get(waiting?.contentRef ?? ""))?.dataClassification).toBe("private");
    expect(await f.writer.readText(waiting ?? { contentRef: null })).toBe(text);
    await settle(f, "external-batch-health");
    const [saved] = await f.external();
    expect(saved?.dataClassification).toBe("private");
  });

  it("[P5-3] the client dialog links to an existing memory too, and keeps an overlong subject as a digest", async () => {
    const f = await setup();
    const web = control(f);
    await web.create(COFFEE, "owner-coffee");
    const [own] = await f.repository.productMemoryState().listActive(OWNER_ID, AGENT_ID);
    const claude = await f.connect();
    expect((await f.propose(claude, { text: COFFEE })).text).toBe(MCP_PROPOSE_MEMORY_SAVED.text);
    expect(await f.external()).toEqual([]);
    await f.writer.submit({
      proposalId: "proposal-long-subject",
      text: PARK,
      category: "preference",
      client: "claude-code",
      subjectRef: "x".repeat(300),
      sourceKey: null,
    });
    expect((await f.writer.read("proposal-long-subject"))?.subjectRef).toMatch(
      /^sha256:[0-9a-f]{64}$/u,
    );
    expect(await f.repository.productMemoryState().listActive(OWNER_ID, AGENT_ID)).toMatchObject([
      { id: own?.id },
    ]);
  });

  it("[P5-3] tells the client what really happened when the owner decided in Himawari while the dialog was open", async () => {
    const f = await setup();
    const web = control(f);
    const decideOnWeb = (keep: boolean, key: string) => async () => {
      f.hooks.afterDecided = async () => {
        await web.respond(key, keep);
      };
    };
    const declining = await f.connect({
      answer: { action: "decline" },
      beforeAnswer: decideOnWeb(true, "web-keep"),
    });
    expect((await f.propose(declining, { text: PARK })).text).toBe(
      MCP_PROPOSE_MEMORY_ALREADY_SAVED.text,
    );
    expect(await f.external()).toHaveLength(1);
    const accepting = await f.connect({
      beforeAnswer: decideOnWeb(false, "web-reject"),
    });
    expect((await f.propose(accepting, { text: RAIN })).text).toBe(
      MCP_PROPOSE_MEMORY_DECLINED.text,
    );
    expect(await f.external()).toHaveLength(1);
    await web.command(
      "memory.external.undo",
      { batchId: externalProposalBatchId("web-keep"), askAgain: true },
      "undo-web-keep",
    );
    expect(await f.external()).toEqual([]);
    expect((await f.pending()).map(({ id }) => id)).toHaveLength(1);
  });

  it("[P5-3] does not link a proposal to a memory the owner just undid, and a key moves to waiting text it already matches", async () => {
    const f = await setup();
    const web = control(f);
    const muse = await f.connect({ elicitation: false, name: "muse" });
    await f.propose(muse, { text: PARK });
    await f.propose(muse, { text: RAIN });
    const [park] = await f.pending();
    const cache = {};
    const started = Date.parse(NOW);
    const first = await f.writer.keep(park?.id ?? "", { batchId: "batch-a", started }, cache);
    await web.command("memory.external.undo", { batchId: "batch-a", askAgain: true }, "undo-a");
    const second = await f.writer.keep(park?.id ?? "", { batchId: "batch-b", started }, cache);
    expect(second).not.toBe(first);
    expect((await f.external()).map(({ id }) => id)).toEqual([second]);
    await f.propose(muse, { text: COFFEE, key: "muse:memory/drink" });
    await f.propose(muse, { text: "主人每天喝两杯咖啡" });
    await f.propose(muse, {
      text: "主人每天喝两杯咖啡",
      key: "muse:memory/drink",
    });
    const waiting = await f.pending();
    expect(waiting.map(({ sourceKey }) => sourceKey)).toEqual([null, "muse:memory/drink"]);
    expect(waiting).toHaveLength(2);
    const database = openQualifiedDatabase(f.databasePath);
    try {
      expect(
        database
          .prepare(
            "SELECT status, superseded_by AS supersededBy FROM external_memory_proposals WHERE text_sha256 = ?",
          )
          .get(proposalTextDigest(COFFEE)),
      ).toEqual({ status: "superseded", supersededBy: waiting[1]?.id });
    } finally {
      database.close();
    }
  });

  it("[P5-3] keeps waiting text that another key still points at when the first key moves on", async () => {
    const f = await setup();
    const muse = await f.connect({ elicitation: false, name: "muse" });
    const TEA = "主人下午喝一杯绿茶";
    await f.propose(muse, { text: COFFEE, key: "muse:memory/one" });
    await f.propose(muse, { text: COFFEE, key: "muse:memory/two" });
    await f.propose(muse, { text: TEA, key: "muse:memory/one" });
    const status = () => {
      const database = openQualifiedDatabase(f.databasePath);
      try {
        return database
          .prepare("SELECT status FROM external_memory_proposals WHERE text_sha256 = ?")
          .pluck()
          .get(proposalTextDigest(COFFEE));
      } finally {
        database.close();
      }
    };
    expect(status()).toBe("pending");
    expect((await f.pending()).length).toBe(2);
    await f.propose(muse, { text: PARK, key: "muse:memory/two" });
    expect(status()).toBe("superseded");
  });

  it("[P5-3] the writer refuses long text, machine secrets and long keys itself", async () => {
    const f = await setup();
    const submit = (text: string, sourceKey: string | null) =>
      f.writer.submit({
        proposalId: `proposal-${String(text.length)}-${String(sourceKey?.length ?? 0)}`,
        text,
        category: "other",
        client: "muse",
        subjectRef: "subject",
        sourceKey,
      });
    await expect(submit("咖".repeat(2001), null)).rejects.toThrow("MEMORY_TEXT_REFUSED");
    await expect(submit(`token ${"ghp_"}${"a".repeat(36)}`, null)).rejects.toThrow(
      "MEMORY_TEXT_REFUSED",
    );
    await expect(submit(COFFEE, "k".repeat(201))).rejects.toThrow("MEMORY_TEXT_REFUSED");
    await expect(submit(COFFEE, `ghp_${"a".repeat(36)}`)).rejects.toThrow("MEMORY_TEXT_REFUSED");
    expect(await f.pending()).toEqual([]);
  });

  it("[P5-3] a key that brings text already saved retires its older waiting text, and keys belong to one client", async () => {
    const f = await setup();
    const muse = await f.connect({ elicitation: false, name: "muse" });
    const claude = await f.connect({ elicitation: false, name: "claude-code" });
    const TEA = "主人下午喝一杯绿茶";
    await f.propose(muse, { text: COFFEE });
    await settle(f, "external-batch-coffee");
    await f.propose(muse, { text: TEA, key: "memory/drink" });
    await f.propose(claude, {
      text: "主人每晚喝一杯热牛奶",
      key: "memory/drink",
    });
    expect((await f.pending()).length).toBe(2);
    expect((await f.propose(muse, { text: COFFEE, key: "memory/drink" })).text).toBe(
      MCP_PROPOSE_MEMORY_ALREADY_SAVED.text,
    );
    const waiting = await f.pending();
    expect(waiting.map(({ client }) => client)).toEqual(["claude-code"]);
  });

  it("[P5-3][I-129] a health proposal with the same text links to the memory already saved", async () => {
    const f = await setup();
    const web = control(f);
    const text = "主人每晚十点吃降压药";
    await web.create(text, "owner-health");
    const [own] = await f.repository.productMemoryState().listActive(OWNER_ID, AGENT_ID);
    expect(own?.dataClassification).toBe("private");
    await f.writer.submit({
      proposalId: "proposal-health",
      text,
      category: "health",
      client: "muse",
      subjectRef: mcpConnectionSubject(CONNECTION_ID),
      sourceKey: null,
    });
    await settle(f, "external-batch-health");
    expect((await f.writer.read("proposal-health"))?.memoryId).toBe(own?.id);
    expect(await f.repository.productMemoryState().listActive(OWNER_ID, AGENT_ID)).toHaveLength(1);
  });

  it("[P5-3] confirming a card that was decided elsewhere reports a conflict", async () => {
    const f = await setup();
    const web = control(f);
    const muse = await f.connect({ elicitation: false, name: "muse" });
    await f.propose(muse, { text: COFFEE });
    const [card] = (await web.waiting()).agents;
    const payload = {
      connectionId: CONNECTION_ID,
      through: card?.through,
      total: card?.total,
      keep: false,
      except: [],
    };
    await web.command("memory.external.respond", payload, "respond-first");
    await expect(web.command("memory.external.respond", payload, "respond-second")).rejects.toThrow(
      "MEMORY_EXTERNAL_WAITING_CHANGED",
    );
    await web.command("memory.external.respond", payload, "respond-first");
    await expect(web.agent()).rejects.toThrow("WAITING_TARGET_NOT_FOUND");
  });

  it("[P5-3] undoing a batch reopens every proposal hung on the memories it moves to the trash", async () => {
    const f = await setup();
    const web = control(f);
    const muse = await f.connect({ elicitation: false, name: "muse" });
    await f.propose(muse, { text: PARK });
    const [park] = await f.pending();
    await settle(f, "external-batch-first");
    const [saved] = await f.external();
    await web.correct(saved?.id ?? "", COFFEE, "owner-corrects-park");
    await f.propose(muse, { text: COFFEE });
    const [coffee] = await f.pending();
    await settle(f, "external-batch-second");
    expect(await f.writer.read(coffee?.id ?? "")).toMatchObject({ memoryId: saved?.id });
    expect((await web.saved()).items.map(({ text }) => text)).toEqual([COFFEE]);
    await f.writer.undoBatch("external-batch-first", "pending", async () => undefined);
    expect((await f.pending()).map(({ id }) => id).sort()).toEqual([park?.id, coffee?.id].sort());
    expect(await f.writer.batch("external-batch-first")).toEqual([]);
    expect(await f.writer.batch("external-batch-second")).toEqual([]);
  });

  it("[P5-3] text the owner reopened by undo is not replaced when its old key moves on", async () => {
    const f = await setup();
    const muse = await f.connect({ elicitation: false, name: "muse" });
    await f.propose(muse, { text: PARK, key: "memory/walk" });
    const [park] = await f.pending();
    await settle(f, "external-batch-walk");
    await f.propose(muse, { text: RAIN, key: "memory/walk" });
    await f.writer.undoBatch("external-batch-walk", "pending", async () => undefined);
    await f.propose(muse, { text: "主人周末常去公园", key: "memory/walk" });
    const waiting = await f.pending();
    expect(waiting.map(({ id }) => id)).toContain(park?.id);
    expect(waiting).toHaveLength(2);
  });

  it("[P5-3] a key update from one client does not replace text another client sent without a key", async () => {
    const f = await setup();
    const muse = await f.connect({ elicitation: false, name: "muse" });
    const claude = await f.connect({ elicitation: false, name: "claude-code" });
    await f.propose(muse, { text: PARK });
    await f.propose(claude, { text: PARK, key: "memory/walk" });
    await f.propose(claude, { text: RAIN, key: "memory/walk" });
    expect((await f.pending()).length).toBe(2);
  });

  it("[P5-3] stops taking new text once 1000 proposals wait, without leaving its text behind", async () => {
    const f = await setup();
    const muse = await f.connect({ elicitation: false, name: "muse" });
    await f.propose(muse, { text: PARK });
    const [park] = await f.pending();
    const database = openQualifiedDatabase(f.databasePath);
    try {
      const insert = database.prepare(
        `INSERT INTO external_memory_proposals (
          id, owner_id, agent_id, subject_ref, client, source_key, text_sha256, normalization,
          content_ref, category, classification, status, received_at
        ) SELECT ?, owner_id, agent_id, subject_ref, client, NULL, ?, normalization, content_ref,
          category, classification, 'pending', received_at
        FROM external_memory_proposals WHERE id = ?`,
      );
      for (let index = 1; index < 1000; index += 1)
        insert.run(`filler-${String(index)}`, index.toString(16).padStart(64, "0"), park?.id ?? "");
    } finally {
      database.close();
    }
    const payloadsBefore = () => {
      const opened = openQualifiedDatabase(f.databasePath);
      try {
        return opened.prepare("SELECT COUNT(*) FROM payloads").pluck().get();
      } finally {
        opened.close();
      }
    };
    const before = payloadsBefore();
    expect((await f.propose(muse, { text: RAIN })).text).toBe(MCP_PROPOSE_MEMORY_FULL.text);
    const sent = await batch(muse, [{ text: RAIN }, { text: PARK }]);
    expect(sent.parsed.results.map(({ status }) => status)).toEqual(["full", "pending"]);
    expect(payloadsBefore()).toBe(before);
  });

  it("[ADR 0331] a waiting proposal stored as sensitive before reads as private and saves directly, and the store takes only private", async () => {
    const f = await setup();
    const muse = await f.connect({ elicitation: false, name: "muse" });
    await f.propose(muse, { text: PARK });
    const [park] = await f.pending();
    const database = openQualifiedDatabase(f.databasePath);
    try {
      database
        .prepare("UPDATE external_memory_proposals SET classification = 'sensitive' WHERE id = ?")
        .run(park?.id ?? "");
    } finally {
      database.close();
    }
    const [old] = await f.pending();
    expect(old?.dataClassification).toBe("private");
    await expect(
      f.repository.externalMemoryProposals().submit({
        ...scope,
        id: "proposal-sensitive",
        subjectRef: old?.subjectRef ?? "",
        client: "muse",
        sourceKey: null,
        textSha256: "f".repeat(64),
        normalization: old?.normalization ?? "",
        contentRef: old?.contentRef ?? null,
        category: "preference",
        dataClassification: "sensitive" as never,
        receivedAt: NOW,
      }),
    ).rejects.toThrow();
    expect(
      await f.writer.keepDirect(old?.id ?? "", {
        batchId: externalDirectBatchId("old-sensitive"),
        started: Date.parse(NOW),
      }),
    ).toBe("saved");
    expect(await f.pending()).toEqual([]);
  });

  it("[P5-3] a key that keeps changing its text cannot get past the limit on kept text", async () => {
    const f = await setup();
    const muse = await f.connect({ elicitation: false, name: "muse" });
    await f.propose(muse, { text: PARK });
    const [park] = await f.pending();
    const database = openQualifiedDatabase(f.databasePath);
    try {
      const insert = database.prepare(
        `INSERT INTO external_memory_proposals (
          id, owner_id, agent_id, subject_ref, client, source_key, text_sha256, normalization,
          content_ref, category, classification, status, received_at, decided_at
        ) SELECT ?, owner_id, agent_id, subject_ref, client, NULL, ?, normalization, content_ref,
          category, classification, 'superseded', received_at, received_at
        FROM external_memory_proposals WHERE id = ?`,
      );
      for (let index = 1; index < 5000; index += 1)
        insert.run(`old-${String(index)}`, index.toString(16).padStart(64, "0"), park?.id ?? "");
    } finally {
      database.close();
    }
    expect((await f.pending()).length).toBe(1);
    expect((await f.propose(muse, { text: RAIN, key: "memory/rain" })).text).toBe(
      MCP_PROPOSE_MEMORY_FULL.text,
    );
  });

  it("[P5-3] an undo that fails part way reopens what it moved to the trash and leaves the rest to undo again", async () => {
    const f = await setup();
    const muse = await f.connect({ elicitation: false, name: "muse" });
    await f.propose(muse, { text: PARK });
    await f.propose(muse, { text: RAIN });
    const [park, rain] = await f.pending();
    await settle(f, "external-batch-two");
    let calls = 0;
    await expect(
      f.writer.undoBatch("external-batch-two", "pending", async () => {
        calls += 1;
        if (calls === 2) throw new Error("trash failed");
      }),
    ).rejects.toThrow("trash failed");
    const waiting = await f.pending();
    expect(waiting).toHaveLength(1);
    const left = await f.writer.batch("external-batch-two");
    expect(left).toHaveLength(1);
    expect(left[0]?.status).toBe("committed");
    expect([park?.id, rain?.id].sort()).toEqual([waiting[0]?.id, left[0]?.id].sort());
    expect(
      await f.writer.undoBatch("external-batch-two", "pending", async () => undefined),
    ).toEqual([left[0]?.id]);
  });

  it("[P5-B] counts every push call on the connection and the rejected ones as failed", async () => {
    const f = await setup();
    const client = await f.connect();
    await f.propose(client, { text: COFFEE });
    expect((await f.propose(client, { text: "" })).result.isError).toBe(true);
    const many = await client.callTool({
      name: "propose_memories",
      arguments: { items: [{ text: PARK }] },
    });
    expect(many.isError).not.toBe(true);
    expect(
      (
        await f.proposeRule(client, {
          type: "mail_must_notify",
          params: { senderDomains: ["isa.go.jp"] },
          summary: "入管局的邮件一律提醒",
          reason: " ",
        })
      ).result.isError,
    ).toBe(true);
    const rows = Object.fromEntries(
      (await f.usage()).map((row) => [`${row.connectionId}/${row.tool}/${row.counter}`, row.value]),
    );
    expect(rows).toEqual({
      [`${CONNECTION_ID}/propose_memory/calls`]: 3,
      [`${CONNECTION_ID}/propose_memory/failed`]: 1,
      [`${CONNECTION_ID}/propose_memories/calls`]: 1,
      [`${CONNECTION_ID}/propose_rule/calls`]: 1,
      [`${CONNECTION_ID}/propose_rule/failed`]: 1,
    });
  });

  it("[direct] saves a proposed memory at once on a connection set to direct save, with no confirmation box", async () => {
    const f = await setup({ direct: true });
    const claude = await f.connect();
    const saved = await f.propose(claude, {
      text: COFFEE,
      category: "preference",
    });
    expect(saved.text).toBe(MCP_PROPOSE_MEMORY_SAVED_DIRECT.text);
    expect(f.elicitations).toEqual([]);
    expect(await f.pending()).toEqual([]);
    const [memory] = await f.external();
    expect(memory?.id).toMatch(/^memory:mcp:[^:]+:batch-direct-[0-9a-f]{24}$/);
    expect(
      memorySourceState({
        memoryId: memory?.id ?? "",
        importBatchId: null,
        sourceThreadId: null,
        sourceMessageId: null,
        sourceRefs: [],
        history: [],
      }),
    ).toBe("external_direct");
    expect(await f.readText(memory?.contentRef ?? "")).toBe(COFFEE);
    expect((await f.ledgerRows()).map(({ reasonCode, outcome }) => [reasonCode, outcome])).toEqual(
      expect.arrayContaining([[EXTERNAL_PROPOSAL_REASON_CODES.keptDirect, "kept"]]),
    );
    await f.memory.runProjectionBatch(10);
    expect(await found(claude, "拿铁")).toContain("燕麦拿铁");
    expect((await f.propose(claude, { text: COFFEE })).text).toBe(
      MCP_PROPOSE_MEMORY_ALREADY_SAVED.text,
    );
  });

  it("[direct][I-129] saves a health proposal directly like any other, and a connection set to ask keeps asking", async () => {
    const f = await setup({ direct: true });
    const claude = await f.connect({ elicitation: false });
    const health = await f.propose(claude, {
      text: "主人有高血压，每天吃降压药",
      category: "health",
    });
    expect(health.text).toBe(MCP_PROPOSE_MEMORY_SAVED_DIRECT.text);
    expect(await f.external()).toHaveLength(1);
    expect(await f.pending()).toEqual([]);
    const asking = await setup();
    const muse = await asking.connect({ elicitation: false });
    expect((await asking.propose(muse, { text: COFFEE })).text).toContain("等你同意");
    expect(await asking.external()).toEqual([]);
    expect(await asking.pending()).toHaveLength(1);
  });

  it("[direct] saves a whole propose_memories call as one batch the owner can undo, and does not save replaced ones", async () => {
    const f = await setup({ direct: true });
    const web = control(f);
    const muse = await f.connect({ elicitation: false, name: "muse" });
    const sent = await batch(muse, [
      { text: COFFEE, category: "preference", key: "muse:memory/coffee" },
      { text: PARK },
      { text: "主人有高血压", category: "health" },
      { text: RAIN, key: "muse:memory/weather" },
      { text: "主人讨厌下大雨天", key: "muse:memory/weather" },
    ]);
    expect(sent.parsed.results.map(({ status }) => status)).toEqual([
      "saved",
      "saved",
      "saved",
      "replaced",
      "saved",
    ]);
    const saved = await f.external();
    expect(saved).toHaveLength(4);
    const batchIds = new Set(saved.map(({ id }) => id.split(":").at(-1)));
    expect(batchIds.size).toBe(1);
    const [batchId] = [...batchIds];
    expect(batchId).toMatch(/^batch-direct-/);
    expect(await f.pending()).toEqual([]);
    expect((await web.saved()).items.map((item) => [item.batchId, item.batchSize])).toEqual(
      Array.from({ length: 4 }, () => [batchId, 4]),
    );
    expect((await web.handled()).batches).toEqual([]);
    const again = await batch(muse, [{ text: PARK }]);
    expect(again.parsed.results.map(({ status }) => status)).toEqual(["already_saved"]);
    await web.command("memory.external.undo", { batchId, askAgain: true }, "undo-direct");
    expect(await f.external()).toEqual([]);
    expect((await web.waiting()).agents).toMatchObject([{ total: 4 }]);
  });

  it("[direct] scans active memories once for a whole propose_memories call", async () => {
    const f = await setup({ direct: true });
    const muse = await f.connect({ elicitation: false, name: "muse" });
    const before = f.activeScanCount();
    const sent = await batch(muse, [{ text: COFFEE }, { text: PARK }, { text: RAIN }]);
    expect(sent.parsed.results.map(({ status }) => status)).toEqual(["saved", "saved", "saved"]);
    expect(f.activeScanCount() - before).toBe(1);
  });

  it("[direct][FIRST] saves straight away on a fresh install with nothing remembered yet, and an all-duplicate batch has nothing to undo", async () => {
    const fresh = await setup({ direct: true, fresh: true });
    const client = await fresh.connect({ elicitation: false });
    const kept = await fresh.propose(client, { text: COFFEE });
    expect(kept.result.isError).not.toBe(true);
    expect(kept.text).toBe(MCP_PROPOSE_MEMORY_SAVED_DIRECT.text);
    expect(await fresh.external()).toHaveLength(1);
    const f = await setup({ direct: true });
    const web = control(f);
    const muse = await f.connect({ elicitation: false, name: "muse" });
    await batch(muse, [{ text: PARK }]);
    await batch(muse, [{ text: PARK }]);
    expect((await web.saved()).items).toHaveLength(1);
  });

  it("[direct] never turns a proposed rule into a rule without the owner, even on a connection set to direct save", async () => {
    const f = await setup({ direct: true });
    const muse = await f.connect({ elicitation: false });
    const result = await f.proposeRule(muse, RULE);
    expect(result.result.isError).toBe(true);
    expect(await f.storedRules()).toEqual([]);
  });

  describe("[P5-C] sync_memories through the real MCP route", () => {
    type SyncBody = {
      entries: { status: string; reason?: string; versionTag?: string }[];
      deletes: { status: string }[];
    };
    const callSync = async (client: Client, args: Record<string, unknown>) => {
      const result = await client.callTool({
        name: "sync_memories",
        arguments: args,
      });
      const [content] = result.content as { type: string; text: string }[];
      return { result, text: content?.text ?? "" };
    };
    const callFind = async (client: Client, args: Record<string, unknown>) => {
      const result = await client.callTool({
        name: "find_memories",
        arguments: args,
      });
      const [content] = result.content as { type: string; text: string }[];
      return JSON.parse(content?.text ?? "{}") as {
        note?: string;
        notes?: { text: string; source: string; project: string }[];
        memories?: unknown[];
      };
    };

    it("[ADR 0370] a first project note is one card, and the owner can take the approval back on the agent's page", async () => {
      const f = await setup();
      const client = await f.connect();
      const web = control(f);
      const note = "发布之前先跑 npm run check，再合并";
      const push = async (id: string, text: string) =>
        (
          JSON.parse(
            (
              await callSync(client, {
                entries: [{ id, text, kind: "project_note", project: "Himawari" }],
              })
            ).text,
          ) as SyncBody
        ).entries.map(({ status }) => status);
      const notes = async () =>
        (await callFind(client, { query: "发布", project: "Himawari" })).notes;
      expect(await push("docs/release.md", note)).toEqual(["awaiting_project_approval"]);
      const waiting = await web.waiting();
      expect(waiting.count).toBe(1);
      expect(waiting.agents).toEqual([]);
      const [project] = waiting.projects;
      expect(project).toEqual({
        connectionId: CONNECTION_ID,
        connectionName: CONNECTION_NAME,
        projectId: project?.projectId,
        projectName: "Himawari",
        notes: 1,
        createdAt: NOW,
      });
      expect(await notes()).toEqual([]);
      const target = { connectionId: CONNECTION_ID, projectId: project?.projectId };
      await web.command(
        "memory.mcpSync.projectDecide",
        { ...target, approve: true },
        "approve-project",
      );
      expect(await web.count()).toBe(0);
      expect(await notes()).toHaveLength(1);
      expect((await web.handled()).projects).toMatchObject([
        { projectName: "Himawari", approval: "approved", decidedAt: NOW },
      ]);
      expect((await web.connection())?.projects).toEqual([
        { projectId: project?.projectId, name: "Himawari", approval: "approved", notes: 1 },
      ]);
      expect(await push("docs/notes.md", "发布说明写在 docs 里")).toEqual(["saved"]);
      expect(await web.count()).toBe(0);
      await web.command(
        "memory.mcpSync.projectDecide",
        { ...target, approve: false },
        "decline-project",
      );
      expect(await notes()).toEqual([]);
      expect((await web.connection())?.projects).toMatchObject([{ approval: "declined" }]);
      expect(await web.count()).toBe(0);
      await expect(
        web.command(
          "memory.mcpSync.attentionResolve",
          { attentionId: "attn-missing", decision: "keep" },
          "resolve-missing",
        ),
      ).rejects.toThrow("MEMORY_MCP_SYNC_TARGET_NOT_FOUND");
      await expect(
        web.command(
          "memory.mcpSync.projectDecide",
          { connectionId: CONNECTION_ID, projectId: "project-missing", approve: true },
          "approve-missing",
        ),
      ).rejects.toThrow("MEMORY_MCP_SYNC_TARGET_NOT_FOUND");
    });

    it("[ADR 0370] revoking an agent takes its projects off both sides of the page", async () => {
      const f = await setup();
      const client = await f.connect();
      const web = control(f);
      const push = (project: string) =>
        callSync(client, {
          entries: [{ id: project, text: `${project} 的笔记`, kind: "project_note", project }],
        });
      await push("answered");
      const [answered] = (await web.waiting()).projects;
      await web.command(
        "memory.mcpSync.projectDecide",
        { connectionId: CONNECTION_ID, projectId: answered?.projectId, approve: true },
        "approve-answered",
      );
      await push("asking");
      expect(await web.count()).toBe(1);
      expect((await web.handled()).projects).toHaveLength(1);
      await f.repository.mcpConnections().change({
        ...scope,
        id: CONNECTION_ID,
        status: "revoked",
        updatedAt: f.clock.now(),
      });
      expect(await web.count()).toBe(0);
      expect((await web.waiting()).projects).toEqual([]);
      expect((await web.handled()).projects).toEqual([]);
    });

    it("[direct][ADR 0370] saves synced memories at once on a connection set to direct save", async () => {
      const f = await setup({ direct: true });
      const client = await f.connect({ elicitation: false });
      const entries = [
        { id: "coffee.md", text: COFFEE, kind: "about_owner", category: "preference" },
        { id: "park.md", text: PARK, kind: "about_owner" },
      ];
      const first = JSON.parse((await callSync(client, { entries })).text) as SyncBody;
      expect(first.entries.map(({ status }) => status)).toEqual(["saved", "saved"]);
      expect(await f.pending()).toEqual([]);
      const saved = await f.external();
      expect(await Promise.all(saved.map(({ contentRef }) => f.readText(contentRef)))).toEqual(
        expect.arrayContaining([COFFEE, PARK]),
      );
      expect(new Set(saved.map(({ id }) => id.split(":").at(-1))).size).toBe(1);
      const again = JSON.parse((await callSync(client, { entries })).text) as SyncBody;
      expect(again.entries.map(({ status }) => status)).toEqual(["unchanged", "unchanged"]);
      const tea = "主人现在早上改喝热红茶";
      const changed = JSON.parse(
        (await callSync(client, { entries: [{ ...entries[0], text: tea }] })).text,
      ) as SyncBody;
      expect(changed.entries.map(({ status }) => status)).toEqual(["updated"]);
      expect(await f.pending()).toEqual([]);
      const texts = async () => {
        const current = (await f.external()).filter(
          ({ attributes }) => (attributes?.supersededBy ?? null) === null,
        );
        return Promise.all(current.map(({ contentRef }) => f.readText(contentRef)));
      };
      expect((await texts()).sort()).toEqual([PARK, tea].sort());
      const counted = Object.fromEntries(
        (await f.usage()).map((row) => [`${row.tool}/${row.counter}`, row.value]),
      );
      expect(counted).toEqual({
        "sync_memories/calls": 3,
        "sync_memories/entries_saved": 2,
        "sync_memories/entries_unchanged": 2,
        "sync_memories/entries_updated": 1,
      });
    });

    it("[direct][ADR 0370] saves what was still waiting when the owner switches the connection to direct save and it is sent again", async () => {
      const f = await setup();
      const client = await f.connect({ elicitation: false });
      const entries = [{ id: "coffee.md", text: COFFEE, kind: "about_owner" }];
      const asked = JSON.parse((await callSync(client, { entries })).text) as SyncBody;
      expect(asked.entries.map(({ status }) => status)).toEqual(["pending"]);
      expect(await f.external()).toEqual([]);
      await f.setPushPolicy("direct");
      const sent = JSON.parse((await callSync(client, { entries })).text) as SyncBody;
      expect(sent.entries.map(({ status }) => status)).toEqual(["saved"]);
      expect(await f.pending()).toEqual([]);
      expect(await f.external()).toHaveLength(1);
    });

    it("counts each kind of result and never accepts a deletion that arrives through the OAuth login", async () => {
      const f = await setup();
      const client = await f.connect();
      const { result, text } = await callSync(client, {
        entries: [
          { id: "a.md", text: COFFEE, kind: "about_owner" },
          { id: "b.md", text: "", kind: "about_owner" },
        ],
        deletes: [{ id: "a.md", versionTag: "0".repeat(64) }],
      });
      expect(result.isError).not.toBe(true);
      const body = JSON.parse(text) as SyncBody;
      expect(body.entries.map(({ status }) => status)).toEqual(["pending", "invalid"]);
      expect(body.deletes.map(({ status }) => status)).toEqual(["not_accepted"]);
      const rows = Object.fromEntries(
        (await f.usage()).map((row) => [`${row.tool}/${row.counter}`, row.value]),
      );
      expect(rows).toEqual({
        "sync_memories/calls": 1,
        "sync_memories/entries_pending": 1,
        "sync_memories/entries_invalid": 1,
        "sync_memories/deletes_not_accepted": 1,
      });
      expect((await f.pending()).map(({ category }) => category)).toEqual(["other"]);
    });

    it("rejects a batch over the limit as a whole, with a tool error that says to split it", async () => {
      const f = await setup();
      const client = await f.connect();
      const entries = Array.from({ length: 51 }, (_, index) => ({
        id: `file-${index}`,
        text: `内容 ${index}`,
        kind: "about_owner",
      }));
      const { result, text } = await callSync(client, { entries });
      expect(result.isError).toBe(true);
      expect(text).toContain("batch_too_large");
      expect(await f.pending()).toEqual([]);
    });

    it("hands project notes only to a search that names the project, after the owner approved it", async () => {
      const f = await setup();
      const client = await f.connect();
      const note = "发布之前先跑 npm run check，再合并";
      const first = JSON.parse(
        (
          await callSync(client, {
            entries: [
              {
                id: "docs/release.md",
                text: note,
                kind: "project_note",
                project: "Himawari",
              },
            ],
          })
        ).text,
      ) as SyncBody;
      expect(first.entries[0]?.status).toBe("awaiting_project_approval");
      const search = { query: "npm check 合并前", project: "Himawari" };
      expect((await callFind(client, search)).notes).toEqual([]);
      const database = openQualifiedDatabase(f.databasePath);
      try {
        database.exec(
          "UPDATE mcp_project_approvals SET status = 'approved'; UPDATE mcp_sync_entries SET state = 'active' WHERE kind = 'project_note'",
        );
      } finally {
        database.close();
      }
      const found = await callFind(client, search);
      expect(found.notes).toEqual([
        {
          project: "Himawari",
          source: CONNECTION_NAME,
          id: "docs/release.md",
          category: "other",
          text: note,
          updatedAt: NOW,
        },
      ]);
      expect(found.note).toBe(MCP_FIND_PROJECT_NOTES_LABEL.text);
      expect((await callFind(client, { ...search, query: "香蕉" })).notes).toEqual([]);
      expect((await callFind(client, { ...search, project: "Other" })).notes).toEqual([]);
      const plain = await callFind(client, { query: "npm check 合并前" });
      expect(JSON.stringify(plain)).not.toContain("npm run check");
      const profile = await client.callTool({
        name: "start_here",
        arguments: {},
      });
      expect(JSON.stringify(profile)).not.toContain("npm run check");
      expect(await f.external()).toEqual([]);
    });

    it("[I-129] shows an approved health project note under the default ceiling", async () => {
      const f = await setup();
      const client = await f.connect();
      await callSync(client, {
        entries: [
          {
            id: "health.md",
            text: "主人每周三去医院复查",
            kind: "project_note",
            project: "Health",
            category: "health",
          },
        ],
      });
      const database = openQualifiedDatabase(f.databasePath);
      try {
        database.exec(
          "UPDATE mcp_project_approvals SET status = 'approved'; UPDATE mcp_sync_entries SET state = 'active'",
        );
      } finally {
        database.close();
      }
      const search = { query: "医院复查", project: "Health" };
      expect((await callFind(client, search)).notes).toHaveLength(1);
    });

    it("[ADR 0331] still hands over an approved project note stored as sensitive before, now that the read ceiling is private", async () => {
      const f = await setup();
      const client = await f.connect();
      await callSync(client, {
        entries: [
          {
            id: "health.md",
            text: "主人每周三去医院复查",
            kind: "project_note",
            project: "Health",
            category: "health",
          },
        ],
      });
      const database = openQualifiedDatabase(f.databasePath);
      try {
        database.exec(
          "UPDATE mcp_project_approvals SET status = 'approved'; UPDATE mcp_sync_entries SET state = 'active', classification = 'sensitive'",
        );
      } finally {
        database.close();
      }
      const found = await callFind(client, { query: "医院复查", project: "Health" });
      expect(found.notes?.map(({ text }) => text)).toEqual(["主人每周三去医院复查"]);
    });
  });
});
