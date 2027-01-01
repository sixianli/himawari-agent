import {
  type AuthorityFence,
  createProactiveSeal,
  type DurableMemoryService,
  type McpMemorySyncStorePort,
  type ProductAuthorityFence,
} from "@himawari-agent/application";
import type { ConversationTurnService, MemoryEpisodeService } from "@himawari-agent/memory-engine";
import {
  type LocalSpeech,
  stableErrorCode,
  writeServiceDiagnostic,
} from "@himawari-agent/platform-node";
import type { ContextExternalContent } from "./context-external-content.js";
import { OwnerAllowances } from "./owner-allowances.js";
import { productionChatAppAdapters } from "./production-chat-app-connections.js";
import type { ProductionHttpCompositionOptions } from "./production-http-composition.js";
import type { InboxRunRegistry } from "./production-inbox-delivery.js";
import type { ProductionMcpAuthorization } from "./production-mcp-authorization.js";
import type { ProductionMcpMemoryWriter } from "./production-mcp-memory-writer.js";
import type { ProductionMcpRead } from "./production-mcp-read.js";
import type { ProductionMemoryClassifier } from "./production-memory-classification.js";
import {
  outsideRunQueryPrefetch,
  type ProductionMemoryComposition,
} from "./production-memory-composition.js";
import type { ProductionImportDuplicateChecker } from "./production-memory-import-duplicates.js";
import type { ProductionOwed } from "./production-owed.js";
import type { ProductionOwnMailSending } from "./production-own-mail-sending.js";
import type { ProductionOwnMailbox } from "./production-own-mailbox.js";
import type { ProductionOwnerSteering } from "./production-owner-steering.js";
import type { ProductionPerceptionInbox } from "./production-perception-inbox.js";
import type { ProductionProjectWork } from "./production-project-work.js";
import type { ProductionRealJobs } from "./production-real-jobs.js";
import type { ProductionReminderInbox } from "./production-reminder-inbox.js";
import type { ProductionReminderWriter } from "./production-reminder-writer.js";
import type { ProductionReviews } from "./production-reviews.js";
import type { createProductionRunComposition } from "./production-run-composition.js";
import type { createProductionRunMemory } from "./production-run-memory.js";
import type { SkillTrialServices } from "./production-skill-composition.js";
import type { ProductionSubthreads } from "./production-subthreads.js";
import type { ProductionToolRecovery } from "./production-tool-recovery.js";
import type { ProductionTrials } from "./production-trials.js";
import type { TenantContext } from "./tenant-runtime-parts.js";

export interface HttpInboxAndMemoryNeeds {
  readonly speech: LocalSpeech;
  readonly ownMailbox: ProductionOwnMailbox | undefined;
  readonly ownMailSending: ProductionOwnMailSending | undefined;
  readonly inboxRuns: InboxRunRegistry;
  readonly inboxSearchTexts: Map<string, string>;
  readonly externalContent: ContextExternalContent;
  readonly subthreads: ProductionSubthreads;
  readonly reminderInbox: ProductionReminderInbox;
  readonly reviews: ProductionReviews;
  readonly owed: ProductionOwed;
  readonly recovery: ProductionToolRecovery;
  readonly trials: ProductionTrials;
  readonly skillTrials: SkillTrialServices;
  readonly realJobs: ProductionRealJobs;
  readonly perceptionInbox: ProductionPerceptionInbox | undefined;
  readonly reminderWriter: ProductionReminderWriter;
  readonly steering: ProductionOwnerSteering;
  readonly projectWork: ProductionProjectWork | undefined;
  readonly runs: ReturnType<typeof createProductionRunComposition>;
  readonly memoryComposition: ProductionMemoryComposition;
  readonly memory: ReturnType<typeof createProductionRunMemory>;
  readonly mcpRead: ProductionMcpRead;
  readonly mcpAuthorization: ProductionMcpAuthorization;
  readonly memoryEpisodes: MemoryEpisodeService;
  readonly durableMemory: DurableMemoryService;
  readonly externalProposals: ProductionMcpMemoryWriter;
  readonly mcpSyncStore: McpMemorySyncStorePort;
  readonly invocationAuthority: () => Readonly<{
    product: ProductAuthorityFence;
    lease: AuthorityFence;
  }>;
  readonly approvalThreadTitle: (threadId: string) => Promise<string | null>;
  readonly memoryClassifier: ProductionMemoryClassifier | undefined;
  readonly conversationTurns: ConversationTurnService | undefined;
  readonly memoryImportDuplicates: ProductionImportDuplicateChecker | undefined;
}

