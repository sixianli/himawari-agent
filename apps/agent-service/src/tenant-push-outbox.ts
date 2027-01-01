import {
  type AgentId,
  enforceableOwnerRule,
  type OwnerId,
  type ProactiveSealPort,
  type ProactiveStorePort,
  type ProductAuthorityFence,
  unreadablePushRule,
} from "@himawari-agent/application";
import type { SqliteProductStateRepository } from "@himawari-agent/persistence-sqlite";
import { stableErrorCode, writeServiceDiagnostic } from "@himawari-agent/platform-node";
import type { MacPlacement } from "./mac-placement.js";
import type { ProductionApplePush } from "./production-apple-push.js";
import { createProactivePushSource, type ProductionProactive } from "./production-proactive.js";
import { ProductionPushOutbox, type PushPresence } from "./production-push-outbox.js";
import type { ProductionReminderInbox } from "./production-reminder-inbox.js";
import type { TenantContext } from "./tenant-runtime-parts.js";

export interface PushOutboxNeeds {
  readonly macPlacement: MacPlacement;
  readonly messageUrgency: (messageId: string) => Promise<"low" | "normal" | "high" | undefined>;
  readonly pushRepository: SqliteProductStateRepository;
  readonly pushPresence: PushPresence;
  readonly reminderInbox: ProductionReminderInbox;
  readonly readPlain: (ref: string) => Promise<string | undefined>;
  readonly proactive: ProductionProactive | undefined;
  readonly proactiveStore: ProactiveStorePort | undefined;
  readonly proactiveSeal: ProactiveSealPort | undefined;
  readonly proactiveScope: { ownerId: OwnerId; agentId: AgentId };
  readonly authority: ProductAuthorityFence;
  readonly threadTitle: (threadId: string) => Promise<{ title: string | null } | null>;
  readonly applePush: ProductionApplePush | undefined;
}

export function createPushOutbox(
  tenant: TenantContext,
  {
    macPlacement,
    messageUrgency,
    pushRepository,
    pushPresence,
    reminderInbox,
    readPlain,
    proactive,
    proactiveStore,
    proactiveSeal,
    proactiveScope,
    authority,
    threadTitle,
    applePush,
  }: PushOutboxNeeds,
) {
  const { configuration, parts, ownerTimeZone, errorOutput, clock } = tenant;
  return new ProductionPushOutbox({
    placement: macPlacement,
    ownerId: configuration.ownerId,
    agentId: configuration.agentId,
    messageUrgency,
    store: pushRepository.pushOutbox(),
    presence: pushPresence,
    readLocale: async () =>
      (
        await pushRepository.ownerPreferences().read({
          ownerId: configuration.ownerId,
          agentId: configuration.agentId,
        })
      ).locale,
    reminders: pushRepository.memoryReminders(),
    ...(reminderInbox ? { remindersViaInbox: true } : {}),
    memories: pushRepository.productMemoryState(),
    readMemoryText: (record) => readPlain(record.contentRef),
    listApprovals: () =>
      pushRepository
        .authorizationStore()
        .listApprovals(configuration.ownerId, configuration.agentId, {
          status: "pending",
        }),
    readApproval: (approvalRequestId) =>
      pushRepository.authorizationStore().getApproval(approvalRequestId),
    awaitingCount: async () => parts.http?.waiting.count(),
    ...(proactive && proactiveStore && proactiveSeal
      ? {
          proactive: createProactivePushSource({
            scope: proactiveScope,
            store: proactiveStore,
            seal: proactiveSeal,
          }),
        }
      : {}),
    runThread: async (runId) =>
      (
        await pushRepository
          .runLifecycle(configuration.ownerId, configuration.agentId, authority)
          .readRun(
            runId as Parameters<ReturnType<typeof pushRepository.runLifecycle>["readRun"]>[0],
          )
      )?.run.threadId ?? null,
    threadTitle,
    readMessage: async (threadId, messageId) => {
      const [message] = await pushRepository.threadRepository().readCommittedMessagesByIds({
        ownerId: configuration.ownerId,
        agentId: configuration.agentId,
        threadId: threadId as Parameters<
          ReturnType<typeof pushRepository.threadRepository>["read"]
        >[2],
        messageIds: [
          messageId as Parameters<
            ReturnType<typeof pushRepository.threadRepository>["readCommittedMessagesByIds"]
          >[0]["messageIds"][number],
        ],
      });
      return message?.role === "agent"
        ? {
            dataClassification: message.dataClassification,
            ...(message.internal === true ? { internal: true as const } : {}),
            readText: () => readPlain(message.contentRef),
          }
        : undefined;
    },
    ...(applePush ? { companion: applePush } : {}),
    projectOfThread: async (threadId) =>
      (
        await pushRepository.projects().coordinatedBy({
          ownerId: configuration.ownerId,
          agentId: configuration.agentId,
          threadId,
        })
      )?.id ?? null,
    timeZone: ownerTimeZone,
    readPushRules: async () =>
      (
        await pushRepository.ownerRules().list({
          ownerId: configuration.ownerId,
          agentId: configuration.agentId,
          includeRetired: false,
        })
      ).flatMap((row) => {
        if (unreadablePushRule(row)) throw new Error("PUSH_RULE_UNREADABLE");
        const rule = enforceableOwnerRule(row);
        return rule?.gate === "push_delivery" ? [rule] : [];
      }),
    onGateFailure: ({ sourceKey }) =>
      writeServiceDiagnostic(errorOutput, {
        component: "agent-service",
        event: "push-outbox.gate-failed",
        code: "PUSH_RULE_GATE_FAILED",
        sourceKey,
      }),
    now: () => clock.now(),
    onDelivery: (outcome) =>
      writeServiceDiagnostic(errorOutput, {
        component: "agent-service",
        event: "push-outbox.delivery",
        outcome: outcome.kind,
        ...(outcome.code ? { code: outcome.code } : {}),
      }),
    onFailure: (error) =>
      writeServiceDiagnostic(errorOutput, {
        component: "agent-service",
        event: "push-outbox.failed",
        code: stableErrorCode(error),
      }),
  });
}
