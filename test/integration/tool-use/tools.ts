import { rm } from "node:fs/promises";
import path from "node:path";
import {
  DurableMemoryService,
  type GovernedActionIntent,
  type GovernedApprovalRequest,
  type ProactiveMail,
  type ProactiveMailOutgoing,
  type RuntimeToolDescriptor,
  type RuntimeToolExecutionResult,
  type RuntimeToolInvocation,
  type RuntimeToolPort,
} from "@himawari-agent/application";
import { createThreadId } from "@himawari-agent/domain";
import { ConversationTurnService, HybridMemoryProvider } from "@himawari-agent/memory-engine";
import { openQualifiedDatabase } from "@himawari-agent/persistence-sqlite";
import { createReferenceAdapterSet } from "@himawari-agent/testing";
import { ContextExternalContent } from "../../../apps/agent-service/src/context-external-content.js";
import { OwnerScopeAuthorization } from "../../../apps/agent-service/src/owner-scope-authorization.js";
import {
  DEFAULT_TOOL_RESULT_SHARE,
  ProductionConversationTools,
  toolResultCharacters,
} from "../../../apps/agent-service/src/production-conversation-tools.js";
import {
  type MailThreadReader,
  ProductionMailRead,
} from "../../../apps/agent-service/src/production-mail-read.js";
import {
  MAIL_SEND_CAPABILITY_REF,
  ProductionMailSend,
} from "../../../apps/agent-service/src/production-mail-send.js";
import { productionMailAttachmentFiles } from "../../../apps/agent-service/src/production-mail-attachments.js";
import { ProductionMemoryOpen } from "../../../apps/agent-service/src/production-memory-open.js";
import { ProductionMemoryRecall } from "../../../apps/agent-service/src/production-memory-recall.js";
import {
  ProductionMemoryWriter,
  ProductionMemoryWriteTools,
} from "../../../apps/agent-service/src/production-memory-write.js";
import {
  type ListedReminder,
  ProductionReminderTools,
  ProductionReminderWriter,
} from "../../../apps/agent-service/src/production-reminder-writer.js";
import { ProductionRuntimeTools } from "../../../apps/agent-service/src/production-runtime-tools.js";
import { productionToolActionRegistry } from "../../../apps/agent-service/src/production-tool-actions.js";
import { runtimeToolFixture } from "../../../apps/agent-service/test/runtime-tools.fixture.js";
import {
  AGENT_ID,
  OWNER_ID,
  openRepository,
  RUN_ID,
  SERVICE_AUTHORITY,
} from "../../fixtures/sqlite-capability-invocation-fixture.js";
import { TermHashEmbedder } from "../jarvis-test/context.ts";
import type { TranscriptStep } from "../jarvis-test/graders.ts";
import type { FixtureRuntimeTools, liveConfiguration } from "../jarvis-test/live-harness.ts";

export { RUN_ID as TOOL_USE_RUN_ID };

export const UNWIRED_TOOL_ERROR = "TOOL_USE_NOT_WIRED";

const SOURCE_THREAD = createThreadId("thread-capability-invocation");
const WEB_TOOLS = new Set(["web_search", "web_fetch"]);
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
  };
  return query.split(/\s+OR\s+/u).some((alternative) => allTermsMatch(fields, alternative));
}

function allTermsMatch(
  fields: { readonly from: string; readonly subject: string; readonly any: string },
  query: string,
): boolean {
  return query
    .replace(/[()]/gu, " ")
    .split(/\s+/u)
    .filter((term) => term.length > 0)
    .every((term) => {
      const [operator, ...rest] = term.split(":");
      const value = rest.join(":").replace(/^"|"$/gu, "").toLowerCase();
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
    searchMail: async (query, limit) => ({
      kind: "found",
      mails: mails.filter((mail) => mailMatches(mail, query)).slice(0, limit),
      mailAccounts: ["andy@gmail.com"],
      unavailableAccounts: [],
    }),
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
  const database = openQualifiedDatabase(path.join(resource.stateRoot, "product.sqlite"));
  database
    .prepare(
      `INSERT INTO thread_messages (
        id, owner_id, agent_id, thread_id, revision, sequence, role, content_ref,
        classification, committed_at, run_id, message_status
      ) VALUES ('fixture-source', ?, ?, ?, 0, 1, 'owner', ?, 'private', ?, ?, 'committed')`,
    )
    .run(OWNER_ID, AGENT_ID, SOURCE_THREAD, OWNER_MESSAGE_REF, input.now, RUN_ID);
  database.prepare("UPDATE threads SET message_watermark = 1 WHERE id = ?").run(SOURCE_THREAD);
  database
    .prepare("UPDATE triggers SET payload_ref = ? WHERE thread_id = ?")
    .run(OWNER_MESSAGE_REF, SOURCE_THREAD);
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
    timeZone: input.timeZone,
  });
  const readPayload = async (ref: string) => {
    const payload = await payloads.get(ref as never);
    if (!payload) return undefined;
    return {
      text: new TextDecoder().decode(await protector.unprotect({ ...scope, payload })),
      dataClassification: payload.dataClassification,
    };
  };
  const memory = new DurableMemoryService({
    state: repository.productMemoryState(),
    jobs: repository.memoryProjectionJobs(),
    provider,
    content: { readText: async (ref) => (await readPayload(ref))?.text ?? "" },
    workerId: "tool-use-eval",
    now: clock.now,
  });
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
    timeZone: input.timeZone,
  });
  const writer = new ProductionReminderWriter({
    configuration: scope,
    memory,
    state: repository.productMemoryState(),
    book: repository.memoryBook(),
    reminders: repository.memoryReminders(),
    payloads,
    protector,
    clock,
    timeZone: input.timeZone,
  });
  for (const [index, seed] of input.reminders.entries())
    await writer.create({
      key: `seed-${index}`,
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
  const policy = input.configuration.runPolicy;
  const production = new ProductionRuntimeTools({
    ...runtimeToolFixture().options,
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
    reminders: new ProductionReminderTools({ writer, timeZone: input.timeZone }),
    mailRead: new ProductionMailRead(() => testMailbox(input.mailbox)),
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
    memoryRecall: new ProductionMemoryRecall({
      ...scope,
      provider,
      state: repository.productMemoryState(),
      readText: async (record) => (await readPayload(record.contentRef))?.text,
      embedWithin: passThrough,
      now: clock.now,
      timeZone: input.timeZone,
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
      timeZone: input.timeZone,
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
    ownerRules: notWired("ownerRules", unwiredCalls),
    perception: notWired("perception", unwiredCalls),
    vault: notWired("vault", unwiredCalls),
    apps: notWired("apps", unwiredCalls),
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
      if (local(invocation))
        return input.fixture.executeAs(nameOf(invocation), invocation, options);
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
