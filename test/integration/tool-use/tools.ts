import { createHash } from "node:crypto";
import { readdir, readFile, rm } from "node:fs/promises";
import path from "node:path";
import {
  DurableMemoryService,
  fixedTimeZone,
  type GovernedActionIntent,
  type GovernedApprovalRequest,
  type HostDirectoryGrant,
  PERCEPTION_CONFIGURATION_DEFAULTS,
  type ProactiveMail,
  type ProactiveMailOutgoing,
  type RuntimeToolDescriptor,
  type RuntimeToolExecutionResult,
  type RuntimeToolInvocation,
  type RuntimeToolPort,
  resolveHostFileReadPath,
} from "@himawari-agent/application";
import { createThreadId, storedClassification } from "@himawari-agent/domain";
import { ConversationTurnService, HybridMemoryProvider } from "@himawari-agent/memory-engine";
import { openQualifiedDatabase } from "@himawari-agent/persistence-sqlite";
import { createReferenceAdapterSet } from "@himawari-agent/testing";
import { ContextExternalContent } from "../../../apps/agent-service/src/context-external-content.js";
import { OwnerScopeAuthorization } from "../../../apps/agent-service/src/owner-scope-authorization.js";
import { ProductionAppTools } from "../../../apps/agent-service/src/production-app-tools.js";
import { ProductionChatDays } from "../../../apps/agent-service/src/production-chat-days.js";
import { ProductionChatDeletionOffer } from "../../../apps/agent-service/src/production-chat-deletion-offer.js";
import {
  DEFAULT_TOOL_RESULT_SHARE,
  ProductionConversationTools,
  toolResultCharacters,
} from "../../../apps/agent-service/src/production-conversation-tools.js";
import { productionMailAttachmentFiles } from "../../../apps/agent-service/src/production-mail-attachments.js";
import {
  type MailThreadReader,
  ProductionMailRead,
} from "../../../apps/agent-service/src/production-mail-read.js";
import {
  MAIL_SEND_CAPABILITY_REF,
  ProductionMailSend,
} from "../../../apps/agent-service/src/production-mail-send.js";
import { ProductionMemoryOpen } from "../../../apps/agent-service/src/production-memory-open.js";
import { ProductionMemoryRecall } from "../../../apps/agent-service/src/production-memory-recall.js";
import {
  ProductionMemoryWriter,
  ProductionMemoryWriteTools,
} from "../../../apps/agent-service/src/production-memory-write.js";
import {
  ProductionOwnerRuleTools,
  ProductionOwnerRuleWriter,
} from "../../../apps/agent-service/src/production-owner-rules.js";
import { ProductionPerceptionTools } from "../../../apps/agent-service/src/production-perception-tools.js";
import {
  type ListedReminder,
  ProductionReminderTools,
  ProductionReminderWriter,
} from "../../../apps/agent-service/src/production-reminder-writer.js";
import { ProductionRuntimeTools } from "../../../apps/agent-service/src/production-runtime-tools.js";
import { ProductionThreadArtifacts } from "../../../apps/agent-service/src/production-thread-artifacts.js";
import { productionToolActionRegistry } from "../../../apps/agent-service/src/production-tool-actions.js";
import { ProductionVaultTools } from "../../../apps/agent-service/src/production-vault-tools.js";
import { runtimeToolFixture } from "../../../apps/agent-service/test/runtime-tools.fixture.js";
import {
  AGENT_ID,
  OWNER_ID,
  openRepository,
  RUN_ID,
  SERVICE_AUTHORITY,
} from "../../fixtures/sqlite-capability-invocation-fixture.js";
import type { CaseMemory } from "../answer-eval/cases.ts";
import {
  applyCaseMemories,
  caseMemoryRef,
  insertCaseMemoryGeneration,
  TermHashEmbedder,
} from "../answer-eval/context.ts";
import type { TranscriptStep } from "../answer-eval/graders.ts";
import type { FixtureRuntimeTools, liveConfiguration } from "../answer-eval/live-harness.ts";
import type { PastRound } from "./questions.ts";

export { RUN_ID as TOOL_USE_RUN_ID };

