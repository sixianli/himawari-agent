import {
  type AuthorityFence,
  type ProductAuthorityFence,
  RunAccountReader,
  type RunExecutionSourcePort,
  ThreadCommandService,
  type VaultService,
} from "@himawari-agent/application";
import { stableErrorCode, writeServiceDiagnostic } from "@himawari-agent/platform-node";
import type { ContextExternalContent } from "./context-external-content.js";
import type { LiveCalls } from "./live-calls.js";
import type { ProductionComputerTools } from "./production-computer-tools.js";
import type { InboxRunRegistry } from "./production-inbox-delivery.js";
import { ProductionMissedRecords } from "./production-missed-records.js";
import type { ProductionOwed } from "./production-owed.js";
import { ownerWordsDependencies, readRunRequest } from "./production-owner-intent.js";
import { ProductionPasswordAsks } from "./production-password-asks.js";
import { ProductionProposals } from "./production-proposals.js";
import type { ProductionQuietHours } from "./production-quiet-hours.js";
import { configuredWorkspaceGrant } from "./production-run-policy.js";
import {
  ProductionSettingsTools,
  scopedSettingsChangeRecords,
} from "./production-settings-tools.js";
import type { ProductionSkills } from "./production-skill-composition.js";
import { ProductionTellOwner } from "./production-tell-owner.js";
import { ProductionThreadTasks } from "./production-thread-tasks.js";
import { ProductionUntoldResults } from "./production-untold-results.js";
import { createOwnerSteering } from "./tenant-owner-steering.js";
import { startReviews } from "./tenant-reviews.js";
import type { ThreadId } from "./tenant-runtime-parts.js";
import { builtPart, type TenantContext } from "./tenant-runtime-parts.js";

export interface ReviewsAndMessagesNeeds {
  readonly computer: ProductionComputerTools | undefined;
  readonly vault: VaultService;
  readonly mainThreadOf: { read: () => Promise<ThreadId | undefined> };
  readonly quietHours: ProductionQuietHours;
  readonly owed: ProductionOwed;
  readonly inboxRuns: InboxRunRegistry;
  readonly invocationAuthority: () => Readonly<{
    product: ProductAuthorityFence;
    lease: AuthorityFence;
  }>;
  readonly mainMessageExists: (threadId: string, messageId: string) => Promise<boolean>;
  readonly runSources: RunExecutionSourcePort;
  readonly skills: ProductionSkills;
  readonly liveCalls: LiveCalls;
  readonly externalContent: ContextExternalContent;
}

export function startReviewsAndMessages(
  tenant: TenantContext,
  {
    computer,
    vault,
    mainThreadOf,
    quietHours,
    owed,
    inboxRuns,
    invocationAuthority,
    mainMessageExists,
    runSources,
    skills,
    liveCalls,
    externalContent,
  }: ReviewsAndMessagesNeeds,
) {
  const {
    configuration,
    repository,
    clock,
    payloads,
    protector,
    ownerTimeZone,
    errorOutput,
    authorityLifecycle,
    parts,
  } = tenant;
  const passwordAsks = new ProductionPasswordAsks({
    ownerId: configuration.ownerId,
    store: {
      getApproval: (id) => repository.authorizationStore().getApproval(id),
    },
    ...(computer ? { computer } : {}),
    vault: {
      scope: { ownerId: configuration.ownerId, agentId: configuration.agentId },
      service: vault,
    },
    grant: configuredWorkspaceGrant(configuration, repository, clock),
    locale: async () =>
      (
        await repository
          .ownerPreferences()
          .read({ ownerId: configuration.ownerId, agentId: configuration.agentId })
      ).locale ?? "zh-CN",
    now: () => Date.parse(clock.now()),
  });
  const reviews = startReviews(tenant, { mainThreadOf, quietHours, owed });
  const missedRecords = new ProductionMissedRecords({
    ownerId: configuration.ownerId,
    agentId: configuration.agentId,
    store: {
      create: (input) => repository.missedRecords().create(input),
      latest: (input) => repository.missedRecords().latest(input),
    },
    mainThread: mainThreadOf,
    threads: repository.threadRepository(),
    memories: {
      byNumber: (input) => repository.productMemoryState().byNumber(input),
    },
    payloads,
    protector,
    clock: { now: () => clock.now() },
    timeZone: ownerTimeZone,
  });
  const tellOwner = new ProductionTellOwner({
    ownerId: configuration.ownerId,
    agentId: configuration.agentId,
    registry: inboxRuns,
    commands: new ThreadCommandService({
      repository: repository.threadRepository(),
      clock: { now: () => clock.now() },
      authority: () => authorityLifecycle.authorityFence(),
    }),
    ledger: repository.decisionLedger(),
    proposals: new ProductionProposals({
      timeZone: ownerTimeZone,
      ownerId: configuration.ownerId,
      agentId: configuration.agentId,
      state: repository,
      authority: () => invocationAuthority().lease,
      clock: { now: () => clock.now() },
    }),
    push: { enqueue: (input) => repository.pushOutbox().enqueue(input) },
    urgency: {
      recordUrgency: (input) => repository.inbox().recordUrgency(input),
    },
    payloads,
    protector,
    clock: { now: () => clock.now() },
    owed,
    messageExists: mainMessageExists,
    answersInChatApp: async (runId) =>
      (await repository.chatApps().appOfRun({
        ownerId: configuration.ownerId,
        agentId: configuration.agentId,
        runId,
      })) !== null,
  });
  const subthreadStore = repository.subthreads();
  const threadTasks: ProductionThreadTasks = new ProductionThreadTasks({
    ownerId: configuration.ownerId,
    agentId: configuration.agentId,
    store: subthreadStore,
    payloads,
    protector,
    clock: { now: () => clock.now() },
    conversation: async (runId) => builtPart(parts, "subthreads").conversation(runId),
  });
  const settingsTools = new ProductionSettingsTools({
    gateway: () => parts.http?.ownerSettings,
    records: scopedSettingsChangeRecords({
      ownerId: configuration.ownerId,
      agentId: configuration.agentId,
      state: repository,
      authority: () => invocationAuthority().lease,
      now: () => clock.now(),
    }),
  });
  const accounts = new RunAccountReader({
    ownerId: configuration.ownerId,
    agentId: configuration.agentId,
    trace: repository.traceStore(),
    payloads,
    protector,
  });
  const askedOfRun = ownerWordsDependencies({
    configuration,
    threads: repository.threadRepository(),
    payloads,
    protector,
  });
  const untoldResults = new ProductionUntoldResults({
    runs: runSources,
    account: (runId) => accounts.read(runId),
    asked: (run) => readRunRequest(askedOfRun, run),
    onFailure: (runId, error) =>
      writeServiceDiagnostic(errorOutput, {
        component: "agent-service",
        event: "untold_results.failed",
        runId,
        code: stableErrorCode(error),
      }),
  });
  const { steering, heardWithinMs } = createOwnerSteering(tenant, {
    skills,
    liveCalls,
    externalContent,
  });
  const subthreadCommands = new ThreadCommandService({
    repository: repository.threadRepository(),
    clock: { now: () => clock.now() },
    authority: () => authorityLifecycle.authorityFence(),
    ownerInbox: { queued: () => undefined },
  });
  const threadOfRun = async (runId: string) => (await runSources.read(runId as never))?.threadId;
  return {
    accounts,
    subthreadCommands,
    subthreadStore,
    threadTasks,
    steering,
    heardWithinMs,
    threadOfRun,
    tellOwner,
    reviews,
    missedRecords,
    passwordAsks,
    settingsTools,
    untoldResults,
  };
}
