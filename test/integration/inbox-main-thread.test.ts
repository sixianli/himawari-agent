import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  claimFromRunExecutionLease,
  DEFAULT_MEMORY_ATTRIBUTES,
  fixedTimeZone,
  type MemoryReminder,
  type PayloadProtectorPort,
  RunAccount,
  type RuntimeSteerNote,
  ThreadCommandService,
} from "@himawari-agent/application";
import {
  createAgentId,
  createAuthorityLeaseId,
  createDeploymentId,
  createMemoryId,
  createOwnerId,
  createRunExecutionLeaseId,
  createRunId,
  createSessionId,
  type ProductAuthorityFence,
} from "@himawari-agent/domain";
import { gatewayV2MessageSchema } from "@himawari-agent/gateway-contracts";
import {
  openQualifiedDatabase,
  SqliteProductStateRepository,
} from "@himawari-agent/persistence-sqlite";
import { copyMigratedDatabase } from "@himawari-agent/persistence-sqlite/test-support";
import {
  INBOX_DEVICE_LATE_READS_PREFACE,
  INBOX_EVENTS_ASK_ONE,
  INBOX_EVENTS_PREFACE,
  INBOX_OWNER_ACTION_PREFACE,
  INBOX_OWNER_MAIL_AGAIN,
  INBOX_OWNER_MAIL_PREFACE,
  INBOX_UNTOLD_RESULTS_PREFACE,
} from "@himawari-agent/prompt-catalog";
import { createReferenceAdapterSet } from "@himawari-agent/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ActionEntryDescriber } from "../../apps/agent-service/src/action-entry-details.ts";
import { actionThingReaders } from "../../apps/agent-service/src/action-things.ts";
import {
  ContextExternalContent,
  externalEventOrigin,
} from "../../apps/agent-service/src/context-external-content.ts";
import { ModelRouteMonitor } from "../../apps/agent-service/src/model-route-monitor.ts";
import {
  type Ability,
  type AbilityAppConnections,
  appAbilitySource,
  builtInAbilitySources,
  ProductionAbilities,
} from "../../apps/agent-service/src/production-abilities.ts";
import { ProductionActionTryUndo } from "../../apps/agent-service/src/production-action-control.ts";
import { ProductionApprovalAnswers } from "../../apps/agent-service/src/production-approval-answers.ts";
import { ProductionBrowserHandOvers } from "../../apps/agent-service/src/production-browser-hand-overs.ts";
import { ProductionDeviceLateReads } from "../../apps/agent-service/src/production-device-late-reads.ts";
import { ProductionInbox } from "../../apps/agent-service/src/production-inbox.ts";
import { makeWayAfter } from "../../apps/agent-service/src/production-inbox-composition.ts";
import {
  InboxRunRegistry,
  ProductionInboxDelivery,
} from "../../apps/agent-service/src/production-inbox-delivery.ts";
import { ProductionInboxUnhandledBoard } from "../../apps/agent-service/src/production-inbox-unhandled-board.ts";
import { ProductionInboxWorker } from "../../apps/agent-service/src/production-inbox-worker.ts";
import {
  MacChromeCards,
  type WaitingForMac,
} from "../../apps/agent-service/src/production-mac-chrome-cards.ts";
import { ProductionMailRead } from "../../apps/agent-service/src/production-mail-read.ts";
import { ProductionMainThread } from "../../apps/agent-service/src/production-main-thread.ts";
import {
  MEMORY_SAVED_EVENT_KIND,
  ProductionMemoryInbox,
} from "../../apps/agent-service/src/production-memory-inbox.ts";
import {
  OfferOptionsInputError,
  ProductionMessageOptions,
} from "../../apps/agent-service/src/production-message-options.ts";
import {
  MissedRecordInputError,
  ProductionMissedRecords,
} from "../../apps/agent-service/src/production-missed-records.ts";
import {
  OWED_RECORD_CAPABILITY_REF,
  OWED_UPDATE_CAPABILITY_REF,
  OwedInputError,
  ProductionOwed,
} from "../../apps/agent-service/src/production-owed.ts";
import { ProductionOwedControl } from "../../apps/agent-service/src/production-owed-control.ts";
import { ProductionOwnMailbox } from "../../apps/agent-service/src/production-own-mailbox.ts";
import { ProductionOwnerLetters } from "../../apps/agent-service/src/production-owner-letters.ts";
import { ProductionPasswordAsks } from "../../apps/agent-service/src/production-password-asks.ts";
import {
  phoneCallPlaceDescriptor,
  phoneCallStopDescriptor,
} from "../../apps/agent-service/src/production-phone-call-tool.ts";
import { ProductionProposals } from "../../apps/agent-service/src/production-proposals.ts";
import {
  ProductionReminderInbox,
  REMINDER_EVENT_KIND,
  reminderMessageId,
} from "../../apps/agent-service/src/production-reminder-inbox.ts";
import {
  ProductionReviews,
  REVIEW_EVENT_KIND,
  ReviewInputError,
} from "../../apps/agent-service/src/production-reviews.ts";
import {
  ProductionTellOwner,
  TellOwnerInputError,
  tellOwnerDescriptor,
} from "../../apps/agent-service/src/production-tell-owner.ts";
import { productionToolActionRegistry } from "../../apps/agent-service/src/production-tool-actions.ts";
import { ProductionToolRecovery } from "../../apps/agent-service/src/production-tool-recovery.ts";
import { ProductionUntoldResults } from "../../apps/agent-service/src/production-untold-results.ts";
import { ModelOutageBreaker } from "../../apps/agent-service/src/retry-backoff.ts";
import { useSqliteContractExecution } from "./sqlite-contract-execution.fixture.ts";

const OWNER_ID = createOwnerId("owner-inbox-main");
const AGENT_ID = createAgentId("agent-inbox-main");
const DEPLOYMENT_ID = createDeploymentId("deployment-inbox-main");
const LEASE_ID = createAuthorityLeaseId("lease-inbox-main");
const START = "2026-11-25T00:00:00.000Z";
const BROKEN_ERRAND = [
  {
    role: "assistant",
    timestamp: 1,
    stopReason: "toolUse",
    content: [
      { type: "text", text: "我去看。" },
      {
        type: "toolCall",
        id: "look-1",
        name: "browser",
        arguments: { url: "https://a.example" },
      },
    ],
  },
  {
    role: "toolResult",
    toolCallId: "look-1",
    isError: false,
    details: { productOutcome: "succeeded" },
    content: [{ type: "text", text: "甲站没有货" }],
  },
];
const scope = { ownerId: OWNER_ID, agentId: AGENT_ID };
const authority: ProductAuthorityFence = {
  deploymentId: DEPLOYMENT_ID,
  authorityEpoch: 1,
  fencingToken: 1,
};