export const UNWIRED_TOOL_ERROR = "TOOL_USE_NOT_WIRED";

const SOURCE_THREAD = createThreadId("thread-capability-invocation");
const WEB_TOOLS = new Set(["web_search", "web_fetch", "browser"]);
const CONTEXT_WINDOW = 1_000_000;
const OWNER_MESSAGE_REF = "payload-tool-use-owner-message";
const MEMORY_WRITE_LIMITS = { maximumCharacters: 300, maximumWritesPerRun: 50 };

export interface ConversationFile {
  readonly path: string;
  readonly content: string;
  readonly mediaType?: string;
}

export interface SeedReminder {
  readonly text: string;
  readonly due: string;
}

export interface ToolUseWorld {
  readonly tools: RuntimeToolPort;
  readonly sentMail: readonly ProactiveMailOutgoing[];
  readonly unwiredCalls: readonly string[];
  reminders(): Promise<readonly ListedReminder[]>;
  mailApprovals(): Promise<readonly ProactiveMailOutgoing[]>;
  close(): Promise<void>;
}

function mailMatches(mail: ProactiveMail, query: string): boolean {
  const fields = {
    from: `${mail.from} ${mail.fromAddress}`,
    subject: mail.subject,
    any: `${mail.from} ${mail.fromAddress} ${mail.subject} ${mail.snippet} ${mail.body ?? ""}`,
    receivedAt: Date.parse(mail.receivedAt),
  };
  return query.split(/\s+OR\s+/u).some((alternative) => allTermsMatch(fields, alternative));
}

function allTermsMatch(
  fields: {
    readonly from: string;
    readonly subject: string;
    readonly any: string;
    readonly receivedAt: number;
  },
  query: string,
): boolean {
  return query
    .replace(/[()]/gu, " ")
    .split(/\s+/u)
    .filter((term) => term.length > 0)
    .every((term) => {
      const [operator, ...rest] = term.split(":");
      const value = rest.join(":").replace(/^"|"$/gu, "").toLowerCase();
      if (operator === "after" && /^\d+$/u.test(value))
        return fields.receivedAt >= Number(value) * 1_000;
      if (operator === "before" && /^\d+$/u.test(value))
        return fields.receivedAt < Number(value) * 1_000;
      if (rest.length > 0 && (operator === "from" || operator === "subject"))
        return fields[operator].toLowerCase().includes(value);
      if (rest.length > 0) return true;
      return fields.any.toLowerCase().includes(term.replace(/^"|"$/gu, "").toLowerCase());
    });
}

export function testMailbox(mails: readonly ProactiveMail[]): MailThreadReader {
  return {
    readMailThread: async (threadId) => {
      const thread = mails.filter((mail) => mail.threadId === threadId);
      return thread.length > 0
        ? { kind: "thread", mails: thread, account: "andy@gmail.com" }
        : { kind: "not_found" };
    },
    searchMail: async (query, limit) => {
      const matched = mails.filter((mail) => mailMatches(mail, query)).slice(0, limit);
      return {
        kind: "found",
        mails: matched,
        mailAccounts: matched.map(() => "andy@gmail.com"),
        searchedAccounts: ["andy@gmail.com"],
        unavailableAccounts: [],
        more: [],
      };
    },
  };
}

function notWired(family: string, calls: string[]) {
  return {
    run: async (invocation: RuntimeToolInvocation) => {
      calls.push(`${family}:${invocation.capabilityRef}`);
      throw new Error(UNWIRED_TOOL_ERROR);
    },
  };
}

const pastMessageId = (index: number, role: "owner" | "agent") => `past-${index + 1}-${role}`;

