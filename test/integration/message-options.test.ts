import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  DEVICE_ACTION_REGISTRY,
  fixedTimeZone,
  type PayloadProtectorPort,
  PORT_ERROR_CODES,
  ProductThreadGatewayAdapter,
  type RunModelSelection,
  ThreadCommandService,
  ThreadQueryService,
  type ToolActionRow,
} from "@himawari-agent/application";
import {
  createAgentId,
  createDeploymentId,
  createOwnerId,
  createRunId,
  createSessionId,
  type ServiceStart,
} from "@himawari-agent/domain";
import { THREAD_GATEWAY_SCHEMA_VERSION } from "@himawari-agent/gateway-contracts";
import {
  openQualifiedDatabase,
  SqliteProductStateRepository,
} from "@himawari-agent/persistence-sqlite";
import { copyMigratedDatabase } from "@himawari-agent/persistence-sqlite/test-support";
import { createReferenceAdapterSet } from "@himawari-agent/testing";
import { afterEach, describe, expect, it } from "vitest";
import { ContextExternalContent } from "../../apps/agent-service/src/context-external-content.ts";
import { OwnerScopeAuthorization } from "../../apps/agent-service/src/owner-scope-authorization.ts";
import { ProductionAbilities } from "../../apps/agent-service/src/production-abilities.ts";
import { ProductionChatDays } from "../../apps/agent-service/src/production-chat-days.ts";
import { ProductionChatDeletionOffer } from "../../apps/agent-service/src/production-chat-deletion-offer.ts";
import { ProductionMainThread } from "../../apps/agent-service/src/production-main-thread.ts";
import {
  OfferOptionsInputError,
  optionActionNeedsPresence,
  ProductionMessageOptions,
} from "../../apps/agent-service/src/production-message-options.ts";
import { ProductionOwed } from "../../apps/agent-service/src/production-owed.ts";
import { productionToolActionRegistry } from "../../apps/agent-service/src/production-tool-actions.ts";
import { useSqliteContractExecution } from "./sqlite-contract-execution.fixture.ts";

const OWNER_ID = createOwnerId("owner-options");
const AGENT_ID = createAgentId("agent-options");
const DEPLOYMENT_ID = createDeploymentId("deployment-options");
const LEASE_ID = "lease-options";
const START = "2026-11-25T00:00:00.000Z";
const authority: ServiceStart = {
  deploymentId: DEPLOYMENT_ID,
  authorityEpoch: 1,
  fencingToken: 1,
};
const phone = {
  subjectId: "owner",
  ownerId: OWNER_ID,
  deviceId: "device-phone",
  authenticatedAt: START,
  authenticationRef: "auth-phone",
  sessionId: "session-phone",
};

const CHANGE: ToolActionRow = {
  tool: "change_demo",
  capabilityRef: "owner.demo.change",
  family: "builtin",
  operation: "set",
  targetType: "owner-demo",
  actionKind: "CREATE_OR_UPDATE",
  reversible: true,
  sideEffect: "reversible",
  undo: "none",
  disclosure: "none",
  ownerPresenceRequired: false,
  standingRuleChange: false,
  resultOrigin: "owner_data",
  mayFollowExternalContent: true,
  authorization: "owner_scope",
  executor: "owner_scoped",
  deduplication: "run_and_tool_call",
  detail: ({ text }) => `改一件事: ${String(text)}`,
};

type Fixture = Awaited<ReturnType<typeof fixture>>;
const directories: string[] = [];
const closers: (() => Promise<void>)[] = [];