export function httpInboxAndMemoryOptions(
  tenant: TenantContext,
  {
    speech,
    ownMailbox,
    ownMailSending,
    inboxRuns,
    inboxSearchTexts,
    externalContent,
    subthreads,
    reminderInbox,
    reviews,
    owed,
    recovery,
    trials,
    skillTrials,
    realJobs,
    perceptionInbox,
    reminderWriter,
    steering,
    projectWork,
    runs,
    memoryComposition,
    memory,
    mcpRead,
    mcpAuthorization,
    memoryEpisodes,
    durableMemory,
    externalProposals,
    mcpSyncStore,
    invocationAuthority,
    approvalThreadTitle,
    memoryClassifier,
    conversationTurns,
    memoryImportDuplicates,
  }: HttpInboxAndMemoryNeeds,
) {
  const { protector, repository, configuration, ids, errorOutput, clock } = tenant;
  return {
    ...(protector
      ? {
          chatApps: {
            adapters: productionChatAppAdapters(),
            transcribe: (recording) => speech.transcribe(recording),
            seal: createProactiveSeal({
              payloads: repository.payloadStore(configuration.ownerId, configuration.agentId),
              protector,
              ids,
            }),
            onDiagnostic: (event: Record<string, string>) =>
              writeServiceDiagnostic(errorOutput, { component: "agent-service", ...event }),
          },
        }
      : {}),
    ...(ownMailbox && configuration.runPolicy?.mailbox
      ? {
          ownMailbox: {
            mailbox: ownMailbox,
            ...(ownMailSending ? { sending: ownMailSending } : {}),
            incomingTokenSha256: configuration.runPolicy.mailbox.incomingTokenSha256,
          },
        }
      : {}),
    inbox: {
      mainThread: {
        registry: inboxRuns,
        searchTexts: inboxSearchTexts,
        externalContent,
        subthreads,
        ...(reminderInbox ? { reminders: reminderInbox } : {}),
        ...(reviews ? { reviews } : {}),
        owed,
        recovery,
        ...(trials ? { trials } : {}),
        ...(skillTrials ? { skillTrials } : {}),
        ...(realJobs ? { realJobs } : {}),
        ...(perceptionInbox ? { perception: perceptionInbox } : {}),
        timerReminders: {
          writer: reminderWriter,
          read: (id: string) => repository.memoryReminders().read(id),
        },
        steering,
        ...(projectWork
          ? {
              ownerSpokeInLine: (said: Parameters<typeof projectWork.ownerSpoke>[0]) =>
                projectWork.ownerSpoke(said),
            }
          : {}),
        wakeRuns: () => runs?.loop.wakeup(),
      },
      onDiagnostic: (event: Record<string, string>) =>
        writeServiceDiagnostic(errorOutput, { component: "agent-service", ...event }),
    },
    ...(memoryComposition?.queryPrefetch
      ? {
          queryPrefetch: outsideRunQueryPrefetch(
            memoryComposition.queryPrefetch,
            (context, operation) => memory.embedForExternalRead(context, operation),
            () => clock.now(),
            configuration.deadlines.providerRequestMs,
          ),
        }
      : {}),
    ...(mcpRead && mcpAuthorization
      ? {
          mcpRead: {
            read: mcpRead,
            authorization: mcpAuthorization,
            onAuthorizationFailure: (error: unknown) =>
              writeServiceDiagnostic(errorOutput, {
                component: "agent-service",
                event: "mcp-authorization.failed",
                code: stableErrorCode(error),
              }),
          },
        }
      : {}),
    memory: {
      ...(memoryComposition
        ? {
            search: {
              provider: {
                search: (input) =>
                  (memoryComposition as ProductionMemoryComposition).projection.search(input),
              },
              episodes: {
                search: (input) =>
                  memoryEpisodes ? memoryEpisodes.search(input) : Promise.resolve([]),
              },
              embedOutsideRun: (context, operation) =>
                memory.embedForExternalRead(context, operation),
            },
          }
        : {}),
      service: durableMemory,
      externalProposals,
      mcpSync: mcpSyncStore,
      allowances: new OwnerAllowances({
        configuration,
        state: repository,
        store: repository.authorizationStore(),
        authority: () => invocationAuthority().lease,
        clock,
        threadTitle: async (threadId) =>
          approvalThreadTitle ? approvalThreadTitle(threadId) : null,
      }),
      ...(memoryClassifier ? { classifier: memoryClassifier } : {}),
      ...(conversationTurns && memoryClassifier
        ? { mentions: { turns: conversationTurns, model: memoryClassifier.model } }
        : {}),
      ...(memoryImportDuplicates ? { importDuplicates: memoryImportDuplicates } : {}),
    },
  } satisfies Partial<ProductionHttpCompositionOptions>;
}