function insertPastRound(
  database: ReturnType<typeof openQualifiedDatabase>,
  index: number,
  { at }: PastRound,
): void {
  const run = `run-past-${index + 1}`;
  const trigger = `trigger-past-${index + 1}`;
  database
    .prepare(
      `INSERT INTO triggers (id, owner_id, agent_id, thread_id, idempotency_key, source_type,
        source_id, payload_ref, source_proof_ref, occurred_at)
      VALUES (?, ?, ?, ?, ?, 'user_message', ?, ?, 'fixture-proof', ?)`,
    )
    .run(
      trigger,
      OWNER_ID,
      AGENT_ID,
      SOURCE_THREAD,
      trigger,
      trigger,
      pastMessageId(index, "owner"),
      at,
    );
  database
    .prepare(
      `INSERT INTO runs (id, owner_id, agent_id, thread_id, session_id, trigger_id, revision,
        status, created_at, updated_at)
      VALUES (?, ?, ?, ?, 'session-past', ?, 1, 'completed', ?, ?)`,
    )
    .run(run, OWNER_ID, AGENT_ID, SOURCE_THREAD, trigger, at, at);
  for (const [offset, role] of (["owner", "agent"] as const).entries())
    database
      .prepare(
        `INSERT INTO thread_messages (id, owner_id, agent_id, thread_id, revision, sequence, role,
          content_ref, classification, committed_at, run_id, message_status)
        VALUES (?, ?, ?, ?, 0, ?, ?, ?, 'private', ?, ?, 'committed')`,
      )
      .run(
        pastMessageId(index, role),
        OWNER_ID,
        AGENT_ID,
        SOURCE_THREAD,
        index * 2 + 1 + offset,
        role,
        pastMessageId(index, role),
        at,
        run,
      );
}

