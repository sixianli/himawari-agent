import type {
  SubthreadStorePort,
  ThreadCommandService,
  ToolActionRegistry,
} from "@himawari-agent/application";
import {
  stableErrorCode,
  type ThreadSignalHub,
  writeServiceDiagnostic,
} from "@himawari-agent/platform-node";
import type { ContextExternalContent } from "./context-external-content.js";
import type { OwnerScopeAuthorization } from "./owner-scope-authorization.js";
import type { ProductionComputerTools } from "./production-computer-tools.js";
import type { PushPresence } from "./production-push-outbox.js";
import { createRealJobs } from "./production-real-jobs.js";
import { runningRelease } from "./production-release-start.js";
import type { ProductionReminderWriter } from "./production-reminder-writer.js";
import { createSkillTrials, type ProductionSkills } from "./production-skill-composition.js";
import type { ProductionSubthreads } from "./production-subthreads.js";
import { followOwnerTimeZone } from "./production-time-zone-inbox.js";
import type { ProductionToolRecovery } from "./production-tool-recovery.js";
import { ProductionTrials } from "./production-trials.js";
import type { TenantContext, ThreadId } from "./tenant-runtime-parts.js";

export interface TrialsNeeds {
  readonly subthreads: ProductionSubthreads;
  readonly subthreadStore: SubthreadStorePort;
  readonly subthreadCommands: ThreadCommandService;
  readonly threadOfRun: (runId: string) => Promise<ThreadId | null | undefined>;
  readonly externalContent: ContextExternalContent;
  readonly computer: ProductionComputerTools | undefined;
  readonly recovery: ProductionToolRecovery;
  readonly skills: ProductionSkills;
  readonly threadSignals: ThreadSignalHub;
  readonly ownerScope: OwnerScopeAuthorization;
  readonly toolActions: ToolActionRegistry;
  readonly pushPresence: PushPresence;
  readonly reminderWriter: ProductionReminderWriter;
}

export function startTrials(
  tenant: TenantContext,
  {
    subthreads,
    subthreadStore,
    subthreadCommands,
    threadOfRun,
    externalContent,
    computer,
    recovery,
    skills,
    threadSignals,
    ownerScope,
    toolActions,
    pushPresence,
    reminderWriter,
  }: TrialsNeeds,
) {
  const {
    configuration,
    repository,
    payloads,
    protector,
    clock,
    errorOutput,
    parts,
    lifecycle,
    ownerTimeZone,
  } = tenant;
  const trials = new ProductionTrials({
    ownerId: configuration.ownerId,
    agentId: configuration.agentId,
    store: repository.trials(),
    subthreads,
    subthreadStore,
    commands: subthreadCommands,
    threadOf: threadOfRun,
    externalOrigins: async (threadId) =>
      (await externalContent.readThread(threadId)).map(({ origin }) => origin),
    payloads,
    protector,
    clock: { now: () => clock.now() },
    ...(computer?.files ? { files: computer.files.trials } : {}),
    onFailure: (step, error) =>
      writeServiceDiagnostic(errorOutput, {
        component: "agent-service",
        event: "trial.failed",
        step,
        code: stableErrorCode(error),
      }),
  });
  parts.trials = trials;
  lifecycle.register({
    name: "trials",
    stopAccepting: () => trials.stopAccepting(),
    close: () => trials.close(),
  });
  recovery.attachTrials(trials);
  const skillTrials = createSkillTrials({
    configuration,
    repository,
    trials,
    book: skills.book,
    threadOf: threadOfRun,
    onKept: (threadId) => threadSignals.noticesChanged(threadId),
    timeZone: ownerTimeZone,
    ownerScope,
    registry: toolActions,
    payloads,
    protector,
    clock: { now: () => clock.now() },
    diagnostic: (event) =>
      writeServiceDiagnostic(errorOutput, { component: "agent-service", ...event }),
  });
  parts.skillTrials = skillTrials;
  lifecycle.register({
    name: "skill-trials",
    stopAccepting: () => skillTrials.trials.stopAccepting(),
    close: () => skillTrials.trials.close(),
  });
  const realJobs = createRealJobs({
    configuration,
    protector,
    trials,
    checks: skillTrials.checks,
    ownerWatching: () => pushPresence.anyVisible(clock.now()),
    release: () => runningRelease(),
    timeZone: ownerTimeZone,
    clock: { now: () => clock.now() },
    diagnostic: (event) =>
      writeServiceDiagnostic(errorOutput, { component: "agent-service", ...event }),
  });
  lifecycle.register({
    name: "real-jobs",
    stopAccepting: () => realJobs.stopAccepting(),
    close: () => realJobs.close(),
  });
  void followOwnerTimeZone(
    ownerTimeZone,
    [() => reminderWriter.followOwnerTimeZone(), () => subthreads.followOwnerTimeZone()],
    (error) =>
      writeServiceDiagnostic(errorOutput, {
        component: "agent-service",
        event: "owner_time_zone.follow_failed",
        code: stableErrorCode(error),
      }),
  )();
  return { trials, skillTrials, realJobs };
}