async function fixture(extraRows: readonly ToolActionRow[] = [], timeZone = "UTC") {
  const stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-options-"));
  directories.push(stateRoot);
  await mkdir(path.join(stateRoot, "data"));
  const file = path.join(stateRoot, "data", "product.sqlite");
  await copyMigratedDatabase(file);
  const database = openQualifiedDatabase(file);
  database.prepare("INSERT INTO owners (id, revision) VALUES (?, 0)").run(OWNER_ID);
  database
    .prepare("INSERT INTO agents (id, owner_id, revision) VALUES (?, ?, 0)")
    .run(AGENT_ID, OWNER_ID);
  database
    .prepare(
      `INSERT INTO deployments
      (id, owner_id, agent_id, revision, status, authority_epoch, fencing_token)
      VALUES (?, ?, ?, 0, 'active', 1, 1)`,
    )
    .run(DEPLOYMENT_ID, OWNER_ID, AGENT_ID);
  database
    .prepare(
      `INSERT INTO authority_leases
      (id, owner_id, agent_id, deployment_id, holder_id, authority_epoch, fencing_token,
        acquired_at, expires_at)
      VALUES (?, ?, ?, ?, 'holder-options', 1, 1, ?, '2026-11-26T00:00:00.000Z')`,
    )
    .run(LEASE_ID, OWNER_ID, AGENT_ID, DEPLOYMENT_ID, START);
  database.close();
  const now = () => START;
  const repository = await SqliteProductStateRepository.open({
    stateRoot,
    databasePath: file,
    minimumFreeBytes: 0,
    now,
  });
  closers.push(() => repository.close());
  const protector: PayloadProtectorPort = createReferenceAdapterSet().payloadProtector;
  const payloads = repository.payloadStore(OWNER_ID, AGENT_ID);
  const threads = repository.threadRepository();
  const commands = new ThreadCommandService({
    repository: threads,
    clock: { now },
  });
  const mainThread = new ProductionMainThread({
    ownerId: OWNER_ID,
    agentId: AGENT_ID,
    threads,
    commands,
    payloads,
    protector,
    clock: { now },
  });
  const registry = productionToolActionRegistry([CHANGE, ...extraRows]);
  let mainId: string | undefined;
  const chats = new ProductionChatDays({
    configuration: { ownerId: OWNER_ID, agentId: AGENT_ID },
    store: repository.chatDeletions(),
    timeZone: fixedTimeZone(timeZone),
    clock: { now },
  });
  const owed = new ProductionOwed({
    ownerId: OWNER_ID,
    agentId: AGENT_ID,
    store: repository.owed(),
    abilities: new ProductionAbilities({
      ownerId: OWNER_ID,
      agentId: AGENT_ID,
      store: repository.owed(),
      sources: [
        {
          name: "tools",
          read: async () => [
            { key: `tool:${CHANGE.tool}`, label: `工具 ${CHANGE.tool}`, definition: "v1" },
          ],
        },
      ],
      clock: { now },
    }),
    payloads,
    protector,
    clock: { now },
    timeZone: fixedTimeZone(timeZone),
    mainThread: { read: async () => mainId },
    runs: { get: () => undefined },
  });
  const options = new ProductionMessageOptions({
    chats,
    timeZone: fixedTimeZone(timeZone),
    ownerId: OWNER_ID,
    agentId: AGENT_ID,
    state: repository,
    registry,
    threads,
    commands,
    payloads,
    protector,
    clock: { now },
    mainThread: { read: async () => mainId },
    owed: () => owed,
    app: async (app, tool) =>
      app === "github" && tool === "create_issue" ? "在 GitHub 里新建 issue" : undefined,
  });
  let sequence = 0;
  const externalContent = new ContextExternalContent({
    configuration: { ownerId: OWNER_ID, agentId: AGENT_ID },
    state: repository,
    source: repository.runExecutionSource(OWNER_ID, AGENT_ID),
    clock: { now },
  });
  const ownerScope = new OwnerScopeAuthorization({
    configuration: { ownerId: OWNER_ID, agentId: AGENT_ID },
    externalContent,
    optionGrants: options,
    store: repository.authorizationStore(),
    audit: repository.auditLedger(),
    state: repository,
    source: repository.runExecutionSource(OWNER_ID, AGENT_ID),
    registry,
    clock: { now },
    ids: { next: (scope: string) => `${scope}:options:${++sequence}` },
    intentLifetimeMs: 600_000,
  });
  const adapter = new ProductThreadGatewayAdapter({
    messageOptions: options,
    repository: threads,
    commands,
    queries: new ThreadQueryService(threads),
    deletion: {} as never,
    clock: { now },
    changes: repository.storedChanges(),
  });
  const query = <T>(sql: string, ...parameters: unknown[]) => {
    const handle = openQualifiedDatabase(file);
    try {
      return handle.prepare(sql).all(...parameters) as T[];
    } finally {
      handle.close();
    }
  };
  const write = async (ref: string, content: string) => {
    await payloads.put(
      await protector.protect({
        ownerId: OWNER_ID,
        agentId: AGENT_ID,
        ref,
        contentType: "text/plain",
        dataClassification: "private",
        plaintext: new TextEncoder().encode(content),
        createdAt: now(),
      }),
    );
  };
  const text = async (ref: string) => {
    const payload = await payloads.get(ref as never);
    if (!payload) return undefined;
    return new TextDecoder().decode(
      await protector.unprotect({ ownerId: OWNER_ID, agentId: AGENT_ID, payload }),
    );
  };
  const main = await mainThread.ensure();
  mainId = main;
  const revision = async () => (await threads.read(OWNER_ID, AGENT_ID, main))?.revision ?? 0;
  let said = 0;
  const ownerSays = async (words: string, modelSelection?: RunModelSelection) => {
    said += 1;
    await write(`owner-words-${said}`, words);
    await commands.admitOwnerMessage({
      ...(modelSelection ? { modelSelection } : {}),
      ownerId: OWNER_ID,
      agentId: AGENT_ID,
      threadId: main,
      expectedThreadRevision: await revision(),
      sessionId: createSessionId("session-phone"),
      idempotencyKey: `owner-${said}`,
      contentRef: `owner-words-${said}` as never,
      sourceProofRef: "device:phone",
      dataClassification: "private",
      resultRef: `owner-words-${said}` as never,
      runId: createRunId(`run:owner-${said}`),
    });
    return createRunId(`run:owner-${said}`);
  };
  const answer = async (runId: ReturnType<typeof createRunId>, words: string) => {
    const turn = query<{ id: string }>("SELECT id FROM turns WHERE run_id = ?", runId)[0];
    if (!turn) throw new Error("turn missing");
    await write(`answer:${runId}`, words);
    await commands.commitAssistantMessage({
      ownerId: OWNER_ID,
      agentId: AGENT_ID,
      threadId: main,
      expectedThreadRevision: await revision(),
      turnId: turn.id as never,
      runId,
      idempotencyKey: `answer:${runId}`,
      contentRef: `answer:${runId}` as never,
      dataClassification: "private",
      resultRef: `answer:${runId}` as never,
    });
  };
  const offer = (
    runId: ReturnType<typeof createRunId>,
    listed: unknown,
    call = "call-1",
    proposal?: unknown,
    more: Record<string, unknown> = {},
  ) =>
    options.offer({
      runId,
      toolCallId: call,
      capabilityRef: "owner.options.offer",
      arguments: {
        options: listed,
        ...(proposal === undefined ? {} : { proposal }),
        ...more,
      } as never,
      dataClassification: "private",
      context: { threadId: main } as never,
    }) as Promise<{
      setId: string;
      proposal?: string;
      options: { optionId: string; label: string }[];
    }>;
  const recordOutcome = (
    runId: ReturnType<typeof createRunId>,
    args: Record<string, unknown>,
    call = "call-outcome",
  ) =>
    options.recordProposalOutcome({
      runId,
      toolCallId: call,
      capabilityRef: "owner.options.record-proposal-outcome",
      arguments: args as never,
      dataClassification: "private",
      context: { threadId: main } as never,
    });
  const offerDeletion = (
    runId: ReturnType<typeof createRunId>,
    args: Record<string, unknown>,
    threadId: string | undefined = main,
  ) =>
    new ProductionChatDeletionOffer({
      configuration: { ownerId: OWNER_ID, agentId: AGENT_ID },
      threads,
      store: repository.chatDeletions(),
      days: chats,
      buttons: options,
      timeZone: fixedTimeZone(timeZone),
      clock: { now },
    }).run({
      runId,
      toolCallId: "call-deletion",
      capabilityRef: "owner.chat.deletion.offer",
      arguments: args as never,
      dataClassification: "private",
      ...(threadId ? { context: { threadId } as never } : {}),
    });
  const detail = async () => {
    const result = await adapter.query({
      authentication: phone,
      query: {
        schemaVersion: THREAD_GATEWAY_SCHEMA_VERSION,
        kind: "query",
        type: "thread.detail",
        messageId: "detail-1",
        correlationId: "correlation-1",
        causationId: null,
        scope: { ownerId: OWNER_ID, agentId: AGENT_ID },
        authority,
        actor: { actorType: "owner", actorId: OWNER_ID },
        payload: { threadId: main, afterSequence: 0, limit: 100 },
      } as never,
    });
    return (result.payload as unknown as { messages: Record<string, unknown>[] }).messages;
  };
  let commandNumber = 0;
  const choose = async (messageId: string, setId: string, optionId: string, key?: string) => {
    commandNumber += 1;
    return adapter.execute({
      authentication: phone,
      command: {
        schemaVersion: THREAD_GATEWAY_SCHEMA_VERSION,
        kind: "command",
        type: "thread.option.choose",
        messageId: `choose-${commandNumber}`,
        correlationId: `correlation-choose-${commandNumber}`,
        causationId: null,
        scope: { ownerId: OWNER_ID, agentId: AGENT_ID },
        authority,
        actor: { actorType: "owner", actorId: OWNER_ID },
        idempotencyKey: key ?? `device-${commandNumber}`,
        payload: { threadId: main, messageId, setId, optionId },
      } as never,
    });
  };
  const agentMessage = async (runId: string) => {
    const message = (await detail()).find(
      (item) => item["runId"] === runId && item["role"] === "agent",
    );
    if (!message) throw new Error("answer missing");
    return message as { messageId: string; options: { items: Record<string, unknown>[] } | null };
  };
  const change = registry.forTool(CHANGE.tool);
  if (!change) throw new Error("change row missing");
  const authorize = (runId: string, text: string, call = "call-change") =>
    ownerScope.authorize(
      {
        runId: createRunId(runId),
        toolCallId: call,
        capabilityRef: change.capabilityRef as string,
        arguments: { text },
        dataClassification: "private",
        context: { threadId: main } as never,
      },
      change,
      async (_key, value) => value,
    );
  const chose = (runId: string, args: Record<string, unknown>, tool = CHANGE.tool) =>
    options.ownerChose(
      {
        runId: createRunId(runId),
        toolCallId: "call-chose",
        capabilityRef: change.capabilityRef as string,
        arguments: args as never,
        dataClassification: "private",
        context: { threadId: main } as never,
      },
      tool,
    );
  const owe = async (runId: ReturnType<typeof createRunId>) => {
    const said = query<{ id: string }>(
      "SELECT id FROM thread_messages WHERE run_id = ? AND role = 'owner'",
      runId,
    )[0]?.id;
    const recorded = await owed.run({
      runId,
      toolCallId: "call-owe",
      capabilityRef: "owner.owed.record",
      arguments: {
        what: "改一件事",
        missing: "改这件事",
        progress: "写好了要改成什么",
        owner_messages: [said],
        closest: [`tool:${CHANGE.tool}`],
        why_not: "当时还没有这样本事",
        still_wanted: "用户还想改",
      },
    } as never);
    return (recorded.value as { recorded: string }).recorded;
  };
  return {
    owe,
    chose,
    recordOutcome,
    board: (threadId: string = main) => options.proposalBoard(threadId),
    externalContent,
    main,
    ownerSays,
    answer,
    offer,
    offerDeletion,
    offerLaunch: (runId: ReturnType<typeof createRunId>, call = "call-launch") =>
      options.offerLaunch(
        {
          runId,
          toolCallId: call,
          capabilityRef: "owner.mail.send",
          arguments: {} as never,
          dataClassification: "private",
          context: { threadId: main } as never,
        },
        "delete_chats",
      ),
    retireLaunch: () => {
      const handle = openQualifiedDatabase(file);
      try {
        handle
          .prepare(
            `UPDATE product_state_records
             SET value_json = replace(value_json, 'delete_chats', 'connect_gmail')
             WHERE value_json LIKE '%launch:delete_chats%'`,
          )
          .run();
      } finally {
        handle.close();
      }
    },
    detail,
    choose,
    agentMessage,
    forgetRound: (runId: string) => {
      const handle = openQualifiedDatabase(file);
      try {
        handle.pragma("foreign_keys = OFF");
        handle.prepare("DELETE FROM thread_messages WHERE run_id = ?").run(runId);
      } finally {
        handle.close();
      }
    },
    modelOf: async (runId: string) =>
      (await repository.runExecutionSource(OWNER_ID, AGENT_ID).read(createRunId(runId)))
        ?.modelSelection,
    authorize,
    text,
    query,
  };
}