describe("outside events in the main conversation", () => {
  useSqliteContractExecution("direct");
  const directories: string[] = [];
  const closers: (() => Promise<void>)[] = [];
  afterEach(async () => {
    await Promise.all(closers.splice(0).map((close) => close()));
    await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
  });

  async function fixture(
    options: {
      readonly lookAnywayMs?: number;
      readonly reminderGraceMs?: number;
      readonly approvalWaitMs?: number;
      readonly modelOutage?: boolean;
      readonly makeWay?: boolean;
      readonly handedBack?: (runId: string, approvalId: string) => Promise<void>;
      readonly macBack?: (runId: string, approvalId: string) => Promise<void>;
    } = {},
  ) {
    const stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-inbox-main-"));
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
        VALUES (?, ?, ?, ?, 'holder-inbox-main', 1, 1, ?, '2026-11-26T00:00:00.000Z')`,
      )
      .run(LEASE_ID, OWNER_ID, AGENT_ID, DEPLOYMENT_ID, START);
    closers.push(async () => void database.close());
    const clock = { value: START };
    const now = () => clock.value;
    const repository = await SqliteProductStateRepository.open({
      stateRoot,
      databasePath: file,
      minimumFreeBytes: 0,
      now,
    });
    closers.push(() => repository.close());
    const adapters = createReferenceAdapterSet();
    const protector: PayloadProtectorPort = adapters.payloadProtector;
    const payloads = repository.payloadStore(OWNER_ID, AGENT_ID);
    const threads = repository.threadRepository();
    const commands = new ThreadCommandService({
      repository: threads,
      clock: { now },
      authority: () => authority,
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
    const externalContent = new ContextExternalContent({
      configuration: scope,
      state: repository,
      source: repository.runExecutionSource(OWNER_ID, AGENT_ID),
      authority: () => ({ leaseId: LEASE_ID, fencingToken: 1 }),
      clock: { now },
    });
    const registry = new InboxRunRegistry();
    const searchTexts = new Map<string, string>();
    const wokenWith: { readonly status: string; readonly outside: number }[] = [];
    const ledger = repository.decisionLedger();
    const messageExists = async (threadId: string, messageId: string) =>
      (
        await threads.readCommittedMessagesByIds({
          ownerId: OWNER_ID,
          agentId: AGENT_ID,
          threadId: threadId as never,
          messageIds: [messageId as never],
        })
      ).length > 0;
    const due: MemoryReminder[] = [];
    const reminders = new ProductionReminderInbox({
      ownerId: OWNER_ID,
      agentId: AGENT_ID,
      reminders: {
        listDue: async () => due,
        read: async (id) => due.find((reminder) => reminder.id === id),
      },
      reminderText: async (reminder) =>
        reminder.memoryId === "memory:rent" ? "交房租" : undefined,
      formatDue: (dueAt) => `北京时间 ${dueAt.slice(11, 16)}`,
      messageExists,
      commands,
      ledger,
      push: repository.pushOutbox(),
      payloads,
      protector,
      clock: { now },
    });
    const lifecycle = repository.runLifecycle(OWNER_ID, AGENT_ID, authority);
    const runLooks = vi.fn(lifecycle.readRun);
    const delivery = new ProductionInboxDelivery({
      changes: repository.storedChanges(),
      ownerId: OWNER_ID,
      agentId: AGENT_ID,
      mainThread,
      threads,
      commands,
      ownerLetters: new ProductionOwnerLetters({
        ownerId: OWNER_ID,
        agentId: AGENT_ID,
        mailbox: () => ownMailbox,
        commands,
        push: repository.pushOutbox(),
        payloads,
        protector,
        clock: { now },
      }),
      runs: { ...lifecycle, readRun: runLooks },
      ledger,
      externalContent,
      ...(options.handedBack ? { handedBack: options.handedBack } : {}),
      ...(options.macBack ? { macBack: options.macBack } : {}),
      registry,
      searchTexts,
      payloads,
      protector,
      clock: { now },
      lookAnywayMs: options.lookAnywayMs ?? 5,
      reminders,
      wakeRuns: () => {
        const run = query<{ id: string; status: string }>(
          "SELECT id, status FROM runs WHERE id LIKE 'run:inbox:%' ORDER BY created_at DESC, id",
        )[0];
        wokenWith.push({
          status: run?.status ?? "missing",
          outside: query(
            "SELECT 1 FROM product_state_records WHERE value_json LIKE ? AND value_json LIKE '%external_event:mail%'",
            `%${run?.id ?? "missing"}%`,
          ).length,
        });
      },
      ...(options.reminderGraceMs !== undefined
        ? { reminderGraceMs: options.reminderGraceMs }
        : {}),
      ...(options.approvalWaitMs !== undefined ? { approvalWaitMs: options.approvalWaitMs } : {}),
      ...(options.makeWay ? { makeWayAfter: makeWayAfter({} as never) } : {}),
      cancelRun: async ({ runId }) => {
        const handle = openQualifiedDatabase(file);
        try {
          handle.prepare("UPDATE runs SET status = 'cancelled' WHERE id = ?").run(runId);
        } finally {
          handle.close();
        }
      },
    });
    const proposals = new ProductionProposals({
      timeZone: fixedTimeZone("UTC"),
      ownerId: OWNER_ID,
      agentId: AGENT_ID,
      state: repository,
      authority: () => ({ leaseId: LEASE_ID, fencingToken: 1 }) as never,
      clock: { now },
    });
    const abilities: Ability[] = [
      { key: "tool:web_search", label: "工具 web_search", definition: "v1" },
    ];
    const apps: {
      list: Awaited<ReturnType<AbilityAppConnections["list"]>>[number][];
      tools: Map<string, string[]>;
    } = {
      list: [],
      tools: new Map(),
    };
    const owed = new ProductionOwed({
      ownerId: OWNER_ID,
      agentId: AGENT_ID,
      store: repository.owed(),
      abilities: new ProductionAbilities({
        ownerId: OWNER_ID,
        agentId: AGENT_ID,
        store: repository.owed(),
        sources: [
          { name: "built-in", read: async () => abilities },
          appAbilitySource({
            connections: {
              list: async () => apps.list,
              tools: async (name) => {
                const listed = apps.tools.get(name);
                if (!listed) throw new Error("APP_UNREACHABLE");
                return listed.map((tool) => ({ name: tool, description: "", inputSchema: {} }));
              },
            },
            now: () => Date.parse(now()),
          }),
        ],
        clock: { now },
      }),
      payloads,
      protector,
      clock: { now },
      timeZone: fixedTimeZone("Asia/Tokyo"),
      mainThread: { read: async () => mainThread.ensure() },
      runs: registry,
    });
    const messageOptions = new ProductionMessageOptions({
      timeZone: fixedTimeZone("Asia/Tokyo"),
      ownerId: OWNER_ID,
      agentId: AGENT_ID,
      state: repository,
      authority: () => ({ leaseId: LEASE_ID, fencingToken: 1 }) as never,
      registry: productionToolActionRegistry(),
      threads,
      commands,
      payloads,
      protector,
      clock: { now },
      mainThread: { read: async () => mainThread.ensure() },
      owed: () => owed,
    });
    const recovery = new ProductionToolRecovery({
      ownerId: OWNER_ID,
      agentId: AGENT_ID,
      store: repository.toolRecovery(),
      actions: productionToolActionRegistry(),
      payloads,
      protector,
      clock: { now },
      timeZone: fixedTimeZone("Asia/Tokyo"),
      mainThread: { read: async () => mainThread.ensure() },
      backoff: { firstRetryMs: 60_000, longestRetryMs: 3_600_000 },
    });
    const owedControl = new ProductionOwedControl({
      waits: recovery,
      ownerId: OWNER_ID,
      agentId: AGENT_ID,
      store: repository.owed(),
      owed,
      threads,
      messageOptions,
      payloads,
      protector,
      clock: { now },
    });
    const tellOwner = new ProductionTellOwner({
      ownerId: OWNER_ID,
      agentId: AGENT_ID,
      registry,
      commands,
      ledger,
      proposals,
      push: repository.pushOutbox(),
      urgency: repository.inbox(),
      payloads,
      protector,
      clock: { now },
      answersInChatApp: async (runId) =>
        (await repository.chatApps().appOfRun({ ...scope, runId })) !== null,
      messageExists,
      owed,
    });
    const store = repository.inbox();
    const inbox = new ProductionInbox({ scope, store, payloads, protector, clock: { now } });
    inbox.sources.register({
      kind: "mail",
      describe: "新邮件",
      externalContent: true,
      fromOwner: false,
      priority: 5,
    });
    reminders.registerSource(inbox.sources);
    reminders.attach(inbox);
    const monitor = new ModelRouteMonitor({
      scope,
      store: repository.modelRouteAlerts(),
      observe: () => undefined,
      now,
      onFailure: (error) => {
        throw error;
      },
      setTimer: () => ({}),
      clearTimer: () => undefined,
    });
    const modelOutage = new ModelOutageBreaker({
      settings: () => ({ firstRetryMs: 60_000, longestRetryMs: 3_600_000 }),
      refresh: () => monitor.refresh(),
      random: () => 0,
    });
    monitor.subscribe((outage) => modelOutage.observe(outage));
    const newWorker = () =>
      new ProductionInboxWorker({
        scope,
        inbox,
        store,
        payloads,
        protector,
        clock: { now },
        delivery,
        random: () => 0,
        ...(options.modelOutage ? { model: modelOutage } : {}),
      });
    const worker = newWorker();
    const identities = repository.modelInvocationIdentityPort(OWNER_ID, AGENT_ID, authority, {
      leaseId: LEASE_ID,
      fencingToken: 1,
    });
    const callModel = async (
      runId: ReturnType<typeof createRunId>,
      answer: { readonly refused: number } | { readonly costMicros: number },
      times = 1,
    ) => {
      const revision = query<{ revision: number }>(
        "SELECT revision FROM runs WHERE id = ?",
        runId,
      )[0]?.revision;
      const claimed = await repository
        .runDispatch(OWNER_ID, AGENT_ID, authority, { leaseId: LEASE_ID, fencingToken: 1 }, "inbox")
        .claim({
          runId,
          expectedRunRevision: revision ?? 0,
          expectedLeaseRevision: 0,
          executionLeaseId: createRunExecutionLeaseId(`execution:${runId}`),
          claimedAt: now(),
          expiresAt: "2026-11-26T00:00:00.000Z",
        });
      const executionLease = claimFromRunExecutionLease(claimed);
      for (let ordinal = 1; ordinal <= times; ordinal += 1) {
        if (ordinal > 1) clock.value = new Date(Date.parse(clock.value) + 1000).toISOString();
        const begun = await identities.begin({
          runId,
          modelRef: "primary",
          provider: "magpie",
          model: "group/main",
          modelVersion: "v1",
          dataClassification: "private",
          logicalSlot: `turn-1:${ordinal}`,
          source: "agent-stream",
          ordinal,
          estimatedCostMicros: 100,
          pricing: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 },
          executionLease,
          authority,
          authorityLease: { leaseId: LEASE_ID, fencingToken: 1 },
          reservedAt: now(),
        });
        if (begun.disposition !== "fresh") throw new Error("model call was not admitted");
        const transition = {
          runId,
          invocationId: begun.identity.invocationId,
          budgetOperationKey: begun.identity.budgetOperationKey,
          executionLease,
          at: now(),
        };
        await identities.markStarted(transition);
        if ("refused" in answer)
          await identities.settleRejected({ ...transition, httpStatus: answer.refused });
        else
          await identities.settle({
            ...transition,
            actualCostMicros: answer.costMicros,
            pricing: begun.identity.pricing,
          });
        await monitor.refresh();
      }
    };
    const setRunStatus = (runId: ReturnType<typeof createRunId>, status: string) => {
      database.prepare("UPDATE runs SET status = ? WHERE id = ?").run(status, runId);
    };
    const failRun = (runId: ReturnType<typeof createRunId>) => setRunStatus(runId, "failed");
    const unhandledBoard = new ProductionInboxUnhandledBoard({
      ownerId: OWNER_ID,
      agentId: AGENT_ID,
      store,
      mainThread: { read: async () => mainThread.ensure() },
      describe: (kind) => inbox.sources.get(kind)?.describe,
    });
    const text = async (ref: string) => {
      const payload = await payloads.get(ref as never);
      if (!payload) return undefined;
      return new TextDecoder().decode(
        await protector.unprotect({ ownerId: OWNER_ID, agentId: AGENT_ID, payload }),
      );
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
    const query = <T>(sql: string, ...parameters: unknown[]) =>
      database.prepare(sql).all(...parameters) as T[];
    const admitted = async () => {
      for (;;) {
        const runs = query<{ id: string; status: string }>(
          "SELECT id, status FROM runs WHERE id LIKE 'run:inbox:%' AND status = 'accepted'",
        );
        if (runs[0]) return createRunId(runs[0].id);
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
    };
    const finish = async (runId: ReturnType<typeof createRunId>, thought: string) => {
      const main = await mainThread.ensure();
      const thread = await threads.read(OWNER_ID, AGENT_ID, main);
      const turn = query<{ id: string }>("SELECT id FROM turns WHERE run_id = ?", runId)[0];
      if (!thread || !turn) throw new Error("run state missing");
      await write(`thought:${runId}`, thought);
      await commands.commitAssistantMessage({
        ownerId: OWNER_ID,
        agentId: AGENT_ID,
        threadId: main,
        expectedThreadRevision: thread.revision,
        turnId: turn.id as never,
        runId,
        idempotencyKey: `final:${runId}`,
        contentRef: `thought:${runId}` as never,
        dataClassification: "private",
        resultRef: `thought:${runId}` as never,
      });
    };
    const mail = (ref: string, summary: string) =>
      inbox.submit({
        sourceKind: "mail",
        sourceRef: ref,
        sourceVersion: "1",
        summary,
        externalContent: true,
      });
    const memories = new ProductionMemoryInbox({
      ownerId: OWNER_ID,
      agentId: AGENT_ID,
      state: repository.productMemoryState(),
      mainThread,
      formatTime: (iso) => `北京时间 ${iso.slice(11, 16)}`,
      clock: { now },
    });
    memories.registerSource(inbox.sources);
    memories.attach(inbox);
    const remember = async (id: string, content: string, sourceThreadId: string | null) => {
      const contentRef = `memory-content:${id}`;
      await write(contentRef, content);
      await repository.productMemoryState().save(
        {
          id: createMemoryId(id),
          ...scope,
          revision: 1,
          status: "active",
          contentRef: contentRef as never,
          dataClassification: "private",
          sourceThreadId: sourceThreadId as never,
          sourceRefs: [`message-${id}`],
          inference: false,
          confidencePermille: 950,
          policyVersion: "memory-capture:v2",
          providerRecordId: null,
          lastUsedAt: null,
          updatedAt: now(),
          attributes: DEFAULT_MEMORY_ATTRIBUTES,
        },
        null,
      );
    };
    const rules: string[] = [];
    const reviews = new ProductionReviews({
      ownerId: OWNER_ID,
      agentId: AGENT_ID,
      store: repository.mainThreadReviews(),
      payloads,
      protector,
      clock: { now },
      timeZone: fixedTimeZone("Asia/Tokyo"),
      mainThread: { read: async () => mainThread.ensure() },
      rules: async () => rules,
      owed,
    });
    owed.registerSource(inbox.sources);
    owed.attach(inbox);
    reviews.registerSource(inbox.sources);
    reviews.attach(inbox);
    const readRuns = new Map<string, { threadId: string | null; sourceType: string }>();
    const lateReads = new ProductionDeviceLateReads({
      runs: { read: async (runId) => readRuns.get(runId) as never },
      timeZone: fixedTimeZone("Asia/Tokyo"),
      onFailure: (error) => {
        throw error;
      },
    });
    lateReads.registerSources(inbox.sources);
    const steered: { readonly runId: string; readonly note: RuntimeSteerNote }[] = [];
    const stillRunning = new Set<string>();
    lateReads.attach({
      inbox,
      mainThread: { read: async () => mainThread.ensure() },
      steerRun: (runId, note) => {
        if (!stillRunning.has(runId)) return false;
        steered.push({ runId, note });
        return true;
      },
    });
    const lateRead = (
      runId: string,
      asked: { threadId: string | null; sourceType: string },
      evidence: Record<string, unknown> | null = { done: { accuracyMeters: 30 } },
      reason: string | null = null,
    ) => {
      readRuns.set(runId, asked);
      return lateReads.arrived({
        record: {
          id: `device-action:${runId}`,
          action: "location.current",
          state: evidence ? "succeeded" : "failed",
          runId,
          createdAt: now(),
        } as never,
        evidence,
        reason,
      });
    };
    let mails = 0;
    const ownMailbox = new ProductionOwnMailbox({
      scope,
      address: { name: "himawari", domain: "mail.example" },
      store: repository.ownMailbox(),
      payloads,
      protector,
      clock: { now },
      newId: () => `mail-${++mails}`,
      randomName: () => `site-${++mails}`,
      timeZone: fixedTimeZone("Asia/Tokyo"),
      ownerAddresses: async () => ["andy@gmail.com"],
      onFailure: (_step, error) => {
        throw error;
      },
    });
    await ownMailbox.prepare();
    ownMailbox.registerSources(inbox.sources);
    await ownMailbox.attachInbox(inbox);
    const mailRead = new ProductionMailRead(
      () => ownMailbox,
      fixedTimeZone("Asia/Tokyo"),
      (runId, mailIds) => ownMailbox.opened(runId, mailIds),
    );
    const openMail = (runId: string, threadId: string) =>
      mailRead.run({
        runId,
        toolCallId: `call:${runId}:${threadId}`,
        arguments: { threadId },
      } as never);
    const visibleTexts = async () =>
      Promise.all(
        (await threads.listMessages(OWNER_ID, AGENT_ID, await mainThread.ensure(), 0, 50)).map(
          ({ contentRef }) => text(contentRef),
        ),
      );
    const eventText = async (runId: string) =>
      (await text(
        query<{ content_ref: string }>(
          "SELECT content_ref FROM thread_messages WHERE run_id = ? AND role <> 'agent'",
          runId,
        )[0]?.content_ref ?? "",
      )) ?? "";
    const mailArrives = (from: string, subject: string, body: string) =>
      ownMailbox.accept({
        to: "himawari@mail.example",
        raw: new TextEncoder().encode(
          [
            "Authentication-Results: mx.cloudflare.net; dmarc=pass header.from=gmail.com",
            `From: ${from}`,
            "To: himawari@mail.example",
            `Subject: ${subject}`,
            `Message-ID: <${subject.length}-${from.length}@gmail.com>`,
            "",
            body,
          ].join("\r\n"),
        ),
      });
    const opened: string[] = [];
    const openRequests = lateReads.opening({
      requestOpen: async ({ record }) => {
        opened.push(record.runId);
      },
    });
    const askToOpen = (
      runId: string,
      asked: { threadId: string | null; sourceType: string },
      record: { actionKind?: string; approvalId?: string } = {},
    ) => {
      readRuns.set(runId, asked);
      return openRequests.requestOpen({
        record: { actionKind: "READ", approvalId: null, ...record, runId } as never,
        detail: {},
      });
    };
    const brokenRuns = new Map<
      string,
      { threadId: string | null; sourceType: string; untold: boolean }
    >();
    const brokenAccount = new RunAccount();
    for (const message of BROKEN_ERRAND) brokenAccount.observe(message);
    const untoldResults = new ProductionUntoldResults({
      runs: { read: async (runId) => brokenRuns.get(runId) as never },
      account: async (runId) => ({
        untold: brokenRuns.get(runId)?.untold ?? false,
        said: brokenAccount.said,
        stepsWithResults: brokenAccount.stepsWithResults,
      }),
      asked: async () => ["看看这三个网站有没有货"],
      onFailure: (_runId, error) => {
        throw error;
      },
    });
    untoldResults.registerSources(inbox.sources);
    const attachUntoldResults = () =>
      untoldResults.attach({ inbox, mainThread: { read: async () => mainThread.ensure() } });
    const breaks = (
      runId: string,
      run: { threadId: string | null; sourceType: string; untold: boolean },
    ) => {
      brokenRuns.set(runId, run);
      return untoldResults.failed(createRunId(runId));
    };
    const missed = new ProductionMissedRecords({
      ownerId: OWNER_ID,
      agentId: AGENT_ID,
      store: repository.missedRecords(),
      mainThread: { read: async () => mainThread.ensure() },
      threads,
      memories: repository.productMemoryState(),
      payloads,
      protector,
      clock: { now },
      timeZone: fixedTimeZone("Asia/Tokyo"),
    });
    return {
      runLooks,
      file,
      reviews,
      owed,
      owedControl,
      recovery,
      abilities,
      apps,
      messageOptions,
      lateRead,
      steered,
      stillRunning,
      mailArrives,
      openMail,
      visibleTexts,
      eventText,
      registry,
      attachUntoldResults,
      breaks,
      askToOpen,
      opened,
      missed,
      rules,
      repository,
      callModel,
      failRun,
      setRunStatus,
      newWorker,
      unhandledBoard,
      memories,
      remember,
      inbox,
      threads,
      commands,
      mainThread,
      externalContent,
      tellOwner,
      proposals,
      worker,
      ledger,
      text,
      write,
      query,
      admitted,
      finish,
      mail,
      clock,
      due,
      reminders,
      wokenWith,
      searchTexts,
    };
  }

  it("leaves the database alone while a run in the background is quiet, and moves on as soon as it ends", async () => {
    const f = await fixture({ lookAnywayMs: 600_000 });
    await f.mail("quiet", "账单到了");
    const claimed = await f.worker.claim();
    if (!claimed) throw new Error("the mail was not offered");
    const handled = f.worker.handle(claimed);
    const runId = await f.admitted();
    await new Promise((resolve) => setTimeout(resolve, 600));
    const looks = f.runLooks.mock.calls.length;
    expect(looks).toBeGreaterThan(0);
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    expect(f.runLooks.mock.calls.length).toBe(looks);
    await f.finish(runId, "看过了");
    expect(await handled).toMatchObject({ status: "done" });
  });

  it("answers the owner with a device reading that came back after the asking turn ended", async () => {
    const f = await fixture();
    const main = await f.mainThread.ensure();
    await f.lateRead("run-asked", { threadId: main, sourceType: "user_message" });
    await f.lateRead("run-asked", { threadId: main, sourceType: "user_message" });
    const claim = await f.worker.claim();
    if (!claim) throw new Error("no claim");
    expect(claim.entries).toHaveLength(1);
    const handled = f.worker.handle(claim);
    const runId = await f.admitted();
    const eventRef = f.query<{ content_ref: string }>(
      "SELECT content_ref FROM thread_messages WHERE run_id = ? AND role <> 'agent'",
      runId,
    )[0]?.content_ref;
    const eventText = (await f.text(eventRef ?? "")) ?? "";
    expect(eventText).toContain(INBOX_DEVICE_LATE_READS_PREFACE.text);
    expect(eventText).toContain('"accuracyMeters":30');
    expect(eventText).toContain("在设备上读或做、当时没等到的结果");
    expect(eventText).toContain("没读到、没做成就照实说原因");
    expect(eventText).toContain("只调用 reply_skip");
    await f.finish(runId, "你现在在车站附近");
    expect((await handled).status).toBe("done");
    const visible = await f.threads.listMessages(OWNER_ID, AGENT_ID, main, 0, 20);
    expect(await Promise.all(visible.map(({ contentRef }) => f.text(contentRef)))).toEqual([
      "你现在在车站附近",
    ]);
    expect(await f.externalContent.readThread(main)).toEqual([]);
  });

  it("[I-261229-zavg] hands a late device reading to the turn that asked for it while that turn is still going", async () => {
    const f = await fixture();
    const main = await f.mainThread.ensure();
    f.stillRunning.add("run-asked");
    await f.lateRead("run-asked", { threadId: main, sourceType: "user_message" });
    expect(await f.worker.claim()).toBeUndefined();
    expect(f.steered).toMatchObject([
      {
        runId: "run-asked",
        note: { ref: "device-late-read:device-action:run-asked", fromSystem: true },
      },
    ]);
    expect(f.steered[0]?.note.modelContent).toContain('"accuracyMeters":30');
    expect(f.steered[0]?.note.modelContent).toContain("只调用 reply_skip");
  });

  it("[ADR-0382] a letter the owner forwards from their own mailbox is worked on, and what she writes at the end reaches the owner", async () => {
    const f = await fixture();
    const main = await f.mainThread.ensure();
    await f.mailArrives("Andy <andy@gmail.com>", "Fwd: card safety", "Look at this for me");
    const claim = await f.worker.claim();
    if (!claim) throw new Error("no claim");
    const handled = f.worker.handle(claim);
    const runId = await f.admitted();
    const eventRef = f.query<{ content_ref: string }>(
      "SELECT content_ref FROM thread_messages WHERE run_id = ? AND role <> 'agent'",
      runId,
    )[0]?.content_ref;
    const eventText = (await f.text(eventRef ?? "")) ?? "";
    expect(eventText).toContain(INBOX_OWNER_MAIL_PREFACE.text);
    expect(eventText).toContain("Look at this for me");
    expect(eventText).not.toContain(INBOX_EVENTS_PREFACE.text);
    expect(eventText).not.toContain(INBOX_EVENTS_ASK_ONE.text);
    expect(await f.openMail(runId, "own-mail:mail-1")).toMatchObject({
      status: "thread",
      mails: [{ text: "Look at this for me" }],
    });
    await f.finish(runId, "你转来的那封信是信用卡公司的安全提醒，不用办什么");
    expect((await handled).status).toBe("done");
    const visible = await f.threads.listMessages(OWNER_ID, AGENT_ID, main, 0, 20);
    expect(await Promise.all(visible.map(({ contentRef }) => f.text(contentRef)))).toEqual([
      "你转来的那封信是信用卡公司的安全提醒，不用办什么",
    ]);
    expect(f.query("SELECT outcome FROM inbox_events")).toEqual([{ outcome: "answered" }]);
    expect((await f.externalContent.readThread(main)).map(({ origin }) => origin)).toEqual([
      "external_event:own_mail_owner",
    ]);
  });

  it("[I-261223-bvaa] a letter she answered without opening it is not done: it comes back, and the rest of the batch does not", async () => {
    const f = await fixture();
    await f.mainThread.ensure();
    await f.mailArrives("Andy <andy@gmail.com>", "Fwd: card safety", "Look at this for me");
    await f.mailArrives("Andy <andy@gmail.com>", "Fwd: rent", "Pay this one");
    await f.mail("mail-other", "a parcel is on its way");
    const claim = await f.worker.claim();
    if (!claim) throw new Error("no claim");
    expect(claim.entries).toHaveLength(3);
    const handled = f.worker.handle(claim);
    const first = await f.admitted();
    expect(await f.eventText(first)).not.toContain(INBOX_OWNER_MAIL_AGAIN.text);
    await f.openMail(first, "own-mail:mail-2");
    await f.finish(first, "昆明今天多云，不下雨");
    expect((await handled).status).toBe("done");
    const states = () =>
      f.query("SELECT source_ref, status, outcome, failures FROM inbox_events ORDER BY source_ref");
    expect(states()).toEqual([
      { source_ref: "mail-other", status: "done", outcome: "answered", failures: 0 },
      { source_ref: "own-mail:mail-1", status: "queued", outcome: null, failures: 1 },
      { source_ref: "own-mail:mail-2", status: "done", outcome: "answered", failures: 0 },
    ]);

    f.clock.value = "2026-11-25T00:05:00.000Z";
    const again = await f.worker.claim();
    if (!again) throw new Error("the letter did not come back");
    expect(again.entries.map(({ sourceRef }) => sourceRef)).toEqual(["own-mail:mail-1"]);
    const handledAgain = f.worker.handle(again);
    const second = await f.admitted();
    expect(second).not.toBe(first);
    expect(await f.eventText(second)).toContain(INBOX_OWNER_MAIL_AGAIN.text);
    await f.openMail(second, "own-mail:mail-1");
    await f.finish(second, "你转来的那封信是信用卡公司的安全提醒，不用办什么");
    expect((await handledAgain).status).toBe("done");
    expect(states()).toContainEqual({
      source_ref: "own-mail:mail-1",
      status: "done",
      outcome: "answered",
      failures: 1,
    });
    expect(await f.visibleTexts()).toEqual([
      "昆明今天多云，不下雨",
      "你转来的那封信是信用卡公司的安全提醒，不用办什么",
    ]);
  });

  it("[I-261223-bvaa] when a letter still is not opened after every try, the owner is told, once", async () => {
    const f = await fixture();
    await f.mainThread.ensure();
    await f.mailArrives("Andy <andy@gmail.com>", "Fwd: card safety", "Look at this for me");
    for (const [index, at] of ["00:00", "01:00", "03:00"].entries()) {
      f.clock.value = `2026-11-25T${at}:00.000Z`;
      const claim = await f.worker.claim();
      if (!claim) throw new Error(`no claim ${index}`);
      const handled = f.worker.handle(claim);
      await f.finish(await f.admitted(), `答非所问 ${index}`);
      expect((await handled).status).toBe("done");
    }
    expect(f.query("SELECT status, reason_code FROM inbox_events")).toEqual([
      { status: "failed", reason_code: "letter_unopened" },
    ]);
    expect(await f.visibleTexts()).toEqual([
      "答非所问 0",
      "答非所问 1",
      "答非所问 2",
      "你转来的信“Fwd: card safety”我没办成，试了几次都没有办完。信还在我的邮箱里，跟我说一声“看看那封信”，我就接着办。",
    ]);
    f.clock.value = "2026-11-25T09:00:00.000Z";
    expect(await f.worker.claim()).toBeUndefined();
  });

  it("[ADR-0382][reverse] a stranger's letter stays an outside event: her closing words are not shown to the owner", async () => {
    const f = await fixture();
    const main = await f.mainThread.ensure();
    await f.mailArrives("Shop <news@shop.example>", "Big sale", "Reply to win a prize");
    const claim = await f.worker.claim();
    if (!claim) throw new Error("no claim");
    const handled = f.worker.handle(claim);
    const runId = await f.admitted();
    await f.finish(runId, "一封广告，不用说");
    expect((await handled).status).toBe("done");
    expect(await f.threads.listMessages(OWNER_ID, AGENT_ID, main, 0, 20)).toEqual([]);
    expect(f.query("SELECT outcome FROM inbox_events")).toEqual([{ outcome: "silent" }]);
  });

  it("[reverse] a late device reading nobody asked for stays silent, and one asked in another conversation goes back there", async () => {
    const f = await fixture();
    const main = await f.mainThread.ensure();
    await f.write("another-conversation-receipt", "{}");
    const { thread } = await f.commands.create({
      ...scope,
      idempotencyKey: "another-conversation",
      resultRef: "another-conversation-receipt" as never,
    });
    const other = thread.id;
    await f.lateRead("run-unasked", { threadId: main, sourceType: "external_event" });
    await f.lateRead(
      "run-elsewhere",
      { threadId: other, sourceType: "external_event" },
      null,
      "没有定位权限",
    );
    expect(f.query("SELECT source_kind, thread_id FROM inbox_events ORDER BY source_kind")).toEqual(
      [
        { source_kind: "device_late_read", thread_id: other },
        { source_kind: "device_late_read_unasked", thread_id: null },
      ],
    );
    f.query("DELETE FROM inbox_events WHERE thread_id IS NOT NULL RETURNING id");
    const claim = await f.worker.claim();
    if (!claim) throw new Error("no claim");
    const handled = f.worker.handle(claim);
    const runId = await f.admitted();
    await f.finish(runId, "用不着说");
    expect((await handled).status).toBe("done");
    expect(await f.threads.listMessages(OWNER_ID, AGENT_ID, main, 0, 20)).toEqual([]);
  });

  it("[I-261223-74o2] tells the owner once what a broken errand had already found, in a round that may only talk", async () => {
    const f = await fixture();
    const main = await f.mainThread.ensure();
    const errand = { threadId: main, sourceType: "user_message", untold: true };
    await f.breaks("run-errand", errand);
    expect(f.query("SELECT 1 FROM inbox_events")).toEqual([]);
    await f.attachUntoldResults();
    await f.breaks("run-errand", errand);
    const claim = await f.worker.claim();
    if (!claim) throw new Error("no claim");
    expect(claim.entries).toHaveLength(1);
    const handled = f.worker.handle(claim);
    const runId = await f.admitted();
    expect(f.registry.talkOnly(runId)).toBe(true);
    expect(f.registry.quiet(runId)).toBe(false);
    const eventRef = f.query<{ content_ref: string }>(
      "SELECT content_ref FROM thread_messages WHERE run_id = ? AND role <> 'agent'",
      runId,
    )[0]?.content_ref;
    const eventText = (await f.text(eventRef ?? "")) ?? "";
    expect(eventText).toContain(INBOX_UNTOLD_RESULTS_PREFACE.text);
    expect(eventText).toContain("【用户交代的事】\n看看这三个网站有没有货");
    expect(eventText).toContain("【那一轮已经对用户说过的】\n我去看。");
    expect(eventText).toContain(
      '1. browser（做成了）\n参数：{"url":"https://a.example"}\n给回的内容：甲站没有货',
    );
    await f.finish(runId, "前三个网站已经看完：都没货。剩下的要不要接着看？");
    expect((await handled).status).toBe("done");
    const visible = await f.threads.listMessages(OWNER_ID, AGENT_ID, main, 0, 20);
    expect(await Promise.all(visible.map(({ contentRef }) => f.text(contentRef)))).toEqual([
      "前三个网站已经看完：都没货。剩下的要不要接着看？",
    ]);
  });

  it("[reverse] says nothing more when a broken run had nothing untold, was not the owner's, or was elsewhere, and does not retry a failed telling", async () => {
    const f = await fixture();
    const main = await f.mainThread.ensure();
    await f.attachUntoldResults();
    const errand = { threadId: main, sourceType: "user_message", untold: true };
    await f.breaks("run-told", { ...errand, untold: false });
    await f.breaks("run-own-review", { ...errand, sourceType: "external_event" });
    await f.breaks("run-elsewhere", { ...errand, threadId: "another-conversation" });
    await f.breaks("run-without-conversation", { ...errand, threadId: null });
    expect(f.query("SELECT 1 FROM inbox_events")).toEqual([]);

    await f.breaks("run-errand", errand);
    const claim = await f.worker.claim();
    if (!claim) throw new Error("no claim");
    const handled = f.worker.handle(claim);
    const runId = await f.admitted();
    f.failRun(runId);
    expect(await handled).toMatchObject({ status: "done", result: "handled" });
    expect(f.query("SELECT status, failures FROM inbox_events")).toEqual([
      { status: "done", failures: 0 },
    ]);
    expect(await f.worker.claim()).toBeUndefined();

    await f.mail("gmail:1", "一封普通邮件");
    const mail = await f.worker.claim();
    if (!mail) throw new Error("no mail claim");
    const answered = f.worker.handle(mail);
    const mailRun = await f.admitted();
    expect(f.registry.talkOnly(mailRun)).toBe(false);
    expect(f.registry.quiet(mailRun)).toBe(true);
    await f.finish(mailRun, "用不着说");
    expect((await answered).status).toBe("done");
  });

  it("starts the round as soon as an outside event is let in, with its outside mark already written", async () => {
    const f = await fixture();
    await f.mail("gmail:wake", "发件人 shop@example.com：快递改到周五");
    const claim = await f.worker.claim();
    if (!claim) throw new Error("no claim");
    const handled = f.worker.handle(claim);
    const runId = await f.admitted();
    await expect
      .poll(() => f.wokenWith, { timeout: 10_000 })
      .toEqual([{ status: "accepted", outside: 2 }]);
    await f.finish(runId, "不用说");
    await handled;
    expect(f.wokenWith).toEqual([{ status: "accepted", outside: 2 }]);
  });

  it("[ADR-0389] holds only what the event says as the text to look things up with, and only while the round runs", async () => {
    const f = await fixture();
    await f.mail("gmail:a", "发件人 school@example.com：周四家长会");
    const claim = await f.worker.claim();
    if (!claim) throw new Error("no claim");
    const handled = f.worker.handle(claim);
    const runId = await f.admitted();
    expect(f.searchTexts.get(runId)).toBe("发件人 school@example.com：周四家长会");
    await f.finish(runId, "不用说");
    await handled;
    expect(f.searchTexts.size).toBe(0);
  });

  it("[I-261223-7ixq] a reading Himawari does on its own never rings an offline phone, and one the owner waits for still does", async () => {
    const f = await fixture();
    const main = await f.mainThread.ensure();
    const own = { threadId: main, sourceType: "external_event" };
    await f.askToOpen("run-own-review", own);
    await f.askToOpen("run-own-schedule", { threadId: null, sourceType: "schedule" });
    expect(f.opened).toEqual([]);

    await f.askToOpen("run-asked", { threadId: main, sourceType: "user_message" });
    await f.askToOpen("run-errand", {
      threadId: "another-conversation",
      sourceType: "external_event",
    });
    await f.askToOpen("run-own-change", own, { actionKind: "CREATE_OR_UPDATE" });
    await f.askToOpen("run-approved-read", own, { approvalId: "approval-1" });
    expect(f.opened).toEqual(["run-asked", "run-errand", "run-own-change", "run-approved-read"]);
  });

  it("writes the event as a hidden system message, speaks with user_notify and records the decision", async () => {
    const f = await fixture();
    expect((await f.mail("gmail:1", "发件人 school@example.com：周四家长会")).accepted).toBe(true);
    const claim = await f.worker.claim();
    if (!claim) throw new Error("no claim");
    const handled = f.worker.handle(claim);
    const runId = await f.admitted();
    const main = await f.mainThread.ensure();
    const eventMessage = f.query<{ role: string; internal: number; content_ref: string }>(
      "SELECT role, internal, content_ref FROM thread_messages WHERE run_id = ? AND role <> 'agent'",
      runId,
    )[0];
    expect(eventMessage).toMatchObject({ role: "system", internal: 1 });
    const eventText = (await f.text(eventMessage?.content_ref ?? "")) ?? "";
    expect(eventText).toContain("不是用户说的话");
    expect(eventText).toContain("周四家长会");
    expect(eventText).toContain("能替用户先做的（比好、写好草稿）也在开口之前就在这一轮里做完");
    expect(eventText).toContain("开口之前先找出你自己还说不准的地方");
    expect(eventText).toContain("只读了送来的这一封不算查过");
    expect(eventText).toContain("也不要做成“帮我查一下”这种选项");
    expect(eventText).toContain("要用户点头的那一步（例如发信），在这一轮里不要直接调用那个工具");
    expect(eventText).toContain(
      "当场用 subthread_open 开到后台办（started_by 填 self），不要问用户“要不要我查”",
    );
    expect(eventText).toContain(
      "事情要紧、用户现在就该知道的，照样先告诉用户发生了什么、你已经在准备什么",
    );
    let origins: readonly string[] = [];
    for (let attempt = 0; attempt < 200 && origins.length === 0; attempt += 1) {
      origins = (await f.externalContent.readThread(main)).map(({ origin }) => origin);
      if (origins.length === 0) await new Promise((resolve) => setTimeout(resolve, 5));
    }
    expect(origins).toEqual(["external_event:mail"]);
    expect(await f.threads.listRuns(OWNER_ID, AGENT_ID, main)).toEqual([]);
    const said = (await f.tellOwner.run({
      runId,
      toolCallId: "call-1",
      capabilityRef: "owner.tell",
      arguments: {
        text: "学校周四开家长会，要我记进日历吗？",
        push: true,
        urgency: "high",
        reason: "要你拿主意",
      },
    } as never)) as { messageId: string; pushed: boolean };
    expect(said.pushed).toBe(true);
    expect(await f.threads.listRuns(OWNER_ID, AGENT_ID, main)).toEqual([]);
    expect(
      f.query<{ urgency: string }>(
        "SELECT urgency FROM message_urgency WHERE message_id = ?",
        said.messageId,
      ),
    ).toEqual([{ urgency: "high" }]);
    expect(
      await f.repository
        .inbox()
        .readUrgency({ ownerId: OWNER_ID, agentId: AGENT_ID, messageIds: [said.messageId] }),
    ).toEqual({ [said.messageId]: "high" });
    await f.finish(runId, "这封要告诉主人");
    expect(await handled).toEqual({
      status: "done",
      entryIds: claim.entries.map((e) => e.id),
      result: "handled",
    });
    const visible = await f.threads.listMessages(OWNER_ID, AGENT_ID, main, 0, 20);
    expect(visible.map(({ role, id }) => [role, id])).toEqual([["agent", said.messageId]]);
    expect(
      (await f.threads.listRuns(OWNER_ID, AGENT_ID, main)).map(({ runId: id, status }) => [
        id,
        status,
      ]),
    ).toEqual([[runId, "completed"]]);
    const rows = f.query<{
      verdict: string;
      reason_code: string;
      inputs: string;
      push_source_key: string;
    }>(
      "SELECT verdict, reason_code, inputs, push_source_key FROM decision_ledger WHERE kind = 'proactive'",
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ verdict: "pushed", reason_code: "told_pushed" });
    expect(JSON.parse(rows[0]?.inputs ?? "{}")).toMatchObject({
      messageId: said.messageId,
      sourceIds: ["gmail:1"],
    });
    const pushes = f.query<{ source_key: string; kind: string; source_ref: string }>(
      "SELECT source_key, kind, source_ref FROM web_push_outbox",
    );
    expect(pushes).toEqual([
      { source_key: rows[0]?.push_source_key, kind: "reminder", source_ref: said.messageId },
    ]);
    expect(pushes[0]?.source_key.startsWith("said:")).toBe(true);
    expect(f.query<{ outcome: string }>("SELECT outcome FROM inbox_events")[0]?.outcome).toBe(
      "told",
    );
  });

  it("records silence with her thought when she does not speak, and nothing shows or pushes", async () => {
    const f = await fixture();
    await f.mail("gmail:ad", "发件人 shop@example.com：限时打折");
    const claim = await f.worker.claim();
    if (!claim) throw new Error("no claim");
    const handled = f.worker.handle(claim);
    const runId = await f.admitted();
    await f.finish(runId, "广告，不打扰主人");
    await handled;
    const main = await f.mainThread.ensure();
    expect(await f.threads.listMessages(OWNER_ID, AGENT_ID, main, 0, 20)).toEqual([]);
    expect(await f.threads.listRuns(OWNER_ID, AGENT_ID, main)).toEqual([]);
    const finalAnswer = f.query<{ internal: number }>(
      "SELECT internal FROM thread_messages WHERE run_id = ? AND role = 'agent'",
      runId,
    );
    expect(finalAnswer).toEqual([{ internal: 1 }]);
    const rows = f.query<{ verdict: string; reason_code: string; reason_ref: string }>(
      "SELECT verdict, reason_code, reason_ref FROM decision_ledger WHERE kind = 'proactive'",
    );
    expect(rows).toMatchObject([{ verdict: "silent", reason_code: "kept_silent" }]);
    expect(await f.text(rows[0]?.reason_ref ?? "")).toBe("广告，不打扰主人");
    expect(f.query("SELECT 1 FROM web_push_outbox")).toEqual([]);
    expect(f.query<{ outcome: string }>("SELECT outcome FROM inbox_events")[0]?.outcome).toBe(
      "silent",
    );
  });

  it("[ADR-0285] puts a memory saved outside the main conversation into the inbox by number only, and records her silence", async () => {
    const f = await fixture();
    const main = await f.mainThread.ensure();
    await f.remember("memory:oolong", "主人喜欢喝乌龙茶", null);
    await f.remember("memory:said-here", "主人下周三去大阪出差", main);
    expect(await f.memories.tick()).toBe(1);
    expect(await f.memories.tick()).toBe(0);
    const rows = f.query<{ source_ref: string; summary_ref: string; priority: number }>(
      "SELECT source_ref, summary_ref, priority FROM inbox_events WHERE source_kind = ?",
      MEMORY_SAVED_EVENT_KIND,
    );
    expect(rows).toMatchObject([{ source_ref: "memory:oolong", priority: 5 }]);
    const summary = await f.text(rows[0]?.summary_ref ?? "");
    expect(summary).toContain("第 1 条");
    expect(summary).toContain("memory_open");
    expect(summary).not.toContain("乌龙茶");
    const claim = await f.worker.claim();
    if (!claim) throw new Error("no claim");
    expect(claim.threadId).toBeNull();
    const handled = f.worker.handle(claim);
    const runId = await f.admitted();
    await f.finish(runId, "和时间无关的口味偏好，不用说");
    expect(await handled).toMatchObject({ status: "done", result: "handled" });
    expect(await f.threads.listMessages(OWNER_ID, AGENT_ID, main, 0, 20)).toEqual([]);
    expect(
      f.query<{ verdict: string }>("SELECT verdict FROM decision_ledger WHERE kind = 'proactive'"),
    ).toEqual([{ verdict: "silent" }]);
  });

  it("REVERSE: after a restart the same saved memory adds no second inbox row", async () => {
    const f = await fixture();
    await f.remember("memory:oolong", "主人喜欢喝乌龙茶", null);
    expect(await f.memories.tick()).toBe(1);
    const fresh = new ProductionMemoryInbox({
      ownerId: OWNER_ID,
      agentId: AGENT_ID,
      state: f.repository.productMemoryState(),
      mainThread: f.mainThread,
      formatTime: (iso) => iso,
      clock: { now: () => f.clock.value },
    });
    fresh.attach(f.inbox);
    expect(await fresh.tick()).toBe(0);
    expect(
      f.query("SELECT 1 FROM inbox_events WHERE source_kind = ?", MEMORY_SAVED_EVENT_KIND),
    ).toHaveLength(1);
  });

  it("keeps one inbox row and one decision when the same mail arrives twice", async () => {
    const f = await fixture();
    await f.mail("gmail:2", "同一封");
    expect(await f.mail("gmail:2", "同一封")).toMatchObject({ accepted: true, duplicate: true });
    expect(f.query("SELECT 1 FROM inbox_events")).toHaveLength(1);
  });

  it("[ADR-0319] records a proposal she makes with user_notify on the proposal board, and her later note on it", async () => {
    const descriptor = tellOwnerDescriptor() as unknown as {
      readonly description: string;
      readonly parameters: { readonly properties: object };
    };
    expect(Object.keys(descriptor.parameters.properties)).toContain("proposal");
    expect(descriptor.description).toContain("proposal");
    expect(descriptor.description).toContain("提案记录");
    const f = await fixture();
    await f.mail("gmail:fare", "发件人 travel@example.com：东京到大阪机票降价");
    const claim = await f.worker.claim();
    if (!claim) throw new Error("no claim");
    const handled = f.worker.handle(claim);
    const runId = await f.admitted();
    const main = await f.mainThread.ensure();
    const said = (await f.tellOwner.run({
      runId,
      toolCallId: "call-propose",
      capabilityRef: "owner.tell",
      arguments: {
        text: "东京到大阪的机票降到 4,800 日元了，要我帮你盯着，降到五千以下再告诉你吗？",
        push: false,
        urgency: "low",
        reason: "主人说过下个月要去大阪",
        proposal: {
          summary: "盯东京到大阪的机票，降到五千日元以下就告诉主人",
          basis: "主人 12 月 1 日说“下个月要去大阪，机票便宜点再买”",
        },
      },
    } as never)) as { said: boolean; proposal?: string };
    expect(said.said).toBe(true);
    expect(said.proposal).toMatch(/^p-[0-9a-f]{10}$/u);
    const board = (await f.proposals.board()) ?? "";
    expect(board).toContain(`[${said.proposal}]`);
    expect(board).toContain("盯东京到大阪的机票");
    expect(board).toContain("下个月要去大阪");
    await expect(
      f.proposals.recordOutcome({
        runId: createRunId("run:owner-reply"),
        toolCallId: "call-outcome",
        capabilityRef: "owner.options.record-proposal-outcome",
        arguments: { proposal: said.proposal, outcome: "rejected", note: "主人说已经订好了" },
        context: { threadId: main },
      } as never),
    ).resolves.toMatchObject({ recorded: true, outcome: "rejected" });
    expect(await f.proposals.board()).toContain("主人说已经订好了");
    await f.finish(runId, "提了一个盯价");
    await handled;
  });

  it("REVERSE: a plain user_notify records no proposal, and one without its basis is refused and says nothing", async () => {
    const f = await fixture();
    await f.mail("gmail:plain", "发件人 school@example.com：周四家长会");
    const claim = await f.worker.claim();
    if (!claim) throw new Error("no claim");
    const handled = f.worker.handle(claim);
    const runId = await f.admitted();
    const main = await f.mainThread.ensure();
    const plain = (await f.tellOwner.run({
      runId,
      toolCallId: "call-plain",
      capabilityRef: "owner.tell",
      arguments: { text: "学校周四开家长会。", push: false, urgency: "low", reason: "告知" },
    } as never)) as { said: boolean; proposal?: string };
    expect(plain.said).toBe(true);
    expect(plain.proposal).toBeUndefined();
    expect(await f.proposals.board()).toBeUndefined();
    await expect(
      f.tellOwner.run({
        runId,
        toolCallId: "call-no-basis",
        capabilityRef: "owner.tell",
        arguments: {
          text: "要我把家长会记进日历吗？",
          push: false,
          urgency: "low",
          reason: "提议",
          proposal: { summary: "把家长会记进日历", basis: " " },
        },
      } as never),
    ).rejects.toBeInstanceOf(TellOwnerInputError);
    expect(await f.proposals.board()).toBeUndefined();
    const visible = await f.threads.listMessages(OWNER_ID, AGENT_ID, main, 0, 20);
    expect(visible).toHaveLength(1);
    await f.finish(runId, "只告知");
    await handled;
  });

  it("refuses user_notify outside a run that an outside event started", async () => {
    const f = await fixture();
    await expect(
      f.tellOwner.run({
        runId: createRunId("run:owner"),
        toolCallId: "call-1",
        capabilityRef: "owner.tell",
        arguments: { text: "你好", push: false, urgency: "normal", reason: "测试" },
      } as never),
    ).rejects.toBeInstanceOf(TellOwnerInputError);
  });

  it("REVERSE: refuses user_notify without an urgency she chose, and writes nothing", async () => {
    const f = await fixture();
    await f.mail("gmail:urgency", "发件人 a@example.com：周五前回复");
    const claim = await f.worker.claim();
    if (!claim) throw new Error("no claim");
    const handled = f.worker.handle(claim);
    const runId = await f.admitted();
    for (const urgency of [undefined, "urgent"])
      await expect(
        f.tellOwner.run({
          runId,
          toolCallId: `call-${String(urgency)}`,
          capabilityRef: "owner.tell",
          arguments: {
            text: "周五前要回这封",
            push: true,
            ...(urgency ? { urgency } : {}),
            reason: "有期限",
          },
        } as never),
      ).rejects.toBeInstanceOf(TellOwnerInputError);
    await f.finish(runId, "不说了");
    await handled;
    expect(f.query("SELECT 1 FROM message_urgency")).toEqual([]);
    expect(f.query("SELECT 1 FROM web_push_outbox")).toEqual([]);
  });

  it("waits while the owner's own reply is still running", async () => {
    const f = await fixture();
    const main = await f.mainThread.ensure();
    const thread = await f.threads.read(OWNER_ID, AGENT_ID, main);
    await f.write("owner-says", "你好");
    await f.commands.admitOwnerMessage({
      ownerId: OWNER_ID,
      agentId: AGENT_ID,
      threadId: main,
      expectedThreadRevision: thread?.revision ?? 0,
      sessionId: createSessionId("session-owner"),
      idempotencyKey: "owner-1",
      contentRef: "owner-says" as never,
      sourceProofRef: "owner-proof",
      dataClassification: "private",
      resultRef: "owner-says" as never,
    });
    await f.mail("gmail:3", "一封邮件");
    const claim = await f.worker.claim();
    if (!claim) throw new Error("no claim");
    expect(await f.worker.handle(claim)).toMatchObject({ status: "done", result: "yield" });
    expect(f.query("SELECT 1 FROM runs WHERE id LIKE 'run:inbox:%'")).toEqual([]);
  });

  it("[I-261225-aehm] moves an outside event's run to the background when the owner speaks, and it goes on from where it was", async () => {
    const f = await fixture();
    await f.mail("gmail:4", "一封要慢慢看的邮件");
    const claim = await f.worker.claim();
    if (!claim) throw new Error("no claim");
    const handled = f.worker.handle(claim);
    const runId = await f.admitted();
    const main = await f.mainThread.ensure();
    const thread = await f.threads.read(OWNER_ID, AGENT_ID, main);
    await f.write("owner-speaks", "帮我设个明早 7 点的闹钟");
    await f.commands.admitOwnerMessage({
      ownerId: OWNER_ID,
      agentId: AGENT_ID,
      threadId: main,
      expectedThreadRevision: thread?.revision ?? 0,
      sessionId: createSessionId("session-owner-speaks"),
      idempotencyKey: "owner-speaks",
      contentRef: "owner-speaks" as never,
      sourceProofRef: "owner-proof",
      dataClassification: "private",
      resultRef: "owner-speaks" as never,
    });
    await expect
      .poll(() => f.query("SELECT run_id, reason FROM run_set_asides"))
      .toEqual([{ run_id: runId, reason: "owner_message" }]);
    await f.finish(runId, "看完了，不用说");
    expect(await handled).toMatchObject({ status: "done", result: "handled" });
    expect(f.query("SELECT id, status FROM runs WHERE id LIKE 'run:inbox:%'")).toEqual([
      { id: runId, status: "completed" },
    ]);
  });

  it("lets an outside event's run finish when the owner has not spoken", async () => {
    const f = await fixture();
    await f.mail("gmail:5", "不急的邮件");
    const claim = await f.worker.claim();
    if (!claim) throw new Error("no claim");
    const handled = f.worker.handle(claim);
    const runId = await f.admitted();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(f.query<{ status: string }>("SELECT status FROM runs WHERE id = ?", runId)).toEqual([
      { status: "accepted" },
    ]);
    await f.finish(runId, "不用管");
    expect(await handled).toMatchObject({ status: "done", result: "handled" });
  });

  it("[ADR-0369] keeps an outside event's run through a restart, lets her still speak in it, and records it once", async () => {
    const f = await fixture();
    await f.mail("gmail:restart", "牙医把预约改到了周四");
    const service = new AbortController();
    const claim = await f.worker.claim();
    if (!claim) throw new Error("no claim");
    const handled = f.worker.handle(claim, service.signal);
    const runId = await f.admitted();
    f.setRunStatus(runId, "running");
    service.abort();
    expect(await handled).toMatchObject({ status: "aborted" });
    expect(f.query("SELECT id, status FROM runs WHERE id LIKE 'run:inbox:%'")).toEqual([
      { id: runId, status: "running" },
    ]);
    const next = f.newWorker();
    const again = await next.claim();
    if (!again) throw new Error("no claim after the restart");
    const resumed = next.handle(again);
    await expect.poll(() => f.registry.get(runId)).toBeDefined();
    await f.tellOwner.run({
      runId,
      toolCallId: "call-after-restart",
      capabilityRef: "owner.tell",
      arguments: { text: "牙医改到周四了", push: true, urgency: "normal", reason: "时间变了" },
    } as never);
    f.setRunStatus(runId, "accepted");
    await f.finish(runId, "已经告诉用户");
    expect(await resumed).toMatchObject({ status: "done", result: "handled" });
    expect(f.query("SELECT id, status FROM runs WHERE id LIKE 'run:inbox:%'")).toEqual([
      { id: runId, status: "completed" },
    ]);
    expect(f.query("SELECT status, outcome, run_id, failures FROM inbox_events")).toEqual([
      { status: "done", outcome: "told", run_id: runId, failures: 0 },
    ]);
  });

  it("[I-261225-aehm] moves an outside event's run to the background when the owner spoke during the restart, and does not start it over", async () => {
    const f = await fixture();
    await f.mail("gmail:restart-owner", "一封要慢慢看的邮件");
    const service = new AbortController();
    const claim = await f.worker.claim();
    if (!claim) throw new Error("no claim");
    const handled = f.worker.handle(claim, service.signal);
    const runId = await f.admitted();
    f.setRunStatus(runId, "running");
    service.abort();
    await handled;
    const main = await f.mainThread.ensure();
    const thread = await f.threads.read(OWNER_ID, AGENT_ID, main);
    await f.write("owner-restart", "帮我设个闹钟");
    await f.commands.admitOwnerMessage({
      ownerId: OWNER_ID,
      agentId: AGENT_ID,
      threadId: main,
      expectedThreadRevision: thread?.revision ?? 0,
      sessionId: createSessionId("session-owner-restart"),
      idempotencyKey: "owner-restart",
      contentRef: "owner-restart" as never,
      sourceProofRef: "owner-proof",
      dataClassification: "private",
      resultRef: "owner-restart" as never,
    });
    const next = f.newWorker();
    const again = await next.claim();
    if (!again) throw new Error("no claim after the restart");
    const resumed = next.handle(again);
    await expect
      .poll(() => f.query("SELECT run_id, reason FROM run_set_asides"))
      .toEqual([{ run_id: runId, reason: "owner_message" }]);
    f.setRunStatus(runId, "accepted");
    await f.finish(runId, "看完了，不用说");
    expect(await resumed).toMatchObject({ status: "done", result: "handled" });
    expect(f.query("SELECT id, status FROM runs WHERE id LIKE 'run:inbox:%'")).toEqual([
      { id: runId, status: "completed" },
    ]);
  });

  it("REVERSE: an outside event's run that waits for the owner's approval past the limit is still stopped and tried again, and only the wait counts", async () => {
    const f = await fixture({ approvalWaitMs: 60 });
    await f.mail("gmail:approval", "要先问的事");
    const claim = await f.worker.claim();
    if (!claim) throw new Error("no claim");
    const handled = f.worker.handle(claim);
    const runId = await f.admitted();
    f.setRunStatus(runId, "running");
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(f.query("SELECT status FROM runs WHERE id = ?", runId)).toEqual([{ status: "running" }]);
    f.setRunStatus(runId, "awaiting_approval");
    expect(await handled).toMatchObject({ status: "done", result: "retry" });
    expect(f.query("SELECT status FROM runs WHERE id = ?", runId)).toEqual([
      { status: "cancelled" },
    ]);
    expect(f.query("SELECT status, run_id, failures FROM inbox_events")).toEqual([
      { status: "queued", run_id: null, failures: 1 },
    ]);
  });

  it("[ADR-0285] hands your 试着撤回 tap to her as its own run that answers you, never batched with a card answer", async () => {
    const f = await fixture();
    new ProductionActionTryUndo().registerSource(f.inbox.sources);
    new ProductionApprovalAnswers({
      threadOf: async () => null,
      mainThread: { read: async () => f.mainThread.ensure() },
    }).registerSource(f.inbox.sources);
    await f.inbox.submit({
      sourceKind: "approval_answer",
      sourceRef: "run:card-already-gone",
      sourceVersion: "approval:1:approved",
      summary: "approved",
      externalContent: false,
    });
    await f.inbox.submit({
      sourceKind: "action_try_undo",
      sourceRef: "action:issue-214",
      sourceVersion: "1",
      summary: "你在“做过的事”里点了试着撤回：在 GitHub 建了 issue #214",
      externalContent: false,
    });
    const answer = await f.worker.claim();
    expect(answer?.entries.map(({ sourceKind }) => sourceKind)).toEqual(["approval_answer"]);
    if (!answer) throw new Error("no claim");
    expect(await f.worker.handle(answer)).toMatchObject({ status: "done", result: "handled" });
    const undo = await f.worker.claim();
    expect(undo?.entries.map(({ sourceKind }) => sourceKind)).toEqual(["action_try_undo"]);
    if (!undo) throw new Error("no claim");
    const handled = f.worker.handle(undo);
    const runId = await f.admitted();
    const eventMessage = f.query<{ internal: number; content_ref: string }>(
      "SELECT internal, content_ref FROM thread_messages WHERE run_id = ? AND role <> 'agent'",
      runId,
    )[0];
    expect(eventMessage?.internal).toBe(1);
    expect(await f.text(eventMessage?.content_ref ?? "")).toContain("issue #214");
    await f.finish(runId, "我去关掉 issue #214，先给你看要调什么");
    expect(await handled).toMatchObject({ status: "done", result: "handled" });
    expect(
      f.query<{ outcome: string; runId: string }>(
        "SELECT outcome, run_id AS runId FROM inbox_events WHERE source_kind = 'action_try_undo'",
      ),
    ).toEqual([{ outcome: "answered", runId }]);
  });

  it("[ADR-0381] starts a turn when the owner hands the browser back, and shows that turn's answer to the owner without user_notify", async () => {
    const handedBack: string[][] = [];
    const f = await fixture({
      handedBack: async (...told) => {
        handedBack.push(told);
      },
    });
    const handOvers = new ProductionBrowserHandOvers({
      mainThread: { read: async () => f.mainThread.ensure() },
      openSubthread: async () => false,
      clearSite: async () => {
        throw new Error("UNEXPECTED_CLEAR");
      },
      stopAsking: async () => {
        throw new Error("UNEXPECTED_DECLINE");
      },
    });
    handOvers.registerSource(f.inbox.sources);
    handOvers.attach(f.inbox);
    await handOvers.answered({
      id: "approval:cart",
      status: "approved",
      requestedAt: START,
      display: {
        bodyPreview: "购物车放好了，付款要你本人点。",
        handOver: { browser: "public", url: "https://shop.example/cart" },
      },
      intentSnapshot: { threadId: await f.mainThread.ensure() },
    } as never);
    const claim = await f.worker.claim();
    if (!claim) throw new Error("no claim");
    const handled = f.worker.handle(claim);
    const runId = await f.admitted();
    expect(handedBack).toEqual([[runId, "approval:cart"]]);
    const eventMessage = f.query<{ content_ref: string }>(
      "SELECT content_ref FROM thread_messages WHERE run_id = ? AND role <> 'agent'",
      runId,
    )[0];
    const text = await f.text(eventMessage?.content_ref ?? "");
    expect(text).toContain("你最后写的回答会直接显示给用户");
    expect(text).toContain("https://shop.example/cart");
    await f.finish(runId, "付好了，订单号 A-1024。");
    expect(await handled).toMatchObject({ status: "done", result: "handled" });
    expect(
      f.query("SELECT internal FROM thread_messages WHERE run_id = ? AND role = 'agent'", runId),
    ).toEqual([{ internal: 0 }]);
    expect(
      f.query("SELECT outcome FROM inbox_events WHERE source_kind = 'browser_hand_over'"),
    ).toEqual([{ outcome: "answered" }]);
  });

  it.each([
    [
      "password_ask",
      () =>
        new ProductionPasswordAsks({
          ownerId: OWNER_ID,
          store: { getApproval: async () => undefined },
          grant: async () => null,
          locale: async () => "zh-CN",
          now: () => 0,
        }),
    ],
    ["action_try_undo", () => new ProductionActionTryUndo()],
  ])(
    "[I-261229-zavg] after the owner answers with %s, the round is told its last words are shown, and may end without saying them again",
    async (sourceKind, source) => {
      const f = await fixture();
      source().registerSource(f.inbox.sources);
      await f.inbox.submit({
        sourceKind,
        sourceRef: "approval:locked",
        sourceVersion: "approved",
        summary: "test-locked.pdf 已经打开",
        externalContent: false,
      });
      const claim = await f.worker.claim();
      if (!claim) throw new Error("no claim");
      const handled = f.worker.handle(claim);
      const runId = await f.admitted();
      const eventText = (await f.eventText(runId)) ?? "";
      expect(eventText).toContain(INBOX_OWNER_ACTION_PREFACE.text);
      expect(eventText).not.toContain(INBOX_EVENTS_PREFACE.text);
      expect(eventText).not.toContain(INBOX_EVENTS_ASK_ONE.text);
      expect(f.registry.mayStaySilent(runId)).toBe(false);
      await f.tellOwner.run({
        runId,
        toolCallId: "call-told",
        capabilityRef: "owner.tell",
        arguments: {
          text: "打开了，周五下午 3 点开会。",
          push: false,
          urgency: "normal",
          reason: "用户在等这个答案",
        },
      } as never);
      expect(f.registry.mayStaySilent(runId)).toBe(true);
      await f.finish(runId, "");
      expect(await handled).toMatchObject({ status: "done", result: "handled" });
      expect(f.registry.mayStaySilent(runId)).toBe(false);
    },
  );

  it("[ADR-0356] what Himawari did in a round woken by an event is shown with that event's own name and time", async () => {
    const f = await fixture();
    new ProductionApprovalAnswers({
      threadOf: async () => null,
      mainThread: { read: async () => f.mainThread.ensure() },
    }).registerSource(f.inbox.sources);
    new ProductionActionTryUndo().registerSource(f.inbox.sources);
    expect(f.inbox.sources.get(REMINDER_EVENT_KIND)?.label?.zh).toBe("提醒到点后");
    expect(f.inbox.sources.get("approval_answer")?.label?.zh).toBe("你回答同意卡片后");
    await f.inbox.submit({
      sourceKind: "action_try_undo",
      sourceRef: "action:reminder-rent",
      sourceVersion: "1",
      summary: "你在“做过的事”里点了试着撤回：建提醒 交房租",
      externalContent: false,
    });
    const claim = await f.worker.claim();
    if (!claim) throw new Error("no claim");
    const handled = f.worker.handle(claim);
    const runId = await f.admitted();
    const sources = f.repository.runExecutionSource(OWNER_ID, AGENT_ID);
    const describer = new ActionEntryDescriber({
      things: new Map(),
      output: async () => null,
      ask: async () => null,
      source: (id) => sources.read(id as never),
      sourceLabel: (kind) => f.inbox.sources.get(kind)?.label,
    });
    const source = await sources.read(runId as never);
    const details = await describer.describe(
      {
        ...scope,
        id: "owner-scope:after-answer",
        runId,
        toolCallId: "call-after-answer",
        step: null,
        threadId: "thread-main",
        tool: "reminder_create",
        capabilityRef: "reminder.set",
        detail: { zh: "建提醒: 交房租", en: "Set reminder", ja: "リマインダー" },
        title: null,
        preview: null,
        reason: "你同意了，所以把提醒建上",
        undo: "program",
        state: "done",
        basis: "approved",
        basisRef: null,
        errorCode: null,
        createdAt: START,
        startedAt: START,
        settledAt: START,
        holdUntil: null,
        undoOf: null,
      },
      { undone: false },
    );
    expect(details.source).toEqual({
      label: {
        zh: "你点了“试着撤回”后",
        en: "After you asked to try undoing",
        ja: "取り消しを頼まれたあと",
      },
      at: source?.occurredAt,
    });
    expect(details.reason).toEqual({ text: "你同意了，所以把提醒建上", owner: false });
    await f.finish(runId, "好");
    await handled;
  });

  const away = (id: string, answer: Record<string, unknown>, threadId: string) =>
    ({
      id,
      requestedAt: START,
      display: {
        macChrome: {
          state: "away",
          site: "sora-air.example",
          url: "https://www.sora-air.example/flights",
          task: "查 1 月 3 日东京到札幌的票，不订",
        },
      },
      intentSnapshot: { threadId },
      ...answer,
    }) as never;

  async function macCards(f: Awaited<ReturnType<typeof fixture>>, approvals: readonly never[]) {
    const waited: WaitingForMac[] = [];
    const cards = new MacChromeCards({
      store: {
        getApproval: async (id) =>
          (approvals as readonly { readonly id: string }[]).find((one) => one.id === id) as never,
      },
      waits: {
        wait: async (waiting) => {
          waited.push(waiting);
          return { resumed: false };
        },
      },
    });
    cards.registerSource(f.inbox.sources);
    cards.attach(f.inbox, {
      mainThread: { read: async () => f.mainThread.ensure() },
      openSubthread: async () => false,
    });
    return { cards, waited };
  }

  async function told(f: Awaited<ReturnType<typeof fixture>>, answer: string) {
    const claim = await f.worker.claim();
    if (!claim) throw new Error("no claim");
    const handled = f.worker.handle(claim);
    const runId = await f.admitted();
    const message = f.query<{ content_ref: string }>(
      "SELECT content_ref FROM thread_messages WHERE run_id = ? AND role <> 'agent'",
      runId,
    )[0];
    const text = await f.text(message?.content_ref ?? "");
    await f.finish(runId, answer);
    expect(await handled).toMatchObject({ status: "done", result: "handled" });
    expect(
      f.query("SELECT internal FROM thread_messages WHERE run_id = ? AND role = 'agent'", runId),
    ).toEqual([{ internal: 0 }]);
    return { runId, text };
  }

  it.each([
    ["waits for the Mac", { status: "approved" }, "Mac 一连上就会叫你接着办", 1],
    [
      "opens the site themselves",
      { status: "denied", ownerOpens: true },
      "App 已经替用户打开了网页",
      0,
    ],
    ["drops it", { status: "denied" }, "这件事不办了", 0],
  ])(
    "[ADR-0381] the owner answers a card left while the Mac was away: %s",
    async (_case, answer, said, waits) => {
      const f = await fixture();
      const approval = away("approval:away", answer, await f.mainThread.ensure());
      const { cards, waited } = await macCards(f, [approval]);
      expect(await cards.answered(approval)).toBe(true);
      expect(waited).toHaveLength(waits);
      const { text } = await told(f, "好。");
      expect(text).toContain(said);
      expect(text).toContain("https://www.sora-air.example/flights");
      expect(text).toContain("你最后写的回答会直接显示给用户");
    },
  );

  it("[ADR-0381] the Mac comes back: the turn that goes on may use the site without another card", async () => {
    const back: string[][] = [];
    const f = await fixture({
      macBack: async (...one) => {
        back.push(one);
      },
    });
    const approval = away("approval:away", { status: "approved" }, await f.mainThread.ensure());
    const { cards } = await macCards(f, [approval]);
    expect(await cards.back({ approvalId: "approval:away", item: "owed:1", times: 1 })).toBe(true);
    const { runId, text } = await told(f, "查到 3 班。");
    expect(back).toEqual([[runId, "approval:away"]]);
    expect(text).toContain("用户的 Mac 连上了");
    expect(text).toContain("owed:1");
    expect(text).toContain("https://www.sora-air.example/flights");
  });

  it("[reverse] [ADR-0381] an unanswered or refused card never brings the work back", async () => {
    const f = await fixture();
    const main = await f.mainThread.ensure();
    const { cards } = await macCards(f, [
      away("approval:pending", { status: "pending" }, main),
      away("approval:no", { status: "denied" }, main),
    ]);
    for (const approvalId of ["approval:pending", "approval:no", "approval:none"])
      expect(await cards.back({ approvalId, item: "owed:1", times: 1 })).toBe(false);
    expect(await cards.answered({ id: "approval:other", status: "approved" } as never)).toBe(false);
    expect(f.query("SELECT id FROM inbox_events")).toEqual([]);
  });

  it("names outside events by their kind, so the origin list does not grow with every event", () => {
    const origin = (sourceId: string) =>
      externalEventOrigin({ sourceType: "external_event", sourceId } as never);
    expect(origin("message:inbox:mail:aaa")).toBe("external_event:mail");
    expect(origin("message:inbox:mail:bbb")).toBe("external_event:mail");
  });

  const rent = (remindAt = "2026-11-25T00:00:00.000Z"): MemoryReminder =>
    ({
      id: "reminder:rent",
      ownerId: OWNER_ID,
      agentId: AGENT_ID,
      memoryId: "memory:rent",
      dueAt: remindAt,
      remindAt,
      repeat: "none",
      status: "scheduled",
      dismissedAt: null,
      createdAt: START,
      updatedAt: START,
    }) as MemoryReminder;

  describe("[ADR-0395] when an old job of the owner is still open", () => {
    async function withOldJob(status: "running" | "awaiting_approval") {
      const f = await fixture({ makeWay: true });
      const main = await f.mainThread.ensure();
      const say = async (name: string, words: string) => {
        const thread = await f.threads.read(OWNER_ID, AGENT_ID, main);
        await f.write(name, words);
        const { message } = await f.commands.admitOwnerMessage({
          ownerId: OWNER_ID,
          agentId: AGENT_ID,
          threadId: main,
          expectedThreadRevision: thread?.revision ?? 0,
          sessionId: createSessionId(`session-${name}`),
          idempotencyKey: name,
          contentRef: name as never,
          sourceProofRef: "owner-proof",
          dataClassification: "private",
          resultRef: name as never,
        });
        if (!message.runId) throw new Error("no run");
        return message.runId;
      };
      const job = await say("owner-long", "用浏览器依次试五个网站");
      f.setRunStatus(job, status);
      const tryNow = async () => {
        const claim = await f.worker.claim();
        if (!claim) throw new Error("no claim");
        return f.worker.handle(claim);
      };
      const pass = (milliseconds: number) => {
        f.clock.value = new Date(Date.parse(f.clock.value) + milliseconds).toISOString();
      };
      const asides = () =>
        f.query<{ run_id: string; reason: string }>("SELECT run_id, reason FROM run_set_asides");
      return { f, main, job, say, tryNow, pass, asides };
    }

    it.each(["running", "awaiting_approval"] as const)(
      "says a due reminder within 3 seconds while the job is %s, and leaves the job alone",
      async (status) => {
        const { f, main, job, tryNow, pass, asides } = await withOldJob(status);
        f.due.push(rent());
        await f.reminders.tick();
        expect(await tryNow()).toMatchObject({ result: "yield" });
        expect(asides()).toEqual([]);
        pass(2_999);
        expect(await tryNow()).toMatchObject({ result: "yield" });
        expect(f.worker.lookAgainInMs).toBe(1);
        pass(1);
        const handled = tryNow();
        const runId = await f.admitted();
        expect(asides()).toEqual([{ run_id: job, reason: "reminder" }]);
        await f.finish(runId, "到点提醒");
        expect(await handled).toMatchObject({ result: "handled" });
        const said = await f.threads.listMessages(OWNER_ID, AGENT_ID, main, 0, 20);
        expect(said.map(({ id }) => id)).toContain(
          reminderMessageId("reminder:rent", rent().remindAt),
        );
        expect(f.query("SELECT status FROM runs WHERE id = ?", job)).toEqual([{ status }]);
      },
    );

    it("holds a mail back for a whole minute before it goes ahead of the job", async () => {
      const { f, job, tryNow, pass, asides } = await withOldJob("running");
      await f.mail("gmail:minute", "一封邮件");
      for (const milliseconds of [0, 3_000, 56_999]) {
        pass(milliseconds);
        expect(await tryNow()).toMatchObject({ result: "yield" });
      }
      expect(asides()).toEqual([]);
      pass(1);
      const handled = tryNow();
      const runId = await f.admitted();
      expect(asides()).toEqual([{ run_id: job, reason: "event" }]);
      await f.finish(runId, "不用说");
      expect(await handled).toMatchObject({ result: "handled" });
    });

    it("takes a due reminder within 3 seconds while another event is still being worked on", async () => {
      const { f, job, pass, asides } = await withOldJob("running");
      f.setRunStatus(job, "completed");
      await f.mail("gmail:slow", "一封要看很久的邮件");
      const mail = await f.worker.claim();
      if (!mail) throw new Error("no claim");
      const reading = f.worker.handle(mail);
      const mailRun = await f.admitted();
      f.setRunStatus(mailRun, "running");
      f.due.push(rent());
      await f.reminders.tick();
      pass(2_999);
      expect(await f.worker.claim()).toBeUndefined();
      pass(1);
      const reminder = await f.worker.claim();
      expect(asides()).toEqual([{ run_id: mailRun, reason: "reminder" }]);
      if (!reminder) throw new Error("no claim");
      const saying = f.worker.handle(reminder);
      await f.finish(await f.admitted(), "到点提醒");
      expect(await saying).toMatchObject({ result: "handled" });
      f.setRunStatus(mailRun, "accepted");
      await f.finish(mailRun, "看完了，不用说");
      expect(await reading).toMatchObject({ result: "handled" });
    });
  });

  it("[ADR-0285] wakes her for a due reminder, once, and lets her leave it in the main conversation without pushing", async () => {
    const f = await fixture();
    f.due.push(rent());
    expect(await f.reminders.tick()).toBe(1);
    await f.reminders.tick();
    expect(
      f.query<{ source_kind: string; priority: number }>(
        "SELECT source_kind, priority FROM inbox_events",
      ),
    ).toEqual([{ source_kind: "reminder", priority: 1 }]);
    const claim = await f.worker.claim();
    if (!claim) throw new Error("no claim");
    const handled = f.worker.handle(claim);
    const runId = await f.admitted();
    const eventText =
      (await f.text(
        f.query<{ content_ref: string }>(
          "SELECT content_ref FROM thread_messages WHERE run_id = ? AND role <> 'agent'",
          runId,
        )[0]?.content_ref ?? "",
      )) ?? "";
    expect(eventText).toContain("用户定的提醒到点了：交房租（定的时间：北京时间 00:00）");
    const said = (await f.tellOwner.run({
      runId,
      toolCallId: "call-rent",
      capabilityRef: "owner.tell",
      arguments: {
        text: "交房租的提醒到了，你上午说已经交了，所以没推手机。",
        push: false,
        urgency: "low",
        reason: "主人说过已经交了",
      },
    } as never)) as { messageId: string; pushed: boolean };
    expect(said.messageId).toBe(reminderMessageId("reminder:rent", rent().remindAt));
    await f.finish(runId, "已经交了，不推");
    expect(await handled).toMatchObject({ result: "handled" });
    const main = await f.mainThread.ensure();
    const visible = await f.threads.listMessages(OWNER_ID, AGENT_ID, main, 0, 20);
    expect(visible.map(({ id }) => id)).toEqual([said.messageId]);
    expect(f.query("SELECT 1 FROM web_push_outbox")).toEqual([]);
    expect(
      f.query<{ verdict: string; reason_code: string }>(
        "SELECT verdict, reason_code FROM decision_ledger WHERE kind = 'proactive'",
      ),
    ).toEqual([{ verdict: "silent", reason_code: "told_in_app" }]);
  });

  it("REVERSE: writes the reminder's own words into the main conversation and pushes them when her run fails", async () => {
    const f = await fixture();
    f.due.push(rent());
    await f.reminders.tick();
    const claim = await f.worker.claim();
    if (!claim) throw new Error("no claim");
    const handled = f.worker.handle(claim);
    const runId = await f.admitted();
    const handle = openQualifiedDatabase(
      f.query<{ file: string }>("PRAGMA database_list")[0]?.file ?? "",
    );
    try {
      handle.prepare("UPDATE runs SET status = 'failed' WHERE id = ?").run(runId);
    } finally {
      handle.close();
    }
    expect(await handled).toMatchObject({ result: "handled" });
    expect(f.query<{ outcome: string }>("SELECT outcome FROM inbox_events")).toEqual([
      { outcome: "reminder_fallback" },
    ]);
    const main = await f.mainThread.ensure();
    const visible = await f.threads.listMessages(OWNER_ID, AGENT_ID, main, 0, 20);
    const messageId = reminderMessageId("reminder:rent", rent().remindAt);
    expect(visible.map(({ id }) => id)).toEqual([messageId]);
    expect(await f.text(visible[0]?.contentRef ?? "")).toBe("交房租");
    expect(
      f.query<{ kind: string; source_ref: string }>("SELECT kind, source_ref FROM web_push_outbox"),
    ).toEqual([{ kind: "reminder", source_ref: messageId }]);
  });

  it("REVERSE: keeps one reminder message when her run is too slow and then finishes late", async () => {
    const f = await fixture({ reminderGraceMs: 0 });
    f.due.push(rent());
    await f.reminders.tick();
    const claim = await f.worker.claim();
    if (!claim) throw new Error("no claim");
    const handled = f.worker.handle(claim);
    const runId = await f.admitted();
    const messageId = reminderMessageId("reminder:rent", rent().remindAt);
    for (let attempt = 0; attempt < 200; attempt += 1) {
      if (f.query("SELECT 1 FROM thread_messages WHERE id = ?", messageId).length > 0) break;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    const late = (await f.tellOwner.run({
      runId,
      toolCallId: "call-late",
      capabilityRef: "owner.tell",
      arguments: { text: "该交房租了", push: true, urgency: "normal", reason: "到点了" },
    } as never)) as { alreadyTold?: boolean };
    expect(late.alreadyTold).toBe(true);
    await f.finish(runId, "到点提醒");
    expect(await handled).toMatchObject({ result: "handled" });
    const main = await f.mainThread.ensure();
    const visible = await f.threads.listMessages(OWNER_ID, AGENT_ID, main, 0, 20);
    expect(visible.map(({ id }) => id)).toEqual([messageId]);
    expect(f.query("SELECT 1 FROM web_push_outbox")).toHaveLength(1);
  });
  it("[I-261212-hijf] keeps an outside event through a model outage instead of giving up after three refused tries, then handles it once the model answers", async () => {
    const f = await fixture({ modelOutage: true });
    await f.mail("gmail:outage", "发件人 school@example.com：今天截止的请假表");
    const row = () =>
      f.query<{ status: string; failures: number; reason_code: string | null }>(
        "SELECT status, failures, reason_code FROM inbox_events",
      )[0];
    const minute = 60_000;
    let waited = 0;
    for (let refused = 1; refused <= 5; refused += 1) {
      const claim = await f.worker.claim();
      if (!claim) throw new Error(`no claim on try ${refused}`);
      const handled = f.worker.handle(claim);
      const runId = await f.admitted();
      await f.callModel(runId, { refused: 403 });
      f.failRun(runId);
      expect(await handled).toMatchObject({ status: "done", result: "retry" });
      expect(row()).toMatchObject({ status: "queued", failures: 0 });
      expect(await f.worker.claim()).toBeUndefined();
      const pause = minute * 2 ** (refused - 1);
      f.clock.value = new Date(Date.parse(f.clock.value) + pause - 1000).toISOString();
      expect(await f.worker.claim()).toBeUndefined();
      f.clock.value = new Date(Date.parse(f.clock.value) + 1000).toISOString();
      waited += pause;
    }
    expect(waited).toBe(31 * minute);
    const claim = await f.worker.claim();
    if (!claim) throw new Error("no claim after the outage");
    const handled = f.worker.handle(claim);
    const runId = await f.admitted();
    await f.callModel(runId, { costMicros: 20 });
    await f.finish(runId, "已经过了，不再打扰");
    expect(await handled).toMatchObject({ status: "done", result: "handled" });
    expect(row()).toMatchObject({ status: "done", failures: 0 });
    expect(f.query("SELECT 1 FROM runs WHERE id LIKE 'run:inbox:%'")).toHaveLength(6);
  });

  it("[I-261231-3tpp] 一轮里自己重试了 9 次都被拒（一共断了 8 秒）：一分钟多就再取活，不停一小时", async () => {
    const f = await fixture({ modelOutage: true });
    await f.mail("gmail:burst", "发件人 school@example.com：今天截止的请假表");
    const claim = await f.worker.claim();
    if (!claim) throw new Error("no claim");
    const handled = f.worker.handle(claim);
    const runId = await f.admitted();
    const later = (seconds: number) => {
      f.clock.value = new Date(Date.parse(f.clock.value) + seconds * 1000).toISOString();
    };
    await f.callModel(runId, { refused: 429 }, 9);
    f.failRun(runId);
    expect(await handled).toMatchObject({ status: "done", result: "retry" });
    later(67);
    expect(await f.worker.claim()).toBeUndefined();
    later(1);
    expect(await f.worker.claim()).toBeDefined();
  });

  it("REVERSE: counts a failure the model was paid for, waits longer each time, and keeps the event and its reason when the tries run out", async () => {
    const f = await fixture({ modelOutage: true });
    await f.mail("gmail:broken", "一封每次都处理失败的邮件");
    const row = () =>
      f.query<{
        status: string;
        failures: number;
        reason_code: string | null;
        summary_ref: string | null;
      }>("SELECT status, failures, reason_code, summary_ref FROM inbox_events")[0];
    for (const [tries, wait] of [
      [1, 60_000],
      [2, 120_000],
    ] as const) {
      const claim = await f.worker.claim();
      if (!claim) throw new Error(`no claim on try ${tries}`);
      const handled = f.worker.handle(claim);
      const runId = await f.admitted();
      await f.callModel(runId, { costMicros: 30 });
      f.failRun(runId);
      expect(await handled).toMatchObject({ status: "done", result: "retry" });
      expect(row()).toMatchObject({ status: "queued", failures: tries });
      f.clock.value = new Date(Date.parse(f.clock.value) + wait - 1000).toISOString();
      expect(await f.worker.claim()).toBeUndefined();
      f.clock.value = new Date(Date.parse(f.clock.value) + 1000).toISOString();
    }
    const claim = await f.worker.claim();
    if (!claim) throw new Error("no third claim");
    const handled = f.worker.handle(claim);
    const runId = await f.admitted();
    await f.callModel(runId, { costMicros: 30 });
    f.failRun(runId);
    expect(await handled).toMatchObject({ status: "done", result: "retry" });
    expect(row()).toMatchObject({ status: "failed", failures: 3, reason_code: "run_failed" });
    expect(row()?.summary_ref).not.toBeNull();
    await f.inbox.maintain();
    expect(row()?.summary_ref).not.toBeNull();
    const main = await f.mainThread.ensure();
    const board = await f.unhandledBoard.board(main);
    expect(board).toContain("1 件事试满次数也没处理成");
    expect(board).toContain("来源 新邮件，原因 run_failed：1 件");
    expect(await f.unhandledBoard.board("thread:somewhere-else")).toBeUndefined();
  });

  it("REVERSE: shows no unhandled board when every event was handled", async () => {
    const f = await fixture({ modelOutage: true });
    const main = await f.mainThread.ensure();
    expect(await f.unhandledBoard.board(main)).toBeUndefined();
  });

  const call = (runId: string, toolCallId: string, args: Record<string, unknown>) =>
    ({
      runId,
      toolCallId,
      capabilityRef: "owner.review",
      arguments: args,
    }) as never;

  it("[ADR-0341] wakes her in the main conversation when a review she set comes due, with what to look at, why and the owner's rules, as a run the owner did not start", async () => {
    const f = await fixture();
    f.rules.push("夜里 23 点到早上 7 点别推送");
    const set = (await f.reviews.run(
      call("run:owner-said-ticket", "call-review", {
        at: "2026-11-25T09:30:00+09:00",
        about: "火车票今天开售，提醒用户去抢",
        basis: "用户说过“12 月的火车票 11 月 25 日开售”",
      }),
    )) as { value: { review: string; at: string; status: string } };
    expect(set.value).toMatchObject({ at: "2026-11-25 09:30（Asia/Tokyo）", status: "active" });
    expect(await f.reviews.tick()).toBe(0);
    f.clock.value = "2026-11-25T00:30:00.000Z";
    expect(await f.reviews.tick()).toBe(1);
    expect(await f.reviews.tick()).toBe(0);
    expect(
      f.query<{ source_kind: string; priority: number; external_content: number }>(
        "SELECT source_kind, priority, external_content FROM inbox_events",
      ),
    ).toEqual([{ source_kind: REVIEW_EVENT_KIND, priority: 8, external_content: 0 }]);
    expect(
      f.query<{ status: string; fired_at: string }>(
        "SELECT status, fired_at FROM main_thread_reviews",
      ),
    ).toEqual([{ status: "fired", fired_at: "2026-11-25T00:30:00.000Z" }]);
    const claim = await f.worker.claim();
    if (!claim) throw new Error("no claim");
    const handled = f.worker.handle(claim);
    const runId = await f.admitted();
    const eventText =
      (await f.text(
        f.query<{ content_ref: string }>(
          "SELECT content_ref FROM thread_messages WHERE run_id = ? AND role <> 'agent'",
          runId,
        )[0]?.content_ref ?? "",
      )) ?? "";
    expect(eventText).toContain("来源：你给自己定的回顾到了");
    expect(eventText).toContain("定的时间：2026-11-25 09:30（Asia/Tokyo）");
    expect(eventText).toContain("用户说过“12 月的火车票 11 月 25 日开售”");
    expect(eventText).toContain("这次专门看：火车票今天开售，提醒用户去抢");
    expect(eventText).toContain("- 夜里 23 点到早上 7 点别推送");
    expect(eventText).toContain("这次专门看的每件事都要有个结果");
    expect(eventText).toContain("没查过就推到下一次不算结果，没有新邮件、新消息也不算结果");
    expect(eventText).toContain("说过一次、用户没回，不等于已经办好");
    expect(eventText).toContain("结束前用 review_schedule 定下一次回顾");
    expect(eventText).toContain("再看上次回顾以来用户问过你的话，一句句过");
    expect(eventText).toContain("每件用 missed_record 记一条，不用为这个开口");
    expect(eventText).toContain(
      "用户问之前你已经主动提醒过的（当时回一句“记下了”、问了你才答的，都不是提醒过）",
    );
    const source = await f.repository.runExecutionSource(OWNER_ID, AGENT_ID).read(runId);
    expect(source?.sourceType).toBe("schedule");
    expect(await f.externalContent.read(runId)).toEqual([]);
    await f.finish(runId, "看了开售的事，用户早上已经说买到了，不说");
    expect(await handled).toMatchObject({ result: "handled" });
    expect(
      f.query<{ verdict: string; reason_code: string }>(
        "SELECT verdict, reason_code FROM decision_ledger WHERE kind = 'proactive'",
      ),
    ).toEqual([{ verdict: "silent", reason_code: "kept_silent" }]);
  });

  it("[I-261228-47ok] reaches the owner when she names the review by the number she was given when she set it, and tells her which numbers fit when she names something else", async () => {
    const f = await fixture();
    const set = (await f.reviews.run(
      call("run:owner-said-flight", "call-review", {
        at: "2026-11-25T09:30:00+09:00",
        about: "明早的航班，提醒用户几点出门",
        basis: "用户说过明早 8:50 起飞",
      }),
    )) as { value: { review: string } };
    f.clock.value = "2026-11-25T00:30:00.000Z";
    expect(await f.reviews.tick()).toBe(1);
    const claim = await f.worker.claim();
    if (!claim) throw new Error("no claim");
    const handled = f.worker.handle(claim);
    const runId = await f.admitted();
    const tell = (toolCallId: string, about: readonly string[]) =>
      f.tellOwner.run({
        runId,
        toolCallId,
        capabilityRef: "owner.tell",
        arguments: {
          text: "明早 6:20 前出门",
          push: false,
          urgency: "normal",
          reason: "早班机",
          about,
        },
      } as never);
    const [event] = f.query<{ id: string }>("SELECT id FROM inbox_events");
    await expect(tell("call-other", ["review:another-one"])).rejects.toMatchObject({
      code: "TELL_OWNER_INPUT_INVALID",
      problems: [{ field: "about", problem: "not_allowed_value" }],
      events: [event?.id],
    });
    const main = await f.mainThread.ensure();
    expect(await f.threads.listMessages(OWNER_ID, AGENT_ID, main, 0, 20)).toHaveLength(0);
    expect(await tell("call-own", [set.value.review])).toMatchObject({ said: true });
    expect(await f.threads.listMessages(OWNER_ID, AGENT_ID, main, 0, 20)).toHaveLength(1);
    await f.finish(runId, "提醒了出门时间");
    await handled;
    expect(f.query("SELECT outcome FROM inbox_events")).toEqual([{ outcome: "told" }]);
  });

  it("[I-261228-47ok] a review, a missed record or an owed thing she cannot write down says which part is wrong", async () => {
    const f = await fixture();
    await f.mainThread.ensure();
    const at = "2026-11-26T09:00:00+09:00";
    const problem = (field: string, why: string) => ({ problems: [{ field, problem: why }] });
    const review = (args: Record<string, unknown>) =>
      f.reviews.run(call("run:owner", `call-${JSON.stringify(args)}`, args));
    await expect(review({ at: "明天早上", basis: "x" })).rejects.toMatchObject(
      problem("at", "not_allowed_value"),
    );
    await expect(review({ at: "2026-11-24T09:00:00+09:00", basis: "x" })).rejects.toMatchObject({
      code: "REVIEW_TIME_NOT_FUTURE",
      ...problem("at", "not_allowed_value"),
    });
    await expect(review({ at })).rejects.toMatchObject(problem("basis", "missing"));
    await expect(review({ at, basis: "x", every: 5 })).rejects.toMatchObject(
      problem("every", "not_for_this_action"),
    );
    const missed = (args: Record<string, unknown>) =>
      f.missed.run(call("run:owner", `call-${JSON.stringify(args)}`, { what: "w", ...args }));
    await expect(missed({ should_have_said: "早上" })).rejects.toMatchObject(
      problem("owner_messages", "missing"),
    );
    await expect(
      missed({ should_have_said: "早上", owner_messages: ["message:nope"] }),
    ).rejects.toMatchObject(problem("owner_messages", "not_allowed_value"));
    await expect(missed({ should_have_said: "早上", memories: [99] })).rejects.toMatchObject(
      problem("memories", "not_allowed_value"),
    );
    await expect(
      f.owed.run(
        owedCall("review-done", "call-kept", {
          recorded: [],
          already: [],
          kept: [{ item: "not-an-item", why: "还要" }],
          note: "看过了",
        }),
      ),
    ).rejects.toMatchObject(problem("kept.item", "not_allowed_value"));
  });

  it("REVERSE: a paused or cancelled review does not wake her, and a resumed one wakes her once", async () => {
    const f = await fixture();
    const set = (await f.reviews.run(
      call("run:owner", "call-pause", {
        at: "2026-11-25T09:10:00+09:00",
        basis: "用户说周三前回复房东",
      }),
    )) as { value: { review: string } };
    const other = (await f.reviews.run(
      call("run:owner", "call-cancel", {
        at: "2026-11-25T09:10:00+09:00",
        basis: "看一下整体",
      }),
    )) as { value: { review: string } };
    expect(await f.reviews.change(set.value.review, "pause")).toMatchObject({ status: "paused" });
    expect(await f.reviews.change(other.value.review, "cancel")).toMatchObject({
      status: "cancelled",
    });
    f.clock.value = "2026-11-25T00:20:00.000Z";
    expect(await f.reviews.tick()).toBe(0);
    expect(f.query("SELECT 1 FROM inbox_events")).toEqual([]);
    expect(await f.reviews.change(set.value.review, "resume")).toMatchObject({ status: "active" });
    expect(await f.reviews.tick()).toBe(1);
    expect(await f.reviews.change(other.value.review, "resume")).toMatchObject({
      status: "cancelled",
    });
    expect(await f.reviews.tick()).toBe(0);
  });

  it("REVERSE: refuses a review time that is past, has no time zone, or a review with no basis, and stores nothing", async () => {
    const f = await fixture();
    for (const args of [
      { at: "2026-11-24T09:00:00+09:00", basis: "昨天的事" },
      { at: "2026-11-25T09:00:00+09:00", basis: "正好是现在" },
      { at: "2026-11-26T09:00:00", basis: "没有时区" },
      { at: "明天早上", basis: "不是时刻" },
      { at: "2026-11-26T09:00:00+09:00" },
      { at: "2026-11-26T09:00:00+09:00", basis: "   " },
      { at: "2026-11-26T09:00:00+09:00", basis: "多了参数", every: 5 },
    ])
      await expect(
        f.reviews.run(call("run:owner", `call-${JSON.stringify(args)}`, args)),
      ).rejects.toBeInstanceOf(ReviewInputError);
    expect(f.query("SELECT 1 FROM main_thread_reviews")).toEqual([]);
  });

  it("[ADR-0341] runs the first review the upgrade set for an existing main conversation, saying the system set it, and lists it in the task list until then", async () => {
    const f = await fixture();
    const handle = openQualifiedDatabase(f.file);
    try {
      handle
        .prepare(
          `INSERT INTO main_thread_reviews (id, owner_id, agent_id, due_at, about_ref, basis_ref,
             set_by, status, created_by_run_id, fired_at, created_at, updated_at)
           VALUES ('review:launch:1', ?, ?, ?, NULL, NULL, 'launch', 'active', NULL, NULL, ?, ?)`,
        )
        .run(OWNER_ID, AGENT_ID, f.clock.value, f.clock.value, f.clock.value);
    } finally {
      handle.close();
    }
    expect(await f.reviews.timers()).toEqual([
      expect.objectContaining({
        timerId: "review:launch:1",
        kind: "follow_up",
        createdBy: "self",
        ownerWords: expect.stringContaining("回顾功能上线后的第一次回顾"),
      }),
    ]);
    expect(await f.reviews.tick()).toBe(1);
    expect(await f.reviews.tick()).toBe(0);
    const rows = f.query<{ source_kind: string; source_ref: string; summary_ref: string }>(
      "SELECT source_kind, source_ref, summary_ref FROM inbox_events",
    );
    expect(rows.map(({ source_kind, source_ref }) => [source_kind, source_ref])).toEqual([
      ["review", "review:launch:1"],
    ]);
    const summary = (await f.text(rows[0]?.summary_ref ?? "")) ?? "";
    expect(summary).toContain("回顾功能上线后的第一次回顾");
    expect(summary).toContain("现在没有新事。把你对用户的整体了解过一遍");
    expect(await f.reviews.timers()).toEqual([]);
  });

  it("[ADR-0341] tells her each round in the main conversation which reviews are waiting, and says so plainly when there are none", async () => {
    const f = await fixture();
    const main = await f.mainThread.ensure();
    expect(await f.reviews.board(main)).toBe("【排着的回顾】你现在没有给自己排回顾。");
    expect(await f.reviews.board("thread:subthread:x")).toBeUndefined();
    const set = (await f.reviews.run(
      call("run:owner", "call-board", {
        at: "2026-11-26T08:30:00+09:00",
        about: "周四家长会前一天提醒带签字表",
        basis: "用户说周四家长会要带签字表",
      }),
    )) as { value: { review: string } };
    await f.reviews.run(
      call("run:owner", "call-board-2", { at: "2026-11-27T08:30:00+09:00", basis: "整体看一遍" }),
    );
    await f.reviews.change(set.value.review, "pause");
    expect(await f.reviews.board(main)).toBe(
      [
        "【排着的回顾】你给自己定的、还没到的回顾（用户在任务清单里看得到，也能撤销）：",
        "- 2026-11-26 08:30（Asia/Tokyo）：周四家长会前一天提醒带签字表（用户暂停了，到点不会叫醒你）",
        "- 2026-11-27 08:30（Asia/Tokyo）：把整体过一遍",
      ].join("\n"),
    );
  });

  it("[ADR-0341] records something she should have said sooner, quoting the owner's real words and a real memory, and shows it each round", async () => {
    const f = await fixture();
    const main = await f.mainThread.ensure();
    const thread = await f.threads.read(OWNER_ID, AGENT_ID, main);
    await f.write("owner-deadline", "报名表 12 月 1 日截止");
    await f.commands.admitOwnerMessage({
      ownerId: OWNER_ID,
      agentId: AGENT_ID,
      threadId: main,
      expectedThreadRevision: thread?.revision ?? 0,
      sessionId: createSessionId("session-owner-deadline"),
      idempotencyKey: "owner-deadline",
      contentRef: "owner-deadline" as never,
      sourceProofRef: "owner-proof-deadline",
      dataClassification: "private",
      resultRef: "owner-deadline" as never,
    });
    const said = f.query<{ id: string }>("SELECT id FROM thread_messages WHERE role = 'owner'")[0]
      ?.id;
    await f.remember("memory:form", "报名表要家长签字", null);
    const number = f.query<{ number: number }>("SELECT number FROM memory_numbers")[0]?.number;
    expect(await f.missed.board(main)).toBeUndefined();
    await f.missed.run(
      call("run:owner-asked", "call-missed", {
        what: "报名表 12 月 1 日截止，要家长签字",
        owner_messages: [said],
        memories: [number],
        should_have_said: "11-25 用户说截止日的那一轮之后，截止前两天",
      }),
    );
    expect(f.query("SELECT run_id, quoted_messages, quoted_memories FROM missed_records")).toEqual([
      { run_id: "run:owner-asked", quoted_messages: 1, quoted_memories: 1 },
    ]);
    const board = await f.missed.board(main);
    expect(board).toContain("【漏说记录】");
    expect(board).toContain(
      "- 2026-11-25 记下：“报名表 12 月 1 日截止，要家长签字”，本该在“11-25 用户说截止日的那一轮之后，截止前两天”说。",
    );
    expect(await f.missed.board("thread:subthread:x")).toBeUndefined();
  });

  it("[I-261231-v2kz] a review can write down what she should have said before the owner asked, citing his earlier words", async () => {
    const f = await fixture();
    const main = await f.mainThread.ensure();
    const said = await ownerSays(f, "deadline", "报名表 11 月 25 日截止，要家长签字");
    await f.reviews.run(
      call("run:owner-said", "call-review", {
        at: "2026-11-25T09:30:00+09:00",
        basis: "每天整体过一遍",
      }),
    );
    f.clock.value = "2026-11-25T00:30:00.000Z";
    await f.reviews.tick();
    const claim = await f.worker.claim();
    if (!claim) throw new Error("no claim");
    const handled = f.worker.handle(claim);
    const runId = await f.admitted();
    await f.missed.run(
      call(runId, "call-missed", {
        what: "报名表 11 月 25 日截止",
        owner_messages: [said],
        should_have_said: "11-25 早上",
      }),
    );
    await f.finish(runId, "补记了一条漏说，没有要现在说的");
    await handled;
    expect(f.query("SELECT run_id FROM missed_records")).toEqual([{ run_id: runId }]);
    expect(await f.missed.board(main)).toContain("报名表 11 月 25 日截止");
  });

  it("REVERSE: refuses a missed record that cites nothing, a message that is not the owner's, or a memory that does not exist", async () => {
    const f = await fixture();
    await f.mainThread.ensure();
    for (const args of [
      { what: "没有出处", should_have_said: "早上" },
      { what: "编的消息", owner_messages: ["message:nope"], should_have_said: "早上" },
      { what: "编的记忆", memories: [99], should_have_said: "早上" },
      { what: "", memories: [1], should_have_said: "早上" },
    ])
      await expect(
        f.missed.run(call("run:owner", `call-${JSON.stringify(args)}`, args)),
      ).rejects.toBeInstanceOf(MissedRecordInputError);
    expect(f.query("SELECT 1 FROM missed_records")).toEqual([]);
  });

  const eventMessage = async (f: Awaited<ReturnType<typeof fixture>>) => {
    const claim = await f.worker.claim();
    if (!claim) throw new Error("no claim");
    const handled = f.worker.handle(claim);
    const runId = await f.admitted();
    const text =
      (await f.text(
        f.query<{ content_ref: string }>(
          "SELECT content_ref FROM thread_messages WHERE run_id = ? AND role <> 'agent'",
          runId,
        )[0]?.content_ref ?? "",
      )) ?? "";
    await f.finish(runId, "不说");
    await handled;
    return text;
  };

  it("[ADR-0341] asks about one outside event against everything she knows of the owner, and keeps quiet when unsure", async () => {
    const f = await fixture();
    await f.mail("gmail:ask-1", "发件人 school@example.com：报名表今天截止");
    const text = await eventMessage(f);
    expect(text).toContain(
      "这件事来了，结合你对用户的整体了解看：有没有用户该知道、该拿主意、或你能替他办的。宁可闭嘴：拿不准、不要紧的不出声。",
    );
    expect(text).not.toContain("这一批事来了");
    expect(text).not.toContain("只在真有新东西");
  });

  const ownerSays = async (
    f: Awaited<ReturnType<typeof fixture>>,
    key: string,
    words: string,
    messageId?: string,
  ) => {
    const main = await f.mainThread.ensure();
    const thread = await f.threads.read(OWNER_ID, AGENT_ID, main);
    await f.write(`owner-${key}`, words);
    await f.commands.admitOwnerMessage({
      ownerId: OWNER_ID,
      agentId: AGENT_ID,
      threadId: main,
      expectedThreadRevision: thread?.revision ?? 0,
      sessionId: createSessionId(`session-owner-${key}`),
      idempotencyKey: `owner-${key}`,
      contentRef: `owner-${key}` as never,
      sourceProofRef: `owner-proof-${key}`,
      dataClassification: "private",
      resultRef: `owner-${key}` as never,
      runId: createRunId(`run:owner-${key}`),
      ...(messageId ? { messageId: messageId as never } : {}),
    });
    const said = f.query<{ id: string }>(
      "SELECT id FROM thread_messages WHERE role = 'owner' AND content_ref = ?",
      `owner-${key}`,
    )[0]?.id;
    if (!said) throw new Error("owner message missing");
    f.failRun(createRunId(`run:owner-${key}`));
    return said;
  };
  const STILL_CANNOT = {
    closest: ["tool:web_search"],
    why_not: "只能搜网页，动不了用户的东西",
    still_wanted: "用户还等着用",
  };
  const owedCall = (
    tool: "list" | "record" | "update" | "review-done",
    toolCallId: string,
    args: Record<string, unknown>,
    runId = "run:owner-said",
  ) =>
    ({
      runId,
      toolCallId,
      capabilityRef: tool === "list" ? "owner.ability.list" : `owner.owed.${tool}`,
      arguments: tool === "record" ? { ...STILL_CANNOT, ...args } : args,
    }) as never;
  const calendarOwed = async (f: Awaited<ReturnType<typeof fixture>>) => {
    const said = await ownerSays(f, "notion", "把会议记录整理进我的 Notion");
    const recorded = (await f.owed.run(
      owedCall("record", "call-record", {
        what: "把会议记录整理进 Notion",
        missing: "连上 Notion",
        progress: "会议记录已经整理好，在 meeting.md",
        owner_messages: [said],
      }),
    )) as { value: { recorded: string; timesRequested: number } };
    return { said, item: recorded.value.recorded, times: recorded.value.timesRequested };
  };
  const connectNotion = (f: Awaited<ReturnType<typeof fixture>>, tools?: string[]) => {
    f.apps.list.push({
      name: "notion",
      title: "Notion",
      status: "connected",
      connectedAt: f.clock.value,
    });
    if (tools) f.apps.tools.set("notion", tools);
  };
  const wokenRun = async (f: Awaited<ReturnType<typeof fixture>>) => {
    const claim = await f.worker.claim();
    if (!claim) throw new Error("no claim");
    const handled = f.worker.handle(claim);
    const runId = await f.admitted();
    const text =
      (await f.text(
        f.query<{ content_ref: string }>(
          "SELECT content_ref FROM thread_messages WHERE run_id = ? AND role <> 'agent'",
          runId,
        )[0]?.content_ref ?? "",
      )) ?? "";
    return { runId, handled, text };
  };
  const offerOwed = async (
    f: Awaited<ReturnType<typeof fixture>>,
    runId: string,
    options: readonly Record<string, unknown>[],
    toolCallId = "call-offer",
  ) =>
    (await f.messageOptions.offer({
      runId,
      toolCallId,
      capabilityRef: "owner.options.offer",
      arguments: { options },
      dataClassification: "private",
      context: { threadId: await f.mainThread.ensure() },
    } as never)) as { setId: string };
  const tell = async (f: Awaited<ReturnType<typeof fixture>>, runId: string, words: string) =>
    (await f.tellOwner.run({
      runId,
      toolCallId: "call-tell",
      capabilityRef: "owner.tell",
      arguments: { text: words, push: true, urgency: "normal", reason: "欠着的事能办了" },
    } as never)) as { messageId: string };
  const chooseOption = async (
    f: Awaited<ReturnType<typeof fixture>>,
    messageId: string,
    setId: string,
    optionId: string,
  ) =>
    f.messageOptions.choose({
      ownerId: OWNER_ID,
      agentId: AGENT_ID,
      threadId: await f.mainThread.ensure(),
      messageId,
      setId,
      optionId,
      idempotencyKey: `choose-${optionId}`,
      authentication: {
        subjectId: "owner",
        ownerId: OWNER_ID,
        deviceId: "device-phone",
        authenticatedAt: START,
        authenticationRef: "auth-phone",
        sessionId: "session-phone",
      },
    });
  const statusOf = (f: Awaited<ReturnType<typeof fixture>>, item: string) =>
    f.query<{ status: string }>("SELECT status FROM owed_things WHERE id = ?", item)[0]?.status;

  it("[ADR-0377] records what the owner asked for and an ability was missing for, wakes her once when a new ability appears, asks once and does it after the owner taps", async () => {
    const f = await fixture();
    const main = await f.mainThread.ensure();
    expect(await f.owed.board(main)).toContain("【欠着的事】现在一件也没有");
    const { item, times } = await calendarOwed(f);
    expect(times).toBe(1);
    expect(await f.owed.board(main)).toContain(
      `- ${item}：“把会议记录整理进 Notion”，差：“连上 Notion”，要过 1 次，最近一次 2026-11-25，做到哪了：“会议记录已经整理好，在 meeting.md”`,
    );
    expect(await f.owed.board("thread:subthread:x")).toBeUndefined();
    expect(await f.owed.tick()).toBe(0);
    connectNotion(f, ["create-pages", "bad\nname"]);
    expect(await f.owed.tick()).toBe(1);
    expect(await f.owed.tick()).toBe(0);
    const woken = await wokenRun(f);
    expect(woken.text).toContain("- app:notion：连上的应用 Notion");
    expect(woken.text).toContain("- app:notion/create-pages：Notion 的 create-pages");
    expect(woken.text).not.toContain("bad");
    expect(woken.text).not.toContain("tool:web_search");
    expect(woken.text).not.toContain("这件事来了");
    expect(woken.text).toContain(item);
    await expect(tell(f, woken.runId, "Notion 连上了")).rejects.toMatchObject({
      code: "TELL_OWNER_OWED_NOT_OFFERED",
    });
    const { setId } = await offerOwed(f, woken.runId, [
      { label: "整理进 Notion", owed: { item, because: "app:notion" } },
    ]);
    const { messageId } = await tell(
      f,
      woken.runId,
      "你 11-25 要把会议记录整理进 Notion，现在连上了",
    );
    await f.finish(woken.runId, "问了用户");
    expect(await woken.handled).toMatchObject({ result: "handled" });
    expect(statusOf(f, item)).toBe("asked");
    expect(await f.owed.tick()).toBe(0);
    expect(statusOf(f, item)).toBe("asked");
    expect(await f.owed.board(main)).toContain("已经因为 app:notion 问过用户，在等回话，不追问");
    await chooseOption(f, messageId, setId, "o1");
    expect(statusOf(f, item)).toBe("doing");
    await f.owed.run(owedCall("update", "call-done", { item, status: "done" }));
    expect(statusOf(f, item)).toBe("done");
    expect(await f.owed.board(main)).toContain("【欠着的事】现在一件也没有");
  });

  it("[ADR-0402] brings back what a missing phone kept her from doing once the phone tools are there, and only once", async () => {
    const f = await fixture();
    const said = await ownerSays(f, "sushi", "帮我订鮨みなと，他们只接电话订位");
    const recorded = (await f.owed.run(
      owedCall("record", "call-record", {
        what: "订鮨みなと的位子",
        missing: "能打电话",
        progress: "这家店只接电话订位",
        owner_messages: [said],
      }),
    )) as { value: { recorded: string } };
    expect(await f.owed.tick()).toBe(0);
    const [phoneTools] = builtInAbilitySources({
      tools: async () => [phoneCallPlaceDescriptor(), phoneCallStopDescriptor()],
    } as unknown as Parameters<typeof builtInAbilitySources>[0]);
    if (!phoneTools) throw new Error("NO_TOOL_SOURCE");
    f.abilities.push(...(await phoneTools.read()));
    expect(await f.owed.tick()).toBe(1);
    expect(await f.owed.tick()).toBe(0);
    const woken = await wokenRun(f);
    expect(woken.text).toContain("- tool:phone_call_place：工具 phone_call_place：");
    expect(woken.text).toContain(recorded.value.recorded);
    await offerOwed(f, woken.runId, [
      {
        label: "打电话去订",
        owed: { item: recorded.value.recorded, because: "tool:phone_call_place" },
      },
    ]);
    await tell(f, woken.runId, "鮨みなと只接电话订位，我现在能打电话了，要我打吗？");
    await f.finish(woken.runId, "问了用户");
    expect(await woken.handled).toMatchObject({ result: "handled" });
    expect(statusOf(f, recorded.value.recorded)).toBe("asked");
    expect(await f.owed.tick()).toBe(0);
  });

  it("[ADR-0377] counts each message that asked once, and keeps one thing for the same request", async () => {
    const f = await fixture();
    const { item, said } = await calendarOwed(f);
    const again = await ownerSays(f, "notion-again", "会议记录放 Notion 了吗");
    const recorded = (await f.owed.run(
      owedCall("record", "call-again", {
        item,
        what: "把会议记录整理进 Notion",
        missing: "连上 Notion",
        progress: "两份会议记录都整理好了",
        owner_messages: [again, said],
      }),
    )) as { value: { recorded: string; timesRequested: number } };
    expect(recorded.value).toMatchObject({ recorded: item, timesRequested: 2 });
    expect(f.query("SELECT id FROM owed_things")).toEqual([{ id: item }]);
    expect(await f.owed.board(await f.mainThread.ensure())).toContain("要过 2 次");
  });

  it("REVERSE: [ADR-0377] refuses a record that cites nobody, a made-up message, her own words, or a subthread brief", async () => {
    const f = await fixture();
    const main = await f.mainThread.ensure();
    const said = await ownerSays(f, "real", "订一家寿司店");
    const handle = openQualifiedDatabase(f.file);
    try {
      handle
        .prepare(
          `INSERT INTO thread_messages (id, owner_id, agent_id, thread_id, revision, sequence, role,
             content_ref, classification, committed_at, internal)
           SELECT 'message:hers', owner_id, agent_id, thread_id, 0, 9001, 'agent', content_ref,
             classification, committed_at, 0 FROM thread_messages WHERE id = ?`,
        )
        .run(said);
      handle
        .prepare(
          `INSERT INTO thread_messages (id, owner_id, agent_id, thread_id, revision, sequence, role,
             content_ref, classification, committed_at, internal)
           SELECT 'message:hidden', owner_id, agent_id, thread_id, 0, 9002, 'owner', content_ref,
             classification, committed_at, 1 FROM thread_messages WHERE id = ?`,
        )
        .run(said);
    } finally {
      handle.close();
    }
    const wrong: readonly (readonly string[])[] = [
      [],
      ["message:nope"],
      ["message:hers"],
      ["message:hidden"],
      [said, "message:hers"],
    ];
    for (const owner_messages of wrong)
      await expect(
        f.owed.run(
          owedCall("record", `call-${owner_messages.join("+")}`, {
            what: "订寿司",
            missing: "打电话",
            progress: "查到号码",
            owner_messages,
          }),
        ),
      ).rejects.toBeInstanceOf(OwedInputError);
    expect(f.query("SELECT 1 FROM owed_things")).toEqual([]);
    expect(await f.owed.board(main)).toContain("【欠着的事】现在一件也没有");
  });

  it("REVERSE: [ADR-0377] a thing the owner dropped never wakes her or reaches her again, and dropping needs the owner's own message", async () => {
    const f = await fixture();
    const { item } = await calendarOwed(f);
    await expect(
      f.owed.run(owedCall("update", "call-drop-alone", { item, status: "dropped" })),
    ).rejects.toMatchObject({ code: "OWED_OWNER_MESSAGE_REQUIRED" });
    await expect(
      f.owed.run(owedCall("update", "call-old", { item, status: "outdated" })),
    ).rejects.toMatchObject({ code: "OWED_REASON_REQUIRED" });
    const said = await ownerSays(f, "drop", "Notion 那件不要了");
    await f.owed.run(
      owedCall("update", "call-drop", { item, status: "dropped", owner_message: said }),
    );
    connectNotion(f, ["create-pages"]);
    expect(await f.owed.tick()).toBe(0);
    expect(f.query("SELECT 1 FROM inbox_events")).toEqual([]);
    expect(await f.owed.board(await f.mainThread.ensure())).toContain("【欠着的事】现在一件也没有");
    const back = await ownerSays(f, "back", "Notion 那件还是要");
    await f.owed.run(
      owedCall("update", "call-back", { item, status: "owed", owner_message: back }),
    );
    expect(await f.owed.tick()).toBe(1);
  });

  const agreedCard = async (f: Awaited<ReturnType<typeof fixture>>, status = "approved") => {
    const said = await ownerSays(f, "flights", "查 1 月 3 日东京到札幌的票");
    const handle = openQualifiedDatabase(f.file);
    try {
      handle
        .prepare(
          `INSERT INTO approval_requests (id, owner_id, agent_id, run_id, revision, status, risk,
             intent_ref, semantic_snapshot_hash, requested_at, decided_at)
           SELECT 'approval:away', owner_id, agent_id, run_id, 1, ?, 'low', content_ref, 'hash',
             committed_at, committed_at FROM thread_messages WHERE id = ?`,
        )
        .run(status, said);
    } finally {
      handle.close();
    }
    return said;
  };
  const agreedWait = {
    approvalId: "approval:away",
    ability: "app:notion",
    what: "查 1 月 3 日东京到札幌的票",
    missing: "Mac 连上",
    progress: "网站不让云端浏览器进",
  };
  const later = (f: Awaited<ReturnType<typeof fixture>>, ms: number) => {
    f.clock.value = new Date(Date.parse(f.clock.value) + ms).toISOString();
  };

  it("[ADR-0381] what the owner agreed to on a card starts by itself once the ability is back, and never asks again", async () => {
    const f = await fixture();
    const main = await f.mainThread.ensure();
    const said = await agreedCard(f);
    const started: { approvalId: string; item: string; times: number }[] = [];
    f.owed.attachResume(async (back) => {
      started.push(back);
      return true;
    });
    expect(await f.owed.keep(agreedWait)).toEqual({ resumed: false });
    expect(await f.owed.keep(agreedWait)).toEqual({ resumed: false });
    const [{ id: item } = { id: "" }] = f.query<{ id: string }>("SELECT id FROM owed_things");
    expect(f.query("SELECT message_id FROM owed_requests")).toEqual([{ message_id: said }]);
    expect(await f.owed.board(main)).toContain("不再问用户，也不说正在办");
    expect(await f.owed.tick()).toBe(0);
    expect(started).toEqual([]);
    connectNotion(f);
    expect(await f.owed.tick()).toBe(1);
    expect(started).toEqual([{ approvalId: "approval:away", item, times: 1 }]);
    expect(statusOf(f, item)).toBe("doing");
    expect(await f.owed.board(main)).toContain("用户早就同意，正在接着办");
    expect(await f.owed.tick()).toBe(0);
    expect(f.query("SELECT 1 FROM inbox_events")).toEqual([]);
    await f.owed.again("approval:away");
    expect(statusOf(f, item)).toBe("owed");
    expect(await f.owed.tick()).toBe(0);
    later(f, 60_000 * 2);
    expect(await f.owed.tick()).toBe(1);
    expect(started.at(-1)).toEqual({ approvalId: "approval:away", item, times: 3 });
    await f.owed.run(owedCall("update", "call-done", { item, status: "done" }));
    await f.owed.again("approval:away");
    later(f, 24 * 60 * 60_000);
    expect(await f.owed.tick()).toBe(0);
    expect(statusOf(f, item)).toBe("done");
  });

  it("[ADR-0381] an ability that is already back starts the thing in the same step", async () => {
    const f = await fixture();
    await agreedCard(f);
    connectNotion(f);
    const started: string[] = [];
    f.owed.attachResume(async ({ approvalId }) => {
      started.push(approvalId);
      return true;
    });
    expect(await f.owed.keep(agreedWait)).toEqual({ resumed: true });
    expect(await f.owed.keep(agreedWait)).toEqual({ resumed: false });
    expect(started).toEqual(["approval:away"]);
  });

  it("REVERSE: [ADR-0381] no yes, a dropped thing, a card that is gone, or Himawari putting it back starts nothing", async () => {
    const f = await fixture();
    await agreedCard(f, "denied");
    let known = true;
    let started = 0;
    f.owed.attachResume(async () => {
      started += 1;
      return known;
    });
    await expect(f.owed.keep(agreedWait)).rejects.toMatchObject({ code: "OWED_NOT_AGREED" });
    expect(f.query("SELECT 1 FROM owed_things")).toEqual([]);
    const handle = openQualifiedDatabase(f.file);
    try {
      handle.prepare("UPDATE approval_requests SET status = 'approved'").run();
    } finally {
      handle.close();
    }
    await f.owed.keep(agreedWait);
    const [{ id: item } = { id: "" }] = f.query<{ id: string }>("SELECT id FROM owed_things");
    const drop = await ownerSays(f, "drop-flights", "那张票不查了");
    await f.owed.run(
      owedCall("update", "call-drop", { item, status: "dropped", owner_message: drop }),
    );
    connectNotion(f);
    expect(await f.owed.tick()).toBe(0);
    expect(started).toBe(0);
    const back = await ownerSays(f, "back-flights", "还是查一下");
    await f.owed.run(
      owedCall("update", "call-back", { item, status: "owed", owner_message: back }),
    );
    later(f, 24 * 60 * 60_000);
    await f.owed.tick();
    expect(started).toBe(0);
    known = false;
    const other = openQualifiedDatabase(f.file);
    try {
      other
        .prepare(
          `INSERT INTO approval_requests (id, owner_id, agent_id, run_id, revision, status, risk,
             intent_ref, semantic_snapshot_hash, requested_at, decided_at)
           SELECT 'approval:gone', owner_id, agent_id, run_id, revision, status, risk, intent_ref,
             semantic_snapshot_hash, requested_at, decided_at FROM approval_requests`,
        )
        .run();
    } finally {
      other.close();
    }
    expect(await f.owed.keep({ ...agreedWait, approvalId: "approval:gone" })).toEqual({
      resumed: false,
    });
    expect(started).toBe(1);
    expect(f.query<{ status: string }>("SELECT status FROM owed_things ORDER BY status")).toEqual([
      { status: "outdated" },
      { status: "owed" },
    ]);
  });

  it("REVERSE: [ADR-0381] a thing already agreed to is never offered to the owner as a question", async () => {
    const f = await fixture();
    await agreedCard(f);
    f.owed.attachResume(async () => true);
    await f.owed.keep(agreedWait);
    const [{ id: item } = { id: "" }] = f.query<{ id: string }>("SELECT id FROM owed_things");
    connectNotion(f);
    await expect(
      offerOwed(f, "run:owner-flights", [{ label: "查票", owed: { item, because: "app:notion" } }]),
    ).rejects.toMatchObject({ code: "OWED_NOT_WAITING" });
  });

  const owedEnvelope = {
    schemaVersion: "gateway.v2",
    correlationId: "correlation-owed",
    causationId: null,
    dataClassification: "private",
    risk: "low",
    authorizationRef: null,
    authority: { deploymentId: DEPLOYMENT_ID, authorityEpoch: 1, fencingToken: 1 },
    scope: { ownerId: OWNER_ID, agentId: AGENT_ID },
    actor: { actorType: "owner", actorId: OWNER_ID },
  } as const;
  const owedSnapshot = async (f: Awaited<ReturnType<typeof fixture>>) => {
    const snapshot = gatewayV2MessageSchema.parse(
      await f.owedControl.query({
        ...owedEnvelope,
        kind: "query",
        type: "owed.read",
        messageId: "message-owed-read",
        payload: {},
      } as never),
    );
    if (snapshot.type !== "owed.snapshot") throw new Error("unexpected snapshot");
    return snapshot.payload;
  };
  const owedPage = async (f: Awaited<ReturnType<typeof fixture>>) => (await owedSnapshot(f)).items;
  const owedTap = (
    f: Awaited<ReturnType<typeof fixture>>,
    itemId: string,
    action: "drop" | "restore",
    idempotencyKey = `tap-${action}`,
    ownerId: string = OWNER_ID,
  ) =>
    f.owedControl.execute({
      ...owedEnvelope,
      scope: { ownerId, agentId: AGENT_ID },
      kind: "command",
      type: "owed.change",
      messageId: "message-owed-change",
      idempotencyKey,
      payload: { itemId, action },
    } as never);
  const noticesFor = async (f: Awaited<ReturnType<typeof fixture>>, runId: string) =>
    (
      await f.owedControl.notices({
        ownerId: OWNER_ID,
        agentId: AGENT_ID,
        messages: [{ id: "message-answer", role: "agent", runId }] as never,
      })
    ).get("message-answer");

  it("[ADR-0377] the page lists each owed thing with the owner's own messages and the open question, and answering there starts it", async () => {
    const f = await fixture();
    expect(await owedPage(f)).toEqual([]);
    const { item, said } = await calendarOwed(f);
    f.clock.value = "2026-11-25T01:00:00.000Z";
    const again = await ownerSays(f, "again", "会议记录整理进 Notion 了吗");
    await f.owed.run(
      owedCall("record", "call-again", {
        what: "把会议记录整理进 Notion",
        missing: "连上 Notion",
        progress: "会议记录已经整理好，在 meeting.md",
        owner_messages: [again],
        item,
      }),
    );
    const main = await f.mainThread.ensure();
    expect(await owedPage(f)).toMatchObject([
      {
        itemId: item,
        status: "owed",
        what: "把会议记录整理进 Notion",
        missing: "连上 Notion",
        progress: "会议记录已经整理好，在 meeting.md",
        note: null,
        requests: [
          { messageId: said, threadId: main, text: "把会议记录整理进我的 Notion", tapped: false },
          { messageId: again, threadId: main, text: "会议记录整理进 Notion 了吗" },
        ],
        question: null,
      },
    ]);
    connectNotion(f, ["create-pages"]);
    await f.owed.tick();
    const woken = await wokenRun(f);
    const { setId } = await offerOwed(f, woken.runId, [
      { label: "整理进 Notion", owed: { item, because: "app:notion" } },
    ]);
    expect((await owedPage(f))[0]).toMatchObject({ status: "asked", question: null });
    const { messageId } = await tell(f, woken.runId, "Notion 连上了，还要整理吗");
    await f.finish(woken.runId, "问了用户");
    await woken.handled;
    expect((await owedPage(f))[0]).toMatchObject({
      status: "asked",
      question: { threadId: main, messageId, optionId: "o1", options: { setId } },
    });
    await owedTap(f, item, "drop");
    expect((await owedPage(f))[0]).toMatchObject({ status: "dropped", question: null });
    await owedTap(f, item, "restore");
    expect((await owedPage(f))[0]).toMatchObject({
      status: "asked",
      question: { messageId, optionId: "o1" },
    });
    await chooseOption(f, messageId, setId, "o1");
    expect((await owedPage(f))[0]).toMatchObject({ status: "doing", question: null });
    const [{ id: tap } = { id: "" }] = f.query<{ id: string }>(
      "SELECT id FROM thread_messages WHERE id LIKE 'message:option:%'",
    );
    await f.owed.run(
      owedCall("record", "call-tapped", {
        what: "把整理好的记录发到 Slack",
        missing: "连上 Slack",
        progress: "记录已经在 Notion 里",
        owner_messages: [tap],
      }),
    );
    expect(
      (await owedPage(f)).find(({ missing }) => missing === "连上 Slack")?.requests,
    ).toMatchObject([{ messageId: tap, text: "整理进 Notion", tapped: true }]);
  });

  it("[ADR-0400] what waits for a broken tool is on the same page, and dropping it there stops the wait without touching what is owed", async () => {
    const f = await fixture();
    const { item, said } = await calendarOwed(f);
    expect((await owedSnapshot(f)).waits).toEqual([]);
    const step = {
      runId: "run:owner-said",
      toolCallId: "call-search",
      capabilityRef: "web.search",
      arguments: { query: "今天的新闻" },
    };
    await f.recovery.observe(
      step as never,
      { tool: "web_search", onlyReads: async () => true },
      false,
    );
    const { value } = await f.recovery.run({
      ...step,
      toolCallId: "call-wait",
      capabilityRef: "owner.recovery.wait",
      arguments: {
        tool: "web_search",
        what: "今天的新闻，还没查到",
        useless_after: "2026-11-26T00:00:00+09:00",
        owner_message: said,
      },
    } as never);
    const { waiting } = value as { waiting: string };
    expect(await owedSnapshot(f)).toMatchObject({
      items: [{ itemId: item, status: "owed" }],
      waits: [
        {
          itemId: waiting,
          what: "今天的新闻，还没查到",
          tool: "联网搜索",
          until: "2026-11-25T15:00:00.000Z",
        },
      ],
    });
    await expect(owedTap(f, waiting, "restore")).rejects.toThrow("OWED_ITEM_NOT_FOUND");
    await owedTap(f, waiting, "drop");
    expect(await owedSnapshot(f)).toMatchObject({
      items: [{ itemId: item, status: "owed" }],
      waits: [],
    });
  });

  it("REVERSE: [ADR-0377] a thing dropped on the page leaves her sight and the line under the answer until it is put back, and only the owner can change it", async () => {
    const f = await fixture();
    const { item } = await calendarOwed(f);
    const main = await f.mainThread.ensure();
    expect(await noticesFor(f, "run:owner-said")).toEqual([
      { itemId: item, missing: "连上 Notion" },
    ]);
    expect(await noticesFor(f, "run:another")).toBeUndefined();
    await expect(owedTap(f, item, "drop", "tap-stranger", "owner-stranger")).rejects.toThrow(
      "OWED_OWNER_REQUIRED",
    );
    await expect(owedTap(f, "o-0000000000", "drop")).rejects.toThrow("OWED_ITEM_NOT_FOUND");
    await owedTap(f, item, "drop");
    await owedTap(f, item, "drop");
    expect(f.query("SELECT status FROM owed_changes ORDER BY revision")).toEqual([
      { status: "owed" },
      { status: "dropped" },
    ]);
    expect(await f.owed.board(main)).not.toContain(item);
    expect(await noticesFor(f, "run:owner-said")).toBeUndefined();
    connectNotion(f, ["create-pages"]);
    expect(await f.owed.tick()).toBe(0);
    await owedTap(f, item, "restore");
    expect(await f.owed.board(main)).toContain(item);
    expect(await noticesFor(f, "run:owner-said")).toHaveLength(1);
    expect(await f.owed.tick()).toBe(1);
    await f.owed.run(owedCall("update", "call-finish", { item, status: "done" }));
    await expect(owedTap(f, item, "restore", "tap-late")).rejects.toThrow(
      "OWED_ITEM_NOT_CHANGEABLE",
    );
  });

  it("REVERSE: [ADR-0377] an app that drops and reconnects, or a tool whose description changes, is not a new ability", async () => {
    const f = await fixture();
    connectNotion(f, ["create-pages"]);
    await f.owed.tick();
    await calendarOwed(f);
    const [notion] = f.apps.list.splice(0, 1);
    if (!notion) throw new Error("app missing");
    expect(await f.owed.tick()).toBe(0);
    f.apps.list.push({ ...notion, connectedAt: "2026-11-25T02:00:00.000Z" });
    f.abilities.splice(0, 1, {
      key: "tool:web_search",
      label: "工具 web_search",
      definition: "v2",
    });
    expect(await f.owed.tick()).toBe(0);
    expect(f.query("SELECT 1 FROM inbox_events")).toEqual([]);
  });

  it("[ADR-0377] tools of an app listed later than the app itself do not wake her a second time", async () => {
    const f = await fixture();
    await calendarOwed(f);
    connectNotion(f);
    expect(await f.owed.tick()).toBe(1);
    f.apps.tools.set("notion", ["create-pages"]);
    f.clock.value = "2026-11-25T00:10:00.000Z";
    expect(await f.owed.tick()).toBe(0);
    expect(f.query("SELECT seq FROM abilities WHERE ability_key LIKE 'app:notion%'")).toHaveLength(
      2,
    );
    expect(
      f.query("SELECT DISTINCT seq FROM abilities WHERE ability_key LIKE 'app:notion%'"),
    ).toHaveLength(1);
  });

  it("[ADR-0377] keeps owing a thing she was woken for but never asked about, and asks about it once per ability", async () => {
    const f = await fixture();
    const { item } = await calendarOwed(f);
    connectNotion(f, ["create-pages"]);
    await f.owed.tick();
    const woken = await wokenRun(f);
    await expect(
      offerOwed(f, woken.runId, [{ label: "整理", owed: { item, because: "app:evernote" } }]),
    ).rejects.toMatchObject({ code: "OWED_ABILITY_UNKNOWN" });
    await expect(
      offerOwed(f, woken.runId, [{ label: "整理", owed: { item: "nope", because: "app:notion" } }]),
    ).rejects.toBeInstanceOf(OfferOptionsInputError);
    await offerOwed(f, woken.runId, [{ label: "整理", owed: { item, because: "app:notion" } }]);
    await f.finish(woken.runId, "想想还是没说");
    await woken.handled;
    expect(statusOf(f, item)).toBe("asked");
    expect(await f.owed.tick()).toBe(0);
    expect(statusOf(f, item)).toBe("owed");
    f.abilities.push({ key: "skill:notion-notes", label: "技能 notion-notes", definition: "v1" });
    expect(await f.owed.tick()).toBe(1);
    const second = await wokenRun(f);
    expect(second.text).toContain("skill:notion-notes");
    expect(second.text).not.toContain("- app:notion：");
    const { setId } = await offerOwed(f, second.runId, [
      { label: "整理", owed: { item, because: "app:notion" } },
    ]);
    const { messageId } = await tell(f, second.runId, "现在能整理进 Notion 了");
    await f.finish(second.runId, "问了");
    await second.handled;
    await expect(chooseOption(f, messageId, setId, "dismiss")).rejects.toThrow();
    expect(statusOf(f, item)).toBe("asked");
    const no = await ownerSays(f, "no", "Notion 那件不要了");
    await f.owed.run(owedCall("update", "call-no", { item, status: "dropped", owner_message: no }));
    expect(statusOf(f, item)).toBe("dropped");
    const back = await ownerSays(f, "back", "Notion 那件还是要");
    await f.owed.run(
      owedCall("update", "call-back", { item, status: "owed", owner_message: back }),
    );
    await expect(
      offerOwed(f, "run:owner-back", [{ label: "整理", owed: { item, because: "app:notion" } }]),
    ).rejects.toMatchObject({ code: "OWED_ALREADY_ASKED" });
  });

  it("[ADR-0377] taking back a record, an extra request or a change restores what was there, and refuses once something newer happened", async () => {
    const f = await fixture();
    const { item } = await calendarOwed(f);
    const again = await ownerSays(f, "again", "Notion 呢");
    await f.owed.run(
      owedCall("record", "call-again", {
        item,
        what: "把会议记录整理进 Notion",
        missing: "Notion",
        progress: "两份都好了",
        owner_messages: [again],
      }),
    );
    const takeBack = async (toolCallId: string) => {
      const plan = await f.owed.planUndo("run:owner-said", toolCallId);
      return typeof plan === "string" ? plan : `applied:${await plan.apply("undo:test")}`;
    };
    const asked = await f.owed.board(await f.mainThread.ensure());
    expect(asked).toContain("要过 2 次");
    expect(await takeBack("call-record")).toBe("changed");
    expect(await f.owed.planUndo("run:owner-said", "call-again")).not.toBeTypeOf("string");
    expect(await f.owed.board(await f.mainThread.ensure())).toBe(asked);
    expect(await takeBack("call-again")).toBe("applied:undone");
    expect(await takeBack("call-again")).toBe("undone");
    const board = await f.owed.board(await f.mainThread.ensure());
    expect(board).toContain("差：“连上 Notion”，要过 1 次");
    await f.owed.run(owedCall("update", "call-progress", { item, status: "doing" }));
    expect(await takeBack("call-progress")).toBe("applied:undone");
    expect(statusOf(f, item)).toBe("owed");
    expect(await takeBack("call-nothing")).toBe("gone");
  });

  it("[ADR-0356] what was done shows the owed thing itself, what is missing and what a change turned it from and into, as it stood then", async () => {
    const f = await fixture();
    const { item } = await calendarOwed(f);
    const readers = actionThingReaders({ owed: f.owed });
    const shown = (capabilityRef: string, toolCallId: string) =>
      readers.get(capabilityRef)?.(
        { runId: "run:owner-said", toolCallId, capabilityRef } as never,
        async () => ({}),
      );
    const recorded = await shown(OWED_RECORD_CAPABILITY_REF, "call-record");
    expect(recorded).toMatchObject({
      text: { zh: "把会议记录整理进 Notion" },
      before: null,
      live: null,
      open: null,
    });
    expect(recorded?.facts.map(({ label, value }) => [label.zh, value?.zh])).toEqual([
      ["你说过", "11 月 25 日“把会议记录整理进我的 Notion”"],
      ["没办成是因为", "我还缺一样本事：连上 Notion"],
      ["有了以后", "先来问你还要不要，不会自己动手"],
    ]);
    const page = await new ActionEntryDescriber({
      things: readers,
      output: async () => ({}),
      ask: async () => null,
      source: async () => undefined,
      sourceLabel: () => undefined,
    }).describe(
      {
        id: "owner-scope:call-record",
        runId: "run:owner-said",
        toolCallId: "call-record",
        capabilityRef: OWED_RECORD_CAPABILITY_REF,
        undo: "program",
        title: null,
        preview: null,
        reason: null,
      } as never,
      { undone: false },
    );
    expect([page.name?.zh, page.undoAction?.label.zh]).toEqual(["还没办成，先记着", "不用记着了"]);
    await f.owed.run(
      owedCall("update", "call-late", { item, status: "outdated", note: "会已经开完了" }),
    );
    const late = await shown(OWED_UPDATE_CAPABILITY_REF, "call-late");
    expect(late?.text).toEqual(recorded?.text);
    expect(late?.facts.slice(0, 3).map(({ label, value }) => [label.zh, value?.zh])).toEqual([
      ["原来", "欠着"],
      ["改成", "过时了"],
      ["为什么", "会已经开完了"],
    ]);
    await f.owed.run(
      owedCall("update", "call-reword", { item, status: "owed", what: "只整理周一那份" }),
    );
    expect(await shown(OWED_UPDATE_CAPABILITY_REF, "call-reword")).toMatchObject({
      text: { zh: "只整理周一那份" },
      before: recorded?.text,
    });
    expect(await shown(OWED_UPDATE_CAPABILITY_REF, "call-late")).toEqual(late);
    expect(await shown(OWED_UPDATE_CAPABILITY_REF, "call-nothing")).toBeUndefined();
  });

  const reviewAt = async (
    f: Awaited<ReturnType<typeof fixture>>,
    at: string,
    toolCallId: string,
  ) => {
    await f.reviews.run(call("run:owner", toolCallId, { at, basis: "看一下整体" }));
    f.clock.value = new Date(Date.parse(at)).toISOString();
    expect(await f.reviews.tick()).toBe(1);
    return wokenRun(f);
  };
  const settle = (
    f: Awaited<ReturnType<typeof fixture>>,
    runId: string,
    recorded: readonly string[] = [],
    already: readonly string[] = [],
    kept: readonly string[] = [],
  ) =>
    f.owed.run(
      owedCall(
        "review-done",
        "call-review-done",
        {
          recorded,
          already,
          kept: kept.map((item) => ({ item, why: "用户原话就是要办这件，还差这样本事" })),
          note: "用三种说法查过，没有漏的",
        },
        runId,
      ),
    );

  it("[ADR-0377] the first review after the upgrade goes back over old conversations, later ones only since the last review, with changed abilities listed when something is still owed", async () => {
    const f = await fixture();
    const review = async (at: string, toolCallId: string) => {
      const woken = await reviewAt(f, at, toolCallId);
      await settle(f, woken.runId);
      await f.finish(woken.runId, "看过了");
      await woken.handled;
      return woken.text;
    };
    const first = await review("2026-11-25T09:30:00+09:00", "call-first");
    expect(first).toContain("以前的对话还没有好好过过一遍");
    expect(first).toContain("用 owed_review_done 交代结果");
    expect(first).not.toContain("已经欠着的那几件");
    await calendarOwed(f);
    f.abilities.splice(0, 1, {
      key: "tool:web_search",
      label: "工具 web_search",
      definition: "v2",
    });
    const second = await review("2026-11-25T10:30:00+09:00", "call-second");
    expect(second).toContain("上次回顾（2026-11-25 09:30");
    expect(second).not.toContain("以前的对话还没有好好过过一遍");
    expect(second).toContain("已经欠着的那几件");
    expect(second).toContain("- tool:web_search：工具 web_search");
    const third = await review("2026-11-25T11:30:00+09:00", "call-third");
    expect(third).not.toContain("tool:web_search");
  });

  it("[I-261225-k1df] a review that only says it wrote things down does not count, so the next one goes over the same conversations again", async () => {
    const f = await fixture();
    const said = await reviewAt(f, "2026-11-25T09:30:00+09:00", "call-first");
    await f.finish(said.runId, "我还补记了 5 条欠着的事。");
    await said.handled;
    expect(await f.owed.board(await f.mainThread.ensure())).toContain("【欠着的事】现在一件也没有");
    const next = await reviewAt(f, "2026-11-25T10:30:00+09:00", "call-second");
    expect(next.text).toContain("以前的对话还没有好好过过一遍");
    await settle(f, next.runId);
    await f.finish(next.runId, "看过了");
    await next.handled;
    const later = await reviewAt(f, "2026-11-25T11:30:00+09:00", "call-third");
    expect(later.text).toContain("上次回顾（2026-11-25 10:30");
  });

  it("[I-261225-k1df] a mark left by the release that never checked does not count as having gone over the old conversations", async () => {
    const f = await fixture();
    const handle = openQualifiedDatabase(f.file);
    try {
      handle
        .prepare(
          `INSERT INTO owed_reviews (owner_id, agent_id, reviewed_seq, first_reviewed_at,
             last_reviewed_at) VALUES (?, ?, 1, ?, ?)`,
        )
        .run(OWNER_ID, AGENT_ID, START, START);
    } finally {
      handle.close();
    }
    const said = await ownerSays(f, "call", "帮我打电话订位");
    f.clock.value = "2026-11-25T00:10:00.000Z";
    expect(await f.owed.lookBack()).toBe(true);
    const woken = await wokenRun(f);
    expect(woken.text).toContain("这次只做一件事：补上以前漏记的欠着的事");
    const recorded = (await f.owed.run(
      owedCall(
        "record",
        "call-late",
        {
          what: "打电话给饭店订位",
          missing: "打电话",
          progress: "店和时间都定了",
          owner_messages: [said],
        },
        woken.runId,
      ),
    )) as { value: { recorded: string } };
    await settle(f, woken.runId, [recorded.value.recorded]);
    await f.finish(woken.runId, "补记了 1 件");
    await woken.handled;
    expect(await f.owed.lookBack()).toBe(false);
    const later = await reviewAt(f, "2026-11-25T11:30:00+09:00", "call-later");
    expect(later.text).not.toContain("以前的对话还没有好好过过一遍");
  });

  it("[I-261225-f0qx] [I-261226-55fd] goes back over old conversations again after a pass that took her own words for the record, and shows what is really held", async () => {
    const f = await fixture();
    await ownerSays(f, "before", "帮我打电话订位");
    f.clock.value = "2026-11-25T00:10:00.000Z";
    const { item } = await calendarOwed(f);
    const said = await ownerSays(f, "drop", "Notion 那件不要了");
    await f.owed.run(
      owedCall("update", "call-drop", { item, status: "dropped", owner_message: said }),
    );
    const handle = openQualifiedDatabase(f.file);
    try {
      handle
        .prepare(
          `INSERT INTO owed_reviews (owner_id, agent_id, reviewed_seq, first_reviewed_at,
             last_reviewed_at, settled_by_run) VALUES (?, ?, 1, ?, ?, 'run:took-her-word')`,
        )
        .run(OWNER_ID, AGENT_ID, START, START);
      handle
        .prepare(
          `INSERT INTO inbox_events (id, owner_id, agent_id, source_kind, source_ref,
             source_version, external_content, from_owner, priority, thread_id, summary_ref,
             status, created_at, updated_at)
           SELECT 'inbox:pass-' || value, ?, ?, 'owed_lookback', 'past-conversations', value, 0, 0,
             8, NULL, NULL, 'done', ?, ? FROM json_each('["1", "2"]')`,
        )
        .run(OWNER_ID, AGENT_ID, START, START);
      handle.exec(
        readFileSync(
          new URL(
            "../../packages/persistence-sqlite/src/migrations/20261225081740_owed_review_again.sql",
            import.meta.url,
          ),
          "utf8",
        ),
      );
    } finally {
      handle.close();
    }
    expect(await f.owed.lookBack()).toBe(true);
    const woken = await wokenRun(f);
    expect(woken.text).toContain("清单里却没有的，就是没记成，照漏的补");
    expect(woken.text).toContain("先用 ability_list 看你此刻真有的本事");
    expect(woken.text).toContain("旧对话里的“办不到”只说明当时");
    expect(woken.text).toContain("这几件已经了结，别再记一遍");
    expect(woken.text).toContain(`- ${item}：“把会议记录整理进 Notion”`);
    expect(woken.text).toContain("（用户说不要了）");
    expect(await f.owed.board(await f.mainThread.ensure())).toBe(
      "【欠着的事】现在一件也没有。你以前说过记下了、却没办成也没划掉的，就是没记成，用户再提到就现在记。",
    );
    await expect(settle(f, woken.runId, [], ["o-0123456789"])).rejects.toThrow("OWED_NOT_RECORDED");
    expect(await settle(f, woken.runId, [], [item])).toMatchObject({ value: { settled: true } });
    await f.finish(woken.runId, "没有漏的");
    await woken.handled;
    const later = await reviewAt(f, "2026-11-25T11:30:00+09:00", "call-later");
    expect(later.text).not.toContain("这几件已经了结");
  });

  it("[I-261225-f0qx] what is held is checked once against the owner's own words, showing which were an option she wrote, and leaving one out does not count", async () => {
    const f = await fixture();
    const tap = await ownerSays(f, "tap", "从 App 导出 JSON 发我", "message:option:export");
    const record = async (toolCallId: string, what: string, said: string) =>
      (
        (await f.owed.run(
          owedCall("record", toolCallId, {
            what,
            missing: "读手机 App 内数据",
            progress: "没有入口",
            owner_messages: [said],
          }),
        )) as { value: { recorded: string } }
      ).value.recorded;
    const wrong = await record("call-tapped", "从你的 App 里导出 JSON", tap);
    const typed = await ownerSays(f, "coffee", "帮我下单美式");
    const right = await record("call-typed", "在手机 App 里下单", typed);
    const woken = await reviewAt(f, "2026-11-25T09:30:00+09:00", "call-first");
    expect(woken.text).toContain(
      `- ${wrong}：你记的：“从你的 App 里导出 JSON”，差：“读手机 App 内数据”；原话：2026-11-25 用户点了你给的选项：“从 App 导出 JSON 发我”`,
    );
    expect(woken.text).toContain(`- ${right}：`);
    expect(woken.text).toContain("原话：2026-11-25 用户：“帮我下单美式”");
    await expect(settle(f, woken.runId, [], [wrong, right])).rejects.toThrow("OWED_NOT_CHECKED");
    await expect(settle(f, woken.runId, [], [], [right])).rejects.toThrow("OWED_NOT_CHECKED");
    await f.owed.run(
      owedCall(
        "update",
        "call-wrong",
        { item: wrong, status: "outdated", note: "用户说的是自己导出来发我" },
        woken.runId,
      ),
    );
    expect(await settle(f, woken.runId, [], [], [right])).toMatchObject({
      value: { settled: true },
    });
    await f.finish(woken.runId, "核过了");
    await woken.handled;
    expect([statusOf(f, wrong), statusOf(f, right)]).toEqual(["outdated", "owed"]);
    const next = await reviewAt(f, "2026-11-25T10:30:00+09:00", "call-second");
    expect(next.text).not.toContain("原话：");
    await settle(f, next.runId);
    await f.finish(next.runId, "看过了");
    await next.handled;
  });

  it("REVERSE: [I-261225-f0qx] a thing the owner put back themself is not checked away again", async () => {
    const f = await fixture();
    const { item } = await calendarOwed(f);
    await f.owed.run(
      owedCall("update", "call-away", { item, status: "outdated", note: "以为不用了" }),
    );
    await f.repository.owed().restore({
      ownerId: OWNER_ID,
      agentId: AGENT_ID,
      id: item,
      changeKey: "page:back",
      now: f.clock.value,
    } as never);
    expect(statusOf(f, item)).toBe("owed");
    const woken = await reviewAt(f, "2026-11-25T09:30:00+09:00", "call-first");
    expect(woken.text).not.toContain("原话：");
    expect(await settle(f, woken.runId)).toMatchObject({ value: { settled: true } });
    await f.finish(woken.runId, "看过了");
    await woken.handled;
  });

  it("[I-261225-f0qx] nothing is written down as owed on memory alone: the closest things she can do right now, read live, have to be named", async () => {
    const f = await fixture();
    const said = await ownerSays(f, "calendar", "建一个日程，明天九点考试");
    const calendar = {
      what: "在 iPhone 日历里建一条日程",
      missing: "操作手机日历",
      progress: "11-30 查过，手机没有这一项",
      owner_messages: [said],
    };
    for (const [toolCallId, given, field] of [
      ["call-unnamed", { closest: undefined }, "closest"],
      ["call-empty", { closest: [] }, "closest"],
      ["call-no-reason", { why_not: " " }, "why_not"],
      ["call-not-wanted", { still_wanted: undefined }, "still_wanted"],
    ] as const)
      await expect(
        f.owed.run(owedCall("record", toolCallId, { ...calendar, ...given })),
      ).rejects.toMatchObject({
        code: "OWED_INPUT_INVALID",
        problems: [{ field, problem: "missing" }],
      });
    await expect(
      f.owed.run(
        owedCall("record", "call-made-up", {
          ...calendar,
          closest: ["device:iphone/calendar.create"],
        }),
      ),
    ).rejects.toMatchObject({ code: "OWED_ABILITY_UNKNOWN" });
    expect(f.query("SELECT 1 FROM owed_things")).toEqual([]);
    f.abilities.push(
      {
        key: "device:iphone/calendar.create",
        label: "iphone 上的 calendar.create",
        definition: "v1",
      },
      { key: "command:ffmpeg", label: "电脑里的命令 ffmpeg", definition: "v1" },
      { key: "command:pandoc", label: "电脑里的命令 pandoc", definition: "v1" },
    );
    expect(await f.owed.run(owedCall("list", "call-list", {}))).toEqual({
      value: {
        abilities: [
          "- tool:web_search：工具 web_search",
          "- device:iphone/calendar.create：iphone 上的 calendar.create",
          "- 电脑里的命令：command:ffmpeg、command:pandoc",
        ].join("\n"),
      },
    });
    const kept = await f.owed.run(
      owedCall("record", "call-checked", {
        ...calendar,
        closest: ["device:iphone/calendar.create", "command:ffmpeg"],
      }),
    );
    expect(kept).toMatchObject({ value: { missing: "操作手机日历", timesRequested: 1 } });
  });

  it("REVERSE: [I-261225-k1df] someone who only started talking after things were being kept is not asked to go over old conversations", async () => {
    const f = await fixture();
    expect(await f.owed.tick()).toBe(0);
    f.clock.value = "2026-11-25T00:10:00.000Z";
    await ownerSays(f, "call", "帮我打电话订位");
    expect(await f.owed.lookBack()).toBe(false);
    expect(f.query("SELECT 1 FROM inbox_events WHERE source_kind = 'owed_lookback'")).toHaveLength(
      0,
    );
  });

  it("REVERSE: a review is not settled by things it did not write down, nor by a run nobody asked to look back", async () => {
    const f = await fixture();
    const { item } = await calendarOwed(f);
    await expect(settle(f, "run:owner-said")).rejects.toThrow("OWED_NO_REVIEW_OPEN");
    const woken = await reviewAt(f, "2026-11-25T09:30:00+09:00", "call-first");
    await expect(settle(f, woken.runId, [item])).rejects.toThrow("OWED_NOT_RECORDED");
    await expect(settle(f, woken.runId, ["o-0123456789"], [], [item])).rejects.toThrow(
      "OWED_NOT_RECORDED",
    );
    await expect(
      f.owed.run(
        owedCall(
          "review-done",
          "call-no-note",
          { recorded: [], already: [], kept: [] },
          woken.runId,
        ),
      ),
    ).rejects.toThrow("OWED_INPUT_INVALID");
    await f.finish(woken.runId, "都补好了");
    await woken.handled;
    const next = await reviewAt(f, "2026-11-25T10:30:00+09:00", "call-second");
    expect(next.text).toContain("以前的对话还没有好好过过一遍");
  });

  it("[ADR-0341] asks about a batch whether any one item in it matters, not whether the whole batch is worth a word", async () => {
    const f = await fixture();
    for (let index = 1; index <= 3; index += 1)
      await f.mail(`gmail:ad-${index}`, `发件人 shop${index}@example.com：年末大促`);
    await f.mail("gmail:due", "发件人 school@example.com：报名表今天截止");
    const text = await eventMessage(f);
    expect(text).toContain("这一批里有没有用户该知道、该拿主意、或你能替他办的");
    expect(text).toContain(
      "一件要紧的夹在一堆不要紧的里，也要把它挑出来说；不按整批值不值得打扰来定。",
    );
    expect(text).not.toContain("这件事来了");
    expect(text.match(/【事件 /gu)).toHaveLength(4);
  });

  it("REVERSE: a review on its own carries only its own question, not the outside-event one", async () => {
    const f = await fixture();
    const handle = openQualifiedDatabase(f.file);
    try {
      handle
        .prepare(
          `INSERT INTO main_thread_reviews (id, owner_id, agent_id, due_at, about_ref, basis_ref,
             set_by, status, created_by_run_id, fired_at, created_at, updated_at)
           VALUES ('review:launch:only', ?, ?, ?, NULL, NULL, 'launch', 'active', NULL, NULL, ?, ?)`,
        )
        .run(OWNER_ID, AGENT_ID, f.clock.value, f.clock.value, f.clock.value);
    } finally {
      handle.close();
    }
    expect(await f.reviews.tick()).toBe(1);
    const text = await eventMessage(f);
    expect(text).toContain("回顾功能上线后的第一次回顾");
    expect(text).toContain("用 subthread_open 开到后台办，started_by 填 self");
    expect(text).not.toContain("这件事来了");
    expect(text).not.toContain("这一批事来了");
  });

  const reviewRows = (f: Awaited<ReturnType<typeof fixture>>) =>
    f.query<{ due_at: string; status: string; created_by_run_id: string | null }>(
      "SELECT due_at, status, created_by_run_id FROM main_thread_reviews ORDER BY created_at, rowid",
    );

  const setReview = async (
    f: Awaited<ReturnType<typeof fixture>>,
    toolCallId: string,
    at: string,
    about?: string,
  ) =>
    (
      (await f.reviews.run(
        call(`run:${toolCallId}`, toolCallId, {
          at,
          basis: "晚上 9 点的飞机，出门前看一眼",
          ...(about ? { about } : {}),
        }),
      )) as { value: { review: string } }
    ).value.review;

  it("[I-261224-dl9g] a review due together with the owner's letter runs on its own, and when it ends without setting the next one the reviews still go on", async () => {
    const f = await fixture();
    await setReview(f, "call-flight", "2026-11-25T09:30:00+09:00", "出发准备好了没有");
    f.clock.value = "2026-11-25T00:30:00.000Z";
    expect(await f.reviews.tick()).toBe(1);
    await f.mailArrives("Andy <andy@gmail.com>", "Fwd: card safety", "Look at this for me");
    const messages = [await eventMessage(f), await eventMessage(f)];
    expect(messages.filter((text) => text.includes("来源：你给自己定的回顾到了"))).toHaveLength(1);
    expect(messages.filter((text) => text.includes(INBOX_OWNER_MAIL_PREFACE.text))).toHaveLength(1);
    expect(
      messages.some(
        (text) =>
          text.includes("来源：你给自己定的回顾到了") &&
          text.includes(INBOX_OWNER_MAIL_PREFACE.text),
      ),
    ).toBe(false);
    expect(await f.reviews.tick()).toBe(1);
    const again = await eventMessage(f);
    expect(again).toContain(
      "上一次回顾（定的时间：2026-11-25 09:30（Asia/Tokyo））过去以后没有定下一次",
    );
    expect(again).toContain("不是你定的");
    expect(again).toContain("这次专门看：出发准备好了没有");
    expect(reviewRows(f).map(({ created_by_run_id }) => created_by_run_id)).toEqual([
      "run:call-flight",
      null,
    ]);
  });

  it("[I-261224-dl9g] waits for the review to finish, and when she misses it again keeps to the pace she set herself instead of waking her at once", async () => {
    const f = await fixture();
    await setReview(f, "call-first", "2026-11-25T17:00:00+09:00");
    f.clock.value = "2026-11-25T08:00:00.000Z";
    expect(await f.reviews.tick()).toBe(1);
    expect(await f.reviews.tick()).toBe(0);
    expect(reviewRows(f)).toHaveLength(1);
    await eventMessage(f);
    f.clock.value = "2026-11-25T08:05:00.000Z";
    expect(await f.reviews.tick()).toBe(1);
    await eventMessage(f);
    expect(await f.reviews.tick()).toBe(0);
    expect(await f.reviews.tick()).toBe(0);
    expect(reviewRows(f).map(({ due_at, status }) => [due_at, status])).toEqual([
      ["2026-11-25T08:00:00.000Z", "fired"],
      ["2026-11-25T08:05:00.000Z", "fired"],
      ["2026-11-25T16:05:00.000Z", "active"],
    ]);
    f.clock.value = "2026-11-25T16:05:00.000Z";
    expect(await f.reviews.tick()).toBe(1);
  });

  it("[I-261224-dl9g][reverse] adds nothing when she set the next one, when the owner paused or cancelled the last one, or when there never was one", async () => {
    const f = await fixture();
    expect(await f.reviews.tick()).toBe(0);
    expect(reviewRows(f)).toEqual([]);
    await setReview(f, "call-first", "2026-11-25T09:30:00+09:00");
    f.clock.value = "2026-11-25T00:30:00.000Z";
    expect(await f.reviews.tick()).toBe(1);
    const next = await setReview(f, "call-next", "2026-11-25T18:00:00+09:00");
    await eventMessage(f);
    expect(await f.reviews.tick()).toBe(0);
    expect(reviewRows(f)).toHaveLength(2);
    f.clock.value = "2026-11-25T00:40:00.000Z";
    await f.reviews.change(next, "pause");
    expect(await f.reviews.tick()).toBe(0);
    expect(reviewRows(f)).toHaveLength(2);
    f.clock.value = "2026-11-25T00:50:00.000Z";
    await f.reviews.change(next, "cancel");
    expect(await f.reviews.tick()).toBe(0);
    expect(reviewRows(f).map(({ status }) => status)).toEqual(["fired", "cancelled"]);
  });
});