export async function openToolUseWorld(input: {
  readonly configuration: ReturnType<typeof liveConfiguration>;
  readonly steps: TranscriptStep[];
  readonly fixture: FixtureRuntimeTools;
  readonly now: string;
  readonly timeZone: string;
  readonly mailbox: readonly ProactiveMail[];
  readonly reminders: readonly SeedReminder[];
  readonly ownerMessage: string;
  readonly conversationFiles?: readonly ConversationFile[];
  readonly pastRounds?: readonly PastRound[];
  readonly memories?: readonly CaseMemory[];
  readonly workspaceRoot?: string;
}): Promise<ToolUseWorld> {
  const resource = await openRepository();
  const { repository } = resource;
  const clock = { now: () => input.now };
  const scope = { ownerId: OWNER_ID, agentId: AGENT_ID };
  const protector = createReferenceAdapterSet().payloadProtector;
  const payloads = repository.payloadStore(OWNER_ID, AGENT_ID);
  await payloads.put(
    await protector.protect({
      ...scope,
      ref: OWNER_MESSAGE_REF,
      contentType: "text/plain",
      dataClassification: "private",
      plaintext: new TextEncoder().encode(input.ownerMessage),
      createdAt: input.now,
    }),
  );
  const pastRounds = input.pastRounds ?? [];
  for (const [index, { at, user, assistant }] of pastRounds.entries())
    for (const [role, text] of [
      ["owner", user],
      ["agent", assistant],
    ] as const)
      await payloads.put(
        await protector.protect({
          ...scope,
          ref: pastMessageId(index, role),
          contentType: "text/plain",
          dataClassification: "private",
          plaintext: new TextEncoder().encode(text),
          createdAt: at,
        }),
      );
  const database = openQualifiedDatabase(path.join(resource.stateRoot, "product.sqlite"));
  database
    .prepare(
      `INSERT INTO thread_messages (
        id, owner_id, agent_id, thread_id, revision, sequence, role, content_ref,
        classification, committed_at, run_id, message_status
      ) VALUES ('fixture-source', ?, ?, ?, 0, ?, 'owner', ?, 'private', ?, ?, 'committed')`,
    )
    .run(
      OWNER_ID,
      AGENT_ID,
      SOURCE_THREAD,
      pastRounds.length * 2 + 1,
      OWNER_MESSAGE_REF,
      input.now,
      RUN_ID,
    );
  for (const [index, round] of pastRounds.entries()) insertPastRound(database, index, round);
  database
    .prepare("UPDATE threads SET message_watermark = ? WHERE id = ?")
    .run(pastRounds.length * 2 + 1, SOURCE_THREAD);
  database
    .prepare("UPDATE triggers SET payload_ref = ? WHERE thread_id = ?")
    .run(OWNER_MESSAGE_REF, SOURCE_THREAD);
  if ((input.memories ?? []).length > 0)
    insertCaseMemoryGeneration(database, { ...scope, threadId: SOURCE_THREAD, today: input.now });
  database.close();
  for (const [index, file] of (input.conversationFiles ?? []).entries()) {
    const bytes = new TextEncoder().encode(file.content);
    const mediaType = file.mediaType ?? "application/octet-stream";
    const ref = `payload-conversation-file-${index + 1}`;
    await payloads.put(
      await protector.protect({
        ...scope,
        ref,
        contentType: mediaType,
        dataClassification: "private",
        plaintext: bytes,
        createdAt: input.now,
      }),
    );
    await repository.threadArtifacts().register({
      ...scope,
      artifact: {
        id: `thread-artifact:00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
        threadId: SOURCE_THREAD,
        runId: RUN_ID,
        toolCallId: `call-conversation-file-${index + 1}`,
        source: "upload",
        path: file.path,
        kind: "other",
        mediaType,
        sizeBytes: bytes.byteLength,
        sha256: "a".repeat(64),
        copyRef: ref,
        overlapped: false,
        createdAt: input.now,
      },
    });
  }
  const embedder = new TermHashEmbedder();
  const provider = new HybridMemoryProvider({
    index: repository.memoryIndex(),
    embedder,
    embeddableClassifications: ["public", "private"],
    now: clock.now,
  });
  const readPayload = async (ref: string) => {
    const payload = await payloads.get(ref as never);
    if (!payload) return undefined;
    return {
      text: new TextDecoder().decode(await protector.unprotect({ ...scope, payload })),
      dataClassification: storedClassification(payload.dataClassification),
    };
  };
  let memoryNow = input.now;
  const memory = new DurableMemoryService({
    state: repository.productMemoryState(),
    jobs: repository.memoryProjectionJobs(),
    provider,
    content: { readText: async (ref) => (await readPayload(ref))?.text ?? "" },
    workerId: "tool-use-eval",
    now: () => memoryNow,
  });
  for (const seed of input.memories ?? [])
    await payloads.put(
      await protector.protect({
        ...scope,
        ref: caseMemoryRef(seed),
        contentType: "text/plain",
        dataClassification: "private",
        plaintext: new TextEncoder().encode(seed.text),
        createdAt: seed.recordedAt,
      }),
    );
  await applyCaseMemories({
    memories: input.memories ?? [],
    ...scope,
    threadId: SOURCE_THREAD,
    memory,
    at: (time) => {
      memoryNow = time;
    },
  });
  memoryNow = input.now;
  while ((await memory.runProjectionBatch(100)).length > 0);
  const pageCharacters = toolResultCharacters(CONTEXT_WINDOW, DEFAULT_TOOL_RESULT_SHARE);
  const passThrough = <T>(_invocation: unknown, _slot: string, operation: () => Promise<T>) =>
    operation();
  const turns = new ConversationTurnService({
    store: repository.conversationTurns(),
    threads: repository.threadRepository(),
    readText: async ({ ref }) => (await readPayload(ref))?.text,
    embedder,
    embeddableClassifications: ["public", "private"],
    minimumSimilarity: 0,
    now: clock.now,
    timeZone: fixedTimeZone(input.timeZone),
  });
  if (pastRounds.length > 0) await turns.indexDue({ ...scope, limit: pastRounds.length });
  const writer = new ProductionReminderWriter({
    configuration: scope,
    memory,
    state: repository.productMemoryState(),
    book: repository.memoryBook(),
    reminders: repository.memoryReminders(),
    payloads,
    protector,
    clock,
    timeZone: fixedTimeZone(input.timeZone),
  });
  for (const [index, seed] of input.reminders.entries())
    await writer.create({
      key: `seed-${index}`,
      createdBy: "owner",
      text: seed.text,
      due: seed.due,
      repeat: "none",
      sourceThreadId: SOURCE_THREAD,
    });
  const sentMail: ProactiveMailOutgoing[] = [];
  const unwiredCalls: string[] = [];
  const registry = productionToolActionRegistry();
  const store = repository.authorizationStore();
  let sequence = 0;
  const ids = { next: (prefix: string) => `${prefix}:tool-use:${++sequence}` };
  const source = repository.runExecutionSource(OWNER_ID, AGENT_ID);
  const externalContent = new ContextExternalContent({
    configuration: scope,
    state: repository,
    source,
    authority: () => SERVICE_AUTHORITY.lease,
    clock,
  });
  const ownerScope = new OwnerScopeAuthorization({
    externalContent,
    configuration: scope,
    store,
    audit: repository.auditLedger(),
    state: repository,
    authority: () => SERVICE_AUTHORITY.lease,
    source,
    installedCapabilities: { inspect: async () => undefined },
    registry,
    clock,
    ids,
    intentLifetimeMs: 600_000,
  });
  const ruleWriter = new ProductionOwnerRuleWriter({
    configuration: scope,
    rules: repository.ownerRules(),
    reviews: repository.ruleReviews(),
    memory,
    memories: repository.productMemoryState(),
    book: repository.memoryBook(),
    threads: repository.threadRepository(),
    payloads,
    protector,
    clock,
  });
  const artifacts = input.workspaceRoot
    ? workspaceArtifacts({
        workspaceRoot: input.workspaceRoot,
        store: repository.threadArtifacts(),
        ids,
        now: clock.now,
        saveCopy: async (key, bytes, mediaType) => {
          const ref = `payload-${key.replace(/:/gu, "-")}`;
          await payloads.put(
            await protector.protect({
              ...scope,
              ref,
              contentType: mediaType,
              dataClassification: "private",
              plaintext: bytes,
              createdAt: input.now,
            }),
          );
          return { ref };
        },
      })
    : undefined;
  const policy = input.configuration.runPolicy;
  const production = new ProductionRuntimeTools({
    ...runtimeToolFixture().options,
    timeZone: fixedTimeZone(input.timeZone),
    ownerId: OWNER_ID,
    agentId: AGENT_ID,
    assertRunActive: async () => undefined,
    clock,
    ids,
    ownerScope,
    externalContent,
    toolActions: registry,
    ...(policy.coding ? { coding: policy.coding } : {}),
    ...(policy.publicSearch ? { publicSearch: policy.publicSearch } : {}),
    ...(policy.publicFetch ? { publicFetch: policy.publicFetch } : {}),
    reminders: new ProductionReminderTools({
      writer,
      timeZone: fixedTimeZone(input.timeZone),
      runSources: repository.runExecutionSource(OWNER_ID, AGENT_ID),
    }),
    mailRead: new ProductionMailRead(
      () => testMailbox(input.mailbox),
      fixedTimeZone(input.timeZone),
      async () => undefined,
    ),
    mailSend: new ProductionMailSend(
      () => ({
        async senderAccount() {
          return { kind: "account", email: "andy@gmail.com", isDefault: true };
        },
        async sendMail(mail) {
          sentMail.push(mail);
          return {
            kind: "sent",
            messageId: `sent-${sentMail.length}`,
            threadId: "sent-thread",
            account: "andy@gmail.com",
          };
        },
      }),
      productionMailAttachmentFiles({
        ...scope,
        artifacts: repository.threadArtifacts(),
        payloads,
        protector,
      }),
    ),
    tellOwner: {
      run: async () => ({ status: "delivered" }),
    },
    messageOptions: {
      offer: async () => ({ status: "shown" }),
      recordProposalOutcome: async () => ({ status: "recorded" }),
      offerLaunch: async () => false,
    },
    chatDeletionOffer: new ProductionChatDeletionOffer({
      configuration: scope,
      threads: repository.threadRepository(),
      store: repository.chatDeletions(),
      days: new ProductionChatDays({
        configuration: scope,
        store: repository.chatDeletions(),
        timeZone: fixedTimeZone(input.timeZone),
        clock,
      }),
      buttons: { offerLaunch: async () => true },
      timeZone: fixedTimeZone(input.timeZone),
      clock,
    }),
    memoryRecall: new ProductionMemoryRecall({
      ...scope,
      provider,
      state: repository.productMemoryState(),
      readText: async (record) => (await readPayload(record.contentRef))?.text,
      embedWithin: passThrough,
      now: clock.now,
      timeZone: fixedTimeZone(input.timeZone),
    }),
    memoryWrite: {
      limits: MEMORY_WRITE_LIMITS,
      tools: new ProductionMemoryWriteTools({
        writer: new ProductionMemoryWriter({
          configuration: scope,
          memory,
          state: repository.productMemoryState(),
          book: repository.memoryBook(),
          threads: repository.threadRepository(),
          payloads,
          protector,
          clock,
          limits: MEMORY_WRITE_LIMITS,
          ledger: repository.decisionLedger(),
        }),
        onAudit: () => undefined,
      }),
    },
    conversations: new ProductionConversationTools({
      ...scope,
      turns,
      pageCharacters,
      embedWithin: passThrough,
      timeZone: fixedTimeZone(input.timeZone),
    }),
    memoryOpen: new ProductionMemoryOpen({
      ...scope,
      state: repository.productMemoryState(),
      readText: (ref) => readPayload(ref),
      pageCharacters,
      now: clock.now,
    }),
    subthreads: {
      ...notWired("subthreads", unwiredCalls),
      conversation: async () => ({ kind: "main" as const, threadId: SOURCE_THREAD }),
      canOpenSubthreads: async () => true,
    },
    threadTasks: notWired("threadTasks", unwiredCalls),
    ownerRules: new ProductionOwnerRuleTools(ruleWriter, async () => false),
    perception: new ProductionPerceptionTools({
      scope,
      store: repository.perception(),
      devices: repository.pairedDevices().listDevices,
      readText: async (contentRef) => (await readPayload(contentRef))?.text,
      configuration: () => PERCEPTION_CONFIGURATION_DEFAULTS,
      now: clock.now,
      timeZone: fixedTimeZone(input.timeZone),
    }),
    vault: new ProductionVaultTools({ scope, list: async () => [] }),
    apps: new ProductionAppTools({
      connections: {
        list: async () => [],
        definition: async () => undefined,
        tools: async () => undefined,
        call: async () => undefined,
      },
    }),
    browser: notWired("browser", unwiredCalls),
    settings: notWired("settings", unwiredCalls),
  } as never);
  let descriptors: readonly RuntimeToolDescriptor[] = [];
  const nameOf = (invocation: RuntimeToolInvocation) =>
    descriptors.find(({ capabilityRef }) => capabilityRef === invocation.capabilityRef)?.name ??
    invocation.capabilityRef;
  const local = (invocation: RuntimeToolInvocation) => {
    const descriptor = descriptors.find(
      ({ capabilityRef }) => capabilityRef === invocation.capabilityRef,
    );
    return (
      descriptor !== undefined &&
      (WEB_TOOLS.has(descriptor.name) ||
        ("definition" in descriptor && descriptor.definition === "builtin-coding"))
    );
  };
  const tools: RuntimeToolPort = {
    listAuthorized: async (runId, refs) => {
      descriptors = await production.listAuthorized(runId, refs);
      return descriptors;
    },
    preflight: async (invocation) =>
      local(invocation)
        ? { allowed: true, permissionDecisionRef: "tool-use-local", reasonCode: "tool_use_local" }
        : production.preflight(invocation),
    execute: async (invocation, options) => {
      if (local(invocation)) {
        const name = nameOf(invocation);
        const before = name === "bash" ? await artifacts?.snapshot() : undefined;
        const result = await input.fixture.executeAs(name, invocation, options);
        if (result.outcome === "succeeded")
          await artifacts?.record(invocation, name, before, SOURCE_THREAD);
        return result;
      }
      const result: RuntimeToolExecutionResult = await production.execute(
        invocation.context
          ? { ...invocation, context: { ...invocation.context, threadId: SOURCE_THREAD } }
          : invocation,
        options,
      );
      while ((await memory.runProjectionBatch(10)).length > 0);
      input.steps.push({
        kind: "tool",
        name: nameOf(invocation),
        args: invocation.arguments as Record<string, unknown>,
        isError: result.outcome !== "succeeded",
        output: result.modelContent,
      });
      return result;
    },
  };
  return {
    tools,
    sentMail,
    unwiredCalls,
    reminders: async () => (await writer.list()).reminders,
    mailApprovals: async () =>
      (
        (await store.listApprovals(OWNER_ID, AGENT_ID)) as readonly GovernedApprovalRequest[]
      ).flatMap((approval) => {
        const intent = approval.intentSnapshot as GovernedActionIntent;
        return intent.capabilityRef === MAIL_SEND_CAPABILITY_REF && approval.status === "pending"
          ? [mailOfApproval(approval)]
          : [];
      }),
    close: async () => {
      await repository.close();
      await rm(resource.stateRoot, { recursive: true, force: true });
    },
  };
}

interface WorkspaceArtifacts {
  snapshot(): Promise<ReadonlyMap<string, string>>;
  record(
    invocation: RuntimeToolInvocation,
    tool: string,
    before: ReadonlyMap<string, string> | undefined,
    threadId: string,
  ): Promise<void>;
}

function workspaceArtifacts(input: {
  readonly workspaceRoot: string;
  readonly store: ConstructorParameters<typeof ProductionThreadArtifacts>[0]["store"];
  readonly ids: { next(prefix: string): string };
  readonly now: () => string;
  readonly saveCopy: (
    key: string,
    bytes: Uint8Array,
    mediaType: string,
  ) => Promise<{ readonly ref: string }>;
}): WorkspaceArtifacts {
  const grant: HostDirectoryGrant = {
    id: "grant-tool-use-workspace",
    revision: 1,
    hostId: "host-tool-use",
    canonicalRootId: "root-tool-use-workspace",
    displayPath: input.workspaceRoot,
    operations: [],
    dataClassification: "private",
    disclosure: "model",
    pathPolicy: "same_filesystem_no_links",
    mountPolicy: "fixed_device",
    authorizationRef: "authorization-tool-use-workspace",
    expiresAt: "2999-12-31T23:59:59.999Z",
    revokedAt: null,
  };
  const recorder = new ProductionThreadArtifacts({
    store: input.store,
    files: {
      readFile: async ({ relativePath }) =>
        new Uint8Array(await readFile(path.join(input.workspaceRoot, relativePath))),
      inspectEntry: async () => "file",
    },
    ids: input.ids as never,
    now: input.now,
    warn: () => undefined,
  });
  const snapshot = async () => {
    const found = new Map<string, string>();
    const walk = async (relative: string): Promise<void> => {
      const entries = await readdir(path.join(input.workspaceRoot, relative), {
        withFileTypes: true,
      }).catch(() => []);
      for (const entry of entries) {
        const child = relative ? `${relative}/${entry.name}` : entry.name;
        if (entry.isDirectory()) await walk(child);
        else if (entry.isFile())
          found.set(
            child,
            createHash("sha256")
              .update(await readFile(path.join(input.workspaceRoot, child)))
              .digest("hex"),
          );
      }
    };
    await walk("");
    return found;
  };
  return {
    snapshot,
    record: async (invocation, tool, before, threadId) => {
      const args = invocation.arguments as Record<string, unknown>;
      let paths: string[] = [];
      if ((tool === "write" || tool === "edit") && typeof args["path"] === "string") {
        try {
          paths = [resolveHostFileReadPath(grant, args["path"])];
        } catch {
          paths = [];
        }
      } else if (tool === "bash" && before) {
        const after = await snapshot();
        paths = [...after].filter(([file, sha]) => before.get(file) !== sha).map(([file]) => file);
      }
      if (paths.length === 0) return;
      await recorder.record({
        ownerId: OWNER_ID,
        agentId: AGENT_ID,
        threadId,
        runId: invocation.runId,
        toolCallId: invocation.toolCallId,
        source: tool as "write" | "edit" | "bash",
        grant,
        candidates: paths.map((file) => ({ path: file })),
        overlapped: false,
        saveCopy: input.saveCopy,
      });
    },
  };
}

function mailOfApproval(approval: GovernedApprovalRequest): ProactiveMailOutgoing {
  const intent = approval.intentSnapshot as GovernedActionIntent;
  const recipients = intent.targets
    .filter(({ type }) => type === "mail-recipient")
    .map(({ ref }) => ref);
  return {
    to: recipients,
    cc: [],
    subject: approval.display?.displayTitle ?? "",
    body: approval.display?.bodyPreview ?? "",
    threadId: null,
  };
}