describe("options under her messages", () => {
  useSqliteContractExecution("direct");
  afterEach(async () => {
    await Promise.all(closers.splice(0).map((close) => close()));
    await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
  });

  it("[OPTIONS-1] shows her next steps under her answer and sends a plain option as the owner's words", async () => {
    const f: Fixture = await fixture();
    const run = await f.ownerSays("新 iPhone 什么时候发售");
    const offered = await f.offer(run, [
      { label: "查哪家最便宜" },
      { label: "发售前一天提醒我", reason: "你说过想第一时间买" },
    ]);
    await f.answer(run, "9 月 19 日发售。");
    const message = await f.agentMessage(run);
    expect(message.options?.items).toEqual([
      {
        optionId: "o1",
        label: "查哪家最便宜",
        reason: null,
        action: null,
        ownerPresence: false,
        launch: null,
        chatDeletion: null,
        state: "open",
      },
      {
        optionId: "o2",
        label: "发售前一天提醒我",
        reason: "你说过想第一时间买",
        action: null,
        ownerPresence: false,
        launch: null,
        chatDeletion: null,
        state: "open",
      },
    ]);
    const result = await f.choose(message.messageId, offered.setId, "o1");
    expect(result.kind).toBe("result");
    const chosen = (await f.detail()).filter((item) => item["chosenFrom"] !== null);
    expect(chosen).toHaveLength(1);
    expect(chosen[0]).toMatchObject({
      role: "owner",
      chosenFrom: { setId: offered.setId, optionId: "o1" },
    });
    expect(await f.text(chosen[0]?.["contentRef"] as string)).toBe("查哪家最便宜");
    expect(f.query("SELECT 1 FROM runs WHERE id LIKE 'run:option:%'")).toHaveLength(1);
    expect((await f.agentMessage(run)).options?.items.map(({ state }) => state)).toEqual([
      "open",
      "open",
    ]);
  });

  it("[OPTIONS-MODEL-1] answers a tapped option with the model and depth the owner chose for the conversation", async () => {
    const f: Fixture = await fixture();
    const chosen = { modelRef: "opencode-go-flash", thinkingLevel: "low" } as const;
    const run = await f.ownerSays("新 iPhone 什么时候发售", chosen);
    const offered = await f.offer(run, [{ label: "查哪家最便宜" }]);
    await f.answer(run, "9 月 19 日发售。");
    const message = await f.agentMessage(run);
    expect((await f.choose(message.messageId, offered.setId, "o1")).kind).toBe("result");
    const [tapped] = f.query<{ id: string }>("SELECT id FROM runs WHERE id LIKE 'run:option:%'");
    expect(await f.modelOf(tapped?.id as string)).toEqual({ ...chosen, inherited: true });
  });

  it("[OPTIONS-MODEL-2] leaves a tapped option on the server default when the owner never chose a model", async () => {
    const f: Fixture = await fixture();
    const run = await f.ownerSays("新 iPhone 什么时候发售");
    const offered = await f.offer(run, [{ label: "查哪家最便宜" }]);
    await f.answer(run, "9 月 19 日发售。");
    const message = await f.agentMessage(run);
    expect((await f.choose(message.messageId, offered.setId, "o1")).kind).toBe("result");
    const [tapped] = f.query<{ id: string }>("SELECT id FROM runs WHERE id LIKE 'run:option:%'");
    expect(await f.modelOf(tapped?.id as string)).toBeUndefined();
  });

  it("[OPTIONS-LAUNCH-2] shows a button that opens the deletion sheet for the rounds it found, and deletes nothing itself", async () => {
    const f: Fixture = await fixture();
    const checkup = await f.ownerSays("体检报告说尿酸偏高");
    await f.answer(checkup, "少喝啤酒。");
    const weather = await f.ownerSays("明天几度");
    await f.answer(weather, "十二度。");
    const run = await f.ownerSays("把聊体检的删掉");
    const before = await f.detail();
    const place = (runId: string, role: string) => {
      const found = before.find((item) => item["runId"] === runId && item["role"] === role);
      return { conversationId: f.main, sequence: found?.["sequence"] };
    };
    expect(await f.offerDeletion(run, { rounds: [place(checkup, "agent")] })).toEqual({
      shown: true,
      rounds: 1,
    });
    await f.answer(run, "找到今天聊体检的那一轮，点下面的按钮看看。");
    const message = await f.agentMessage(run);
    expect(message.options?.items).toMatchObject([
      {
        optionId: "launch:delete_chats",
        label: "看看会删掉什么",
        action: null,
        launch: "delete_chats",
        chatDeletion: { threadId: f.main, days: null },
        state: "open",
      },
    ]);
    const picked = message.options?.items[0]?.["chatDeletion"] as { messageIds: string[] };
    const named = (await f.detail()).filter(({ messageId }) =>
      picked.messageIds.includes(messageId as string),
    );
    expect(named.map(({ runId }) => runId)).toEqual([checkup]);
    expect((await f.detail()).length).toBe(before.length + 1);
    f.forgetRound(checkup);
    expect((await f.agentMessage(run)).options?.items[0]).toMatchObject({
      launch: "delete_chats",
      chatDeletion: null,
      state: "stale",
    });
  });

  it("[OPTIONS-LAUNCH-3] takes whole days as the owner lives them, together with single rounds", async () => {
    const f: Fixture = await fixture([], "Asia/Tokyo");
    const first = await f.ownerSays("早上好");
    await f.answer(first, "早。");
    const run = await f.ownerSays("今天的都删了吧");
    expect(await f.offerDeletion(run, { days: ["2026-11-25", "2026-11-25"] })).toEqual({
      shown: true,
      rounds: 2,
    });
    await f.answer(run, "今天两轮，点下面的按钮看看。");
    expect((await f.agentMessage(run)).options?.items[0]).toMatchObject({
      chatDeletion: {
        threadId: null,
        messageIds: [],
        days: { dates: ["2026-11-25"], timeZone: "Asia/Tokyo", until: START },
      },
      state: "open",
    });
  });

  it("[OPTIONS-LAUNCH-4][reverse] puts up no button for places that hold no chat or for a malformed ask", async () => {
    const f: Fixture = await fixture();
    const run = await f.ownerSays("把聊体检的删掉");
    const refused = (args: Record<string, unknown>, code: string) =>
      expect(f.offerDeletion(run, args)).rejects.toMatchObject({ code });
    await refused({}, "CHAT_DELETION_OFFER_INPUT_INVALID");
    await refused({ rounds: [], days: [] }, "CHAT_DELETION_OFFER_INPUT_INVALID");
    await refused({ days: ["昨天"] }, "CHAT_DELETION_OFFER_INPUT_INVALID");
    await refused({ rounds: "all" }, "CHAT_DELETION_OFFER_INPUT_INVALID");
    await refused({ rounds: [null] }, "CHAT_DELETION_OFFER_INPUT_INVALID");
    await refused(
      { rounds: [{ conversationId: f.main, sequence: 0 }] },
      "CHAT_DELETION_OFFER_INPUT_INVALID",
    );
    await refused({ days: ["2026-11-25"], all: true }, "CHAT_DELETION_OFFER_INPUT_INVALID");
    await refused({ days: ["2026-11-24"] }, "CHAT_DELETION_OFFER_NOT_FOUND");
    await refused(
      { rounds: [{ conversationId: f.main, sequence: 99 }] },
      "CHAT_DELETION_OFFER_NOT_FOUND",
    );
    await refused(
      { rounds: [{ conversationId: "thread:elsewhere", sequence: 1 }] },
      "CHAT_DELETION_OFFER_NOT_FOUND",
    );
    await f.answer(run, "没找到聊体检的。");
    expect((await f.agentMessage(run)).options ?? null).toBeNull();
  });

  it("[OPTIONS-LAUNCH-1][reverse] a button from before that no longer leads anywhere is not shown", async () => {
    const f: Fixture = await fixture();
    const run = await f.ownerSays("给田中发封邮件");
    expect(await f.offerLaunch(run)).toBe(true);
    await f.answer(run, "发信需要先授权。");
    expect((await f.agentMessage(run)).options?.items.map(({ launch }) => launch)).toEqual([
      "delete_chats",
    ]);
    f.retireLaunch();
    expect((await f.agentMessage(run)).options).toBeNull();
  });

  it("[OPTIONS-LAUNCH-2] shows no button when a run has no launch offer", async () => {
    const f: Fixture = await fixture();
    const run = await f.ownerSays("今天天气");
    await f.answer(run, "晴。");
    const message = await f.agentMessage(run);
    expect(message.options).toBeNull();
  });

  it("[OPTIONS-2] gives no options when she offers none", async () => {
    const f = await fixture();
    const run = await f.ownerSays("好的谢谢");
    await f.answer(run, "不客气。");
    expect((await f.agentMessage(run)).options).toBeNull();
    expect((await f.detail()).every((item) => item["chosenFrom"] === null)).toBe(true);
  });

  it("[OPTIONS-9] sends a plain option once when the phone lost the answer and tapped again with the same key", async () => {
    const f = await fixture();
    const run = await f.ownerSays("新 iPhone 什么时候发售");
    const offered = await f.offer(run, [{ label: "查哪家最便宜" }]);
    await f.answer(run, "9 月 19 日发售。");
    const message = await f.agentMessage(run);
    const tap = () => f.choose(message.messageId, offered.setId, "o1", "device-option-same");
    expect((await tap()).kind).toBe("result");
    expect((await tap()).kind).toBe("result");
    expect((await f.detail()).filter((item) => item["chosenFrom"] !== null)).toHaveLength(1);
    expect(f.query("SELECT 1 FROM runs WHERE id LIKE 'run:option:%'")).toHaveLength(1);
  });

  it("[OPTIONS-3] labels an action from its real arguments, runs it once for two taps, and lets exactly those arguments through", async () => {
    const f = await fixture();
    const run = await f.ownerSays("工作日晚上别推送了");
    const offered = await f.offer(run, [
      {
        label: "好的",
        action: { tool: CHANGE.tool, arguments: { text: "工作日晚上十点后不推送" } },
      },
    ]);
    await f.answer(run, "要我这么改吗？");
    const message = await f.agentMessage(run);
    expect(message.options?.items[0]).toMatchObject({
      label: "改一件事: 工作日晚上十点后不推送",
      action: { tool: CHANGE.tool },
      state: "open",
    });
    expect((await f.choose(message.messageId, offered.setId, "o1", "tap-1")).kind).toBe("result");
    expect((await f.choose(message.messageId, offered.setId, "o1", "tap-2")).kind).toBe("result");
    const runs = f.query<{ id: string }>("SELECT id FROM runs WHERE id LIKE 'run:option:%'");
    expect(runs).toHaveLength(1);
    const chosenRun = runs[0]?.id as string;
    expect((await f.agentMessage(run)).options?.items[0]?.["state"]).toBe("chosen");
    await f.externalContent.mark(createRunId(chosenRun), "mail_read");
    const changed = await f.authorize(chosenRun, "工作日晚上九点后不推送", "call-changed");
    expect(changed.decision).not.toBe("ALLOW");
    const exact = await f.authorize(chosenRun, "工作日晚上十点后不推送", "call-exact");
    expect(exact.decision).toBe("ALLOW");
    const again = await f.authorize(chosenRun, "工作日晚上十点后不推送", "call-again");
    expect(again.decision).not.toBe("ALLOW");
  });

  it("[I-261229-wbcy] a button for a device or a connected app says what it does, without any program name", async () => {
    const f = await fixture();
    const run = await f.ownerSays("那你就放出授权卡给我，我来授权");
    await f.offer(run, [
      {
        label: "记进日历",
        reason: "按你说的时间记",
        action: {
          tool: "device_action",
          arguments: {
            action: "calendar.create",
            device: "dev_R-qEPfYkAH5m01RBKZz1lw",
            arguments: {
              title: "面试",
              start: "2026-12-30T10:00",
              end: "2026-12-30T11:00",
            },
          },
        },
      },
      {
        label: "记成一条",
        action: {
          tool: "app_action",
          arguments: {
            action: "call",
            app: "github",
            tool: "create_issue",
            arguments: { title: "授权卡" },
          },
        },
      },
      {
        label: "别的应用",
        action: {
          tool: "app_action",
          arguments: { action: "call", app: "gone", tool: "delete_repository", arguments: {} },
        },
      },
    ]);
    await f.answer(run, "选好文件夹就能找。");
    const items = (await f.agentMessage(run)).options?.items ?? [];
    expect(items.map(({ label }) => label)).toEqual([
      expect.stringMatching(/^新建日程“面试”：/u),
      "在 GitHub 里新建 issue",
      "用连接的应用做事",
    ]);
    const spoken = items.map((item) => (item["action"] as { summary: string }).summary);
    expect(spoken[0]).toMatch(/^新建日程“面试”：.+。按你说的时间记$/u);
    for (const text of spoken)
      expect(text).not.toMatch(/calendar\.create|dev_|create_issue|delete_rep/u);
  });

  it("[OPTIONS-NO-FACE-1] shows an ordinary action option as one tap with no owner-presence step and accepts the tap without a confirmation signature", async () => {
    const f = await fixture();
    const run = await f.ownerSays("工作日晚上别推送了");
    const offered = await f.offer(run, [
      {
        label: "好的",
        action: { tool: CHANGE.tool, arguments: { text: "工作日晚上十点后不推送" } },
      },
      { label: "再想想" },
    ]);
    await f.answer(run, "要我这么改吗？");
    const message = await f.agentMessage(run);
    expect(message.options?.items.map((item) => item["ownerPresence"])).toEqual([false, false]);
    expect((await f.choose(message.messageId, offered.setId, "o1", "tap-no-face")).kind).toBe(
      "result",
    );
  });

  it("[OPTIONS-FACE-1] shows a high-stakes action option as needing presence and refuses a tap that lacks it", async () => {
    const pay: ToolActionRow = {
      ...CHANGE,
      tool: "pay_demo",
      capabilityRef: "owner.demo.pay",
      actionKind: "PURCHASE_OR_FUNDS",
      undo: "none",
      reversible: false,
      sideEffect: "irreversible",
    };
    const f = await fixture([pay]);
    const run = await f.ownerSays("帮我付款");
    const offered = await f.offer(run, [
      { label: "付", action: { tool: "pay_demo", arguments: { text: "付 1000 日元" } } },
    ]);
    await f.answer(run, "要付吗？");
    const message = await f.agentMessage(run);
    expect(message.options?.items[0]?.["ownerPresence"]).toBe(true);
    await expect(f.choose(message.messageId, offered.setId, "o1", "tap-pay")).rejects.toThrow(
      "OPTION_OWNER_PRESENCE_REQUIRED",
    );
    expect(f.query("SELECT 1 FROM runs WHERE id LIKE 'run:option:%'")).toEqual([]);
  });

  it("[OPTIONS-NO-FACE-2] asks for owner presence only when the action itself is high-stakes", () => {
    const base: ToolActionRow = CHANGE;
    expect(optionActionNeedsPresence(base)).toBe(false);
    expect(optionActionNeedsPresence({ ...base, actionKind: "PURCHASE_OR_FUNDS" })).toBe(true);
    expect(optionActionNeedsPresence({ ...base, actionKind: "CREDENTIAL_OR_ACCESS" })).toBe(true);
    expect(optionActionNeedsPresence({ ...base, actionKind: "DELETE", reversible: false })).toBe(
      true,
    );
    expect(optionActionNeedsPresence({ ...base, actionKind: "DELETE", reversible: true })).toBe(
      false,
    );
    expect(optionActionNeedsPresence({ ...base, disclosure: "public" })).toBe(true);
    expect(optionActionNeedsPresence({ ...base, ownerPresenceRequired: true })).toBe(true);
    expect(optionActionNeedsPresence(undefined)).toBe(true);
  });

  it("[OPTIONS-4] greys out an action once the owner typed something else, and refuses a late tap", async () => {
    const f = await fixture();
    const run = await f.ownerSays("帮我改一下");
    const offered = await f.offer(run, [
      { label: "x", action: { tool: CHANGE.tool, arguments: { text: "周末不推送" } } },
      { label: "再想想" },
    ]);
    await f.answer(run, "这样可以吗？");
    await f.ownerSays("算了，换个话题");
    const message = await f.agentMessage(run);
    expect(message.options?.items.map(({ state }) => state)).toEqual(["stale", "open"]);
    const late = await f.choose(message.messageId, offered.setId, "o1");
    expect(late.kind).toBe("conflict");
    expect(f.query("SELECT 1 FROM runs WHERE id LIKE 'run:option:%'")).toEqual([]);
  });

  it("[ADR-0377] a button for an owed thing still works after the owner talked about something else, as the owner's words instead of a prior yes to the action", async () => {
    const f = await fixture();
    const run = await f.ownerSays("帮我改一件事");
    const item = await f.owe(run);
    const offered = await f.offer(run, [
      {
        label: "x",
        action: { tool: CHANGE.tool, arguments: { text: "周末不推送" } },
        owed: { item, because: `tool:${CHANGE.tool}` },
      },
      { label: "y", action: { tool: CHANGE.tool, arguments: { text: "晚上不推送" } } },
    ]);
    await f.answer(run, "现在能办了，还要吗？");
    await f.ownerSays("算了，换个话题");
    const message = await f.agentMessage(run);
    expect(message.options?.items.map(({ state }) => state)).toEqual(["open", "stale"]);
    const late = await f.choose(message.messageId, offered.setId, "o1");
    expect(late.kind).not.toBe("conflict");
    const [chosen] = f.query<{ id: string }>("SELECT id FROM runs WHERE id LIKE 'run:option:%'");
    expect(await f.chose(chosen?.id ?? "", { text: "周末不推送" })).toBe(false);
    expect(f.query("SELECT status FROM owed_things")).toEqual([{ status: "doing" }]);
    const again = await f.agentMessage(run);
    expect(again.options?.items[0]?.["state"]).toBe("stale");
  });

  it("[OPTIONS-6] refuses options that name a read-only or unknown tool", async () => {
    const f = await fixture();
    const run = await f.ownerSays("你好");
    await expect(
      f.offer(run, [{ label: "x", action: { tool: "mail_read", arguments: { threadId: "t" } } }]),
    ).rejects.toBeInstanceOf(OfferOptionsInputError);
    await expect(
      f.offer(run, [{ label: "x", action: { tool: "nope", arguments: {} } }]),
    ).rejects.toBeInstanceOf(OfferOptionsInputError);
    await expect(f.offer(run, [])).rejects.toBeInstanceOf(OfferOptionsInputError);
  });

  it("[I-270102-wtfv] refuses to hand unfinished looking back as a button, on any device, and still takes a short choice in words", async () => {
    const f = await fixture();
    const run = await f.ownerSays("帮我在外卖 App 里买一杯五块钱以下的美式");
    const looking = DEVICE_ACTION_REGISTRY.names().filter(
      (name) => DEVICE_ACTION_REGISTRY.get(name)?.actionKind === "READ",
    );
    expect(looking).toContain("phone_apps.look_up");
    for (const action of looking)
      await expect(
        f.offer(run, [
          {
            label: "就买这杯",
            action: {
              tool: "device_action",
              arguments: {
                action,
                arguments: { app: "外卖", goal: "继续上一页，一直点到付款确认页", minutes: 3 },
              },
            },
          },
        ]),
        action,
      ).rejects.toBeInstanceOf(OfferOptionsInputError);
    await f.offer(run, [{ label: "就买这杯" }, { label: "换一家" }]);
    await f.answer(run, "找到一杯 4.33 元的美式。");
    const items = (await f.agentMessage(run)).options?.items ?? [];
    expect(items.map(({ label }) => label)).toEqual(["就买这杯", "换一家"]);
  });

  it("[ADR-0421] takes at most three options and hands more back instead of dropping any", async () => {
    const f = await fixture();
    const run = await f.ownerSays("这两张图给个标题");
    const labels = ["采用标题一", "采用标题二", "两张都采用", "先讲讲标题一"];
    await expect(
      f.offer(
        run,
        labels.map((label) => ({ label })),
      ),
    ).rejects.toBeInstanceOf(OfferOptionsInputError);
    expect(f.query("SELECT 1 FROM runs WHERE id LIKE 'run:option:%'")).toEqual([]);
    const offered = await f.offer(
      run,
      labels.slice(0, 3).map((label) => ({ label })),
      "call-2",
    );
    expect(offered.options.map(({ label }) => label)).toEqual(labels.slice(0, 3));
  });

  it("[ADR-0421] shows no button that only declines, not even under an older set that had one, and refuses the model's own", async () => {
    const f = await fixture();
    const run = await f.ownerSays("这两张图给个标题");
    const offered = await f.offer(run, [{ label: "采用标题一" }, { label: "采用标题二" }]);
    expect(offered.options.map(({ label }) => label)).toEqual(["采用标题一", "采用标题二"]);
    await f.answer(run, "两个标题写好了。");
    f.query(
      "UPDATE product_state_records SET value_json = json_set(value_json, '$.decline', '都不要') WHERE key LIKE 'message-options:set:%' RETURNING key",
    );
    const message = await f.agentMessage(run);
    expect(message.options?.items.map(({ label }) => label)).toEqual(["采用标题一", "采用标题二"]);
    await expect(
      f.offer(run, [{ label: "采用标题一" }], "call-2", undefined, { decline: "都不要" }),
    ).rejects.toBeInstanceOf(OfferOptionsInputError);
  });

  it("[ADR-0421] refuses two options whose buttons would read the same", async () => {
    const f = await fixture();
    const run = await f.ownerSays("这两张图给个标题");
    await expect(
      f.offer(run, [{ label: "采用标题" }, { label: "采用标题" }]),
    ).rejects.toBeInstanceOf(OfferOptionsInputError);
  });

  it("[ADR-0421] still shows every option of an older set that had more than three", async () => {
    const f = await fixture();
    const run = await f.ownerSays("这两张图给个标题");
    await f.offer(run, [{ label: "采用标题一" }]);
    await f.answer(run, "两个标题写好了。");
    const labels = ["一", "二", "三", "四", "五", "六"];
    f.query(
      "UPDATE product_state_records SET value_json = json_set(value_json, '$.items', json(?)) WHERE key LIKE 'message-options:set:%' RETURNING key",
      JSON.stringify(
        labels.map((label, index) => ({
          optionId: `o${index + 1}`,
          label,
          reason: null,
          action: null,
        })),
      ),
    );
    const message = await f.agentMessage(run);
    expect(message.options?.items.map(({ label }) => label)).toEqual(labels);
  });

  it("[OPTIONS-7] rejects a tap on a set that is not under that message", async () => {
    const f = await fixture();
    const run = await f.ownerSays("你好");
    await f.answer(run, "你好呀");
    const message = await f.agentMessage(run);
    await expect(f.choose(message.messageId, "set:missing", "o1")).rejects.toMatchObject({
      code: PORT_ERROR_CODES.NOT_FOUND,
    });
  });

  it("[OPTIONS-8] counts a tapped action as the owner's own only in the run the tap started and only with the arguments shown", async () => {
    const f = await fixture();
    const run = await f.ownerSays("入管局的邮件别漏了");
    const shown = { text: "入管局的邮件别漏了", category: "rule" };
    const offered = await f.offer(run, [
      { label: "记下", action: { tool: CHANGE.tool, arguments: shown } },
    ]);
    await f.answer(run, "要我以后一律提醒你入管局的邮件吗？");
    expect(await f.chose(run, shown)).toBe(false);
    const message = await f.agentMessage(run);
    await f.choose(message.messageId, offered.setId, "o1");
    const chosenRun = f.query<{ id: string }>("SELECT id FROM runs WHERE id LIKE 'run:option:%'")[0]
      ?.id as string;
    expect(await f.chose(chosenRun, shown)).toBe(true);
    expect(await f.chose(chosenRun, { ...shown, category: "other" })).toBe(false);
    expect(await f.chose(chosenRun, shown, "reminder_create")).toBe(false);
    expect(await f.chose(run, shown)).toBe(false);
  });

  const SLEEP = {
    summary: "每天早上给你发一份睡眠报告",
    basis: "你这周三次说睡不好，睡眠数据也接上了",
  };

  it("[PROPOSAL-1] records a proposal, shows it as unanswered and keeps an offer without a proposal out of the record", async () => {
    const f: Fixture = await fixture();
    expect(await f.board()).toBeUndefined();
    const plain = await f.ownerSays("新 iPhone 什么时候发售");
    await f.offer(plain, [{ label: "查哪家最便宜" }]);
    expect(await f.board()).toBeUndefined();
    const run = await f.ownerSays("我又没睡好");
    const offered = await f.offer(run, [{ label: "好" }], "call-2", SLEEP);
    expect(offered.proposal).toMatch(/^p-[0-9a-f]{10}$/u);
    const board = await f.board();
    expect(board).toContain(`[${offered.proposal}] 2026-11-25 提议：“${SLEEP.summary}”`);
    expect(board).toContain(`依据：“${SLEEP.basis}”`);
    expect(board).toContain("用户没点，也没用文字回应，当作这次不要，不追问。");
    expect(await f.board("thread:subthread-elsewhere")).toBeUndefined();
  });

  it("[I-261215-gshp] 提议记录的日期按用户时区算：UTC 0 点在洛杉矶还是前一天", async () => {
    const f: Fixture = await fixture([], "America/Los_Angeles");
    const run = await f.ownerSays("我又没睡好");
    const offered = await f.offer(run, [{ label: "好" }], "call-2", SLEEP);
    const board = await f.board();
    expect(board).toContain(`[${offered.proposal}] 2026-11-24 提议：`);
    expect(board).not.toContain("2026-11-25");
  });

  it("[PROPOSAL-2] refuses a proposal with no basis and keeps the offer and the record empty", async () => {
    const f: Fixture = await fixture();
    const run = await f.ownerSays("我又没睡好");
    await expect(
      f.offer(run, [{ label: "好" }], "call-1", { summary: SLEEP.summary, basis: "  " }),
    ).rejects.toMatchObject({ code: "PROPOSAL_INPUT_INVALID" });
    await expect(
      f.offer(run, [{ label: "好" }], "call-2", { summary: SLEEP.summary }),
    ).rejects.toMatchObject({ code: "PROPOSAL_INPUT_INVALID" });
    expect(await f.board()).toBeUndefined();
  });

  it("[PROPOSAL-3] counts a proposal the owner passed over as not wanted this time, without asking again", async () => {
    const f: Fixture = await fixture();
    const run = await f.ownerSays("我又没睡好");
    await f.offer(run, [{ label: "好" }], "call-1", SLEEP);
    await f.answer(run, "要不要我每天早上发睡眠报告？");
    await f.ownerSays("明天天气怎么样");
    expect(await f.board()).toContain("当作这次不要，不追问。");
  });

  it("[PROPOSAL-4] drops an accepted proposal from the record and keeps one whose plain option has no verdict", async () => {
    const f: Fixture = await fixture();
    const first = await f.ownerSays("我又没睡好");
    const sleep = await f.offer(first, [{ label: "换个时间" }], "call-1", SLEEP);
    await f.answer(first, "要不要我每天早上发睡眠报告？");
    await f.choose((await f.agentMessage(first)).messageId, sleep.setId, "o1");
    const board = await f.board();
    expect(board).toContain("用户点了选项“换个时间”，还没有定论。");
    const second = await f.ownerSays("晚上八点吧");
    const evening = await f.offer(
      second,
      [
        {
          label: "好",
          action: { tool: CHANGE.tool, arguments: { text: "每晚八点发睡眠报告" } },
        },
      ],
      "call-2",
      { summary: "每晚八点发睡眠报告", basis: "你说晚上八点" },
    );
    await f.answer(second, "那就每晚八点？");
    await f.choose((await f.agentMessage(second)).messageId, evening.setId, "o1");
    const after = await f.board();
    expect(after).not.toContain("每晚八点发睡眠报告");
    expect(after).toContain(SLEEP.summary);
  });

  it("[PROPOSAL-5] lets the model record a rejection from the owner's words, but not overrule a button", async () => {
    const f: Fixture = await fixture();
    const run = await f.ownerSays("我又没睡好");
    const offered = await f.offer(run, [{ label: "好" }], "call-1", SLEEP);
    await f.answer(run, "要不要我每天早上发睡眠报告？");
    const next = await f.ownerSays("不用，我不想被打扰");
    await f.recordOutcome(next, {
      proposal: offered.proposal,
      outcome: "rejected",
      note: "主人说不想被打扰",
    });
    expect(await f.board()).toContain("用户用文字拒绝了（你当时记的：主人说不想被打扰）。");
    await expect(
      f.recordOutcome(next, { proposal: "p-0000000000", outcome: "rejected", note: "x" }, "call-x"),
    ).rejects.toMatchObject({ code: "PROPOSAL_OUTCOME_INVALID" });
    await expect(
      f.recordOutcome(next, { proposal: offered.proposal, outcome: "later", note: "x" }, "call-y"),
    ).rejects.toMatchObject({ code: "PROPOSAL_OUTCOME_INVALID" });
    const other = await f.ownerSays("我又没睡好");
    const second = await f.offer(
      other,
      [{ label: "好", action: { tool: CHANGE.tool, arguments: { text: "每晚提醒你早睡" } } }],
      "call-3",
      { summary: "提醒你早睡", basis: "你又没睡好" },
    );
    await f.answer(other, "要不要提醒你早睡？");
    await f.choose((await f.agentMessage(other)).messageId, second.setId, "o1");
    await expect(
      f.recordOutcome(
        other,
        { proposal: second.proposal, outcome: "rejected", note: "主人不要" },
        "call-z",
      ),
    ).rejects.toMatchObject({ code: "PROPOSAL_OUTCOME_INVALID" });
  });

  it("[PROPOSAL-6] leaves a proposal replaced in the same run off the record", async () => {
    const f: Fixture = await fixture();
    const run = await f.ownerSays("我又没睡好");
    await f.offer(run, [{ label: "好" }], "call-1", SLEEP);
    await f.offer(run, [{ label: "好" }], "call-2", { summary: "提醒你早睡", basis: "你又没睡好" });
    const board = await f.board();
    expect(board).toContain("提醒你早睡");
    expect(board).not.toContain(SLEEP.summary);
    await f.offer(run, [{ label: "好" }], "call-3");
    expect(await f.board()).toBeUndefined();
  });

  it("[PROPOSAL-8] brings a proposal back on the record when the owner takes back a yes", async () => {
    const f: Fixture = await fixture();
    const run = await f.ownerSays("我又没睡好");
    const offered = await f.offer(run, [{ label: "好" }], "call-1", SLEEP);
    await f.answer(run, "要不要我每天早上发睡眠报告？");
    const yes = await f.ownerSays("好啊");
    await f.recordOutcome(yes, {
      proposal: offered.proposal,
      outcome: "accepted",
      note: "主人说好",
    });
    expect(await f.board()).toBeUndefined();
    const no = await f.ownerSays("算了，还是不要了");
    await f.recordOutcome(no, {
      proposal: offered.proposal,
      outcome: "rejected",
      note: "主人反悔",
    });
    expect(await f.board()).toContain("用户用文字拒绝了（你当时记的：主人反悔）。");
  });

  it("[PROPOSAL-7] keeps a proposal on the record when the same offer is replayed after a restart", async () => {
    const f: Fixture = await fixture();
    const run = await f.ownerSays("我又没睡好");
    const first = await f.offer(run, [{ label: "好" }], "call-1", SLEEP);
    const replayed = await f.offer(run, [{ label: "好" }], "call-1", SLEEP);
    expect(replayed.proposal).toBe(first.proposal);
    const board = await f.board();
    expect(board).toContain(SLEEP.summary);
    expect(board).toContain("用户没点，也没用文字回应，当作这次不要，不追问。");
  });
});
