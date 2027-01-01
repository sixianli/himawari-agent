import type {
  RunAccountReader,
  SubthreadStorePort,
  ThreadCommandService,
  ToolActionRegistry,
} from "@himawari-agent/application";
import { stableErrorCode, writeServiceDiagnostic } from "@himawari-agent/platform-node";
import { UserComputerClient } from "@himawari-agent/runtime-sandbox/computers";
import type { ContextExternalContent } from "./context-external-content.js";
import { ProductionAcceptance } from "./production-acceptance.js";
import { ProjectLineFiles } from "./production-line-files.js";
import type { ProductionMessageOptions } from "./production-message-options.js";
import type { ModelAllowance } from "./production-model-allowance.js";
import type { ProductionOwnerSteering } from "./production-owner-steering.js";
import { ProductionProjectFiles } from "./production-project-files.js";
import { productionProjectGithub } from "./production-project-github.js";
import { ProjectRepository } from "./production-project-repository.js";
import { ProductionProjectWork } from "./production-project-work.js";
import type { PushPresence } from "./production-push-outbox.js";
import { ProductionSubthreads } from "./production-subthreads.js";
import type { ProductionThreadTasks } from "./production-thread-tasks.js";
import type { TenantContext, ThreadId } from "./tenant-runtime-parts.js";

export interface ProjectParts {
  readonly acceptance: ProductionAcceptance;
  readonly computers: UserComputerClient;
  readonly repository: ProjectRepository;
}

export interface ProjectsWorkNeeds {
  readonly accounts: RunAccountReader;
  readonly subthreadCommands: ThreadCommandService;
  readonly subthreadStore: SubthreadStorePort;
  readonly threadTasks: ProductionThreadTasks;
  readonly externalContent: ContextExternalContent;
  readonly steering: ProductionOwnerSteering;
  readonly heardWithinMs: number | undefined;
  readonly threadOfRun: (runId: string) => Promise<ThreadId | null | undefined>;
  readonly toolActions: ToolActionRegistry;
  readonly modelAllowance: ModelAllowance;
  readonly pushPresence: PushPresence;
  readonly messageOptions: ProductionMessageOptions;
}

export async function startProjectsWork(
  tenant: TenantContext,
  {
    accounts,
    subthreadCommands,
    subthreadStore,
    threadTasks,
    externalContent,
    steering,
    heardWithinMs,
    threadOfRun,
    toolActions,
    modelAllowance,
    pushPresence,
    messageOptions,
  }: ProjectsWorkNeeds,
) {
  const {
    configuration,
    clock,
    repository,
    payloads,
    protector,
    errorOutput,
    parts,
    ownerTimeZone,
    lifecycle,
  } = tenant;
  const projectComputers = configuration.runPolicy?.userComputers;
  const projectMachines = projectComputers?.projectModelSocketPath
    ? new UserComputerClient(projectComputers.socketPath)
    : undefined;
  const projectParts = projectMachines
    ? {
        computers: projectMachines,
        repository: new ProjectRepository({
          ownerId: configuration.ownerId,
          computers: projectMachines,
          now: () => clock.now(),
        }),
        acceptance: new ProductionAcceptance({
          ownerId: configuration.ownerId,
          agentId: configuration.agentId,
          store: repository.acceptance(),
          payloads,
          protector,
          clock: { now: () => clock.now() },
        }),
      }
    : undefined;
  const projectFiles = projectParts
    ? new ProductionProjectFiles({
        ownerId: configuration.ownerId,
        agentId: configuration.agentId,
        store: repository.projects(),
        artifacts: repository.threadArtifacts(),
        files: new ProjectLineFiles({
          ownerId: configuration.ownerId,
          computers: projectParts.computers,
          now: () => clock.now(),
          root: "files",
        }),
        payloads,
        protector,
        now: () => clock.now(),
        onFailure: (event, error) =>
          writeServiceDiagnostic(errorOutput, {
            component: "agent-service",
            event: `project-files.${event.toLowerCase()}`,
            code: error instanceof Error ? error.message : "UNKNOWN",
          }),
      })
    : undefined;
  const subthreads: ProductionSubthreads = new ProductionSubthreads({
    account: (runId) => accounts.read(runId as never),
    ownerId: configuration.ownerId,
    agentId: configuration.agentId,
    mainThread: {
      read: () =>
        repository.threadRepository().readMain(configuration.ownerId, configuration.agentId),
    },
    threads: repository.threadRepository(),
    commands: subthreadCommands,
    store: subthreadStore,
    tasks: threadTasks,
    externalContent,
    ownerWords: {
      passOn: (runId, words) => steering.passOn(runId, words),
      ...(heardWithinMs === undefined
        ? {}
        : {
            meantFor: async (runId, words) => {
              const now = clock.now();
              for (const { messageId } of words)
                await repository.threadRepository().decideOwnerWords({
                  ownerId: configuration.ownerId,
                  agentId: configuration.agentId,
                  messageId,
                  jobRunId: runId as never,
                  meant: "this_job",
                  saidAt: now,
                  now,
                });
            },
          }),
      wakeRuns: () => parts.runs?.loop.wakeup(),
    },
    threadOf: threadOfRun,
    ...(projectFiles
      ? { attached: (threadId, runId) => projectFiles.attached(threadId, runId) }
      : {}),
    payloads,
    protector,
    clock: { now: () => clock.now() },
    layers: async () => configuration.runPolicy?.inbox?.subthreadLayers,
    treeBudgetDollars: async () => configuration.runPolicy?.inbox?.subthreadTreeBudgetDollars,
    onOrphans: (threadIds) =>
      writeServiceDiagnostic(errorOutput, {
        component: "agent-service",
        event: "subthread_orphans.stopped",
        code: "SUBTHREAD_ORPHANS",
        count: threadIds.length,
      }),
    approvals: repository.authorizationStore(),
    traces: repository.traceStore(),
    ledger: repository.actionLedger(),
    toolActions,
    ...(configuration.runPolicy?.userComputers?.projectModelSocketPath
      ? { projects: repository.projects() }
      : {}),
    timeZone: ownerTimeZone,
    onTimerFailure: (error) =>
      writeServiceDiagnostic(errorOutput, {
        component: "agent-service",
        event: "subthread_timers.failed",
        code: stableErrorCode(error),
      }),
  });
  parts.subthreads = subthreads;
  lifecycle.register({
    name: "subthread-timers",
    stopAccepting: () => subthreads.stopTimers(),
    close: () => undefined,
  });
  const projectGithub = projectParts
    ? await productionProjectGithub({
        configuration,
        store: repository.projectGithub(),
        payloads,
        protector,
        clock: { now: () => clock.now() },
        onFailure: (code, error) =>
          writeServiceDiagnostic(errorOutput, {
            component: "agent-service",
            event: "project.github_failed",
            code: error === undefined ? code : stableErrorCode(error),
          }),
      })
    : undefined;
  const projectWork = projectParts
    ? new ProductionProjectWork({
        ...(projectGithub ? { github: projectGithub } : {}),
        ownerId: configuration.ownerId,
        agentId: configuration.agentId,
        store: repository.projects(),
        desk: subthreads.projectDesk,
        ...(projectFiles ? { files: projectFiles } : {}),
        acceptance: projectParts.acceptance,
        repository: projectParts.repository,
        ledger: repository.actionLedger(),
        messenger: {
          commands: subthreadCommands,
          push: { enqueue: (input) => repository.pushOutbox().enqueue(input) },
        },
        payloads,
        protector,
        clock: { now: () => clock.now() },
        modelBackAt: () => modelAllowance.backAt(),
        ownerWatching: () => pushPresence.ownerLooking(clock.now()),
        choices: {
          under: (input) => messageOptions.offerUnder(input),
          ofRun: (runId) => messageOptions.labelsOfRun(runId),
        },
        onFailure: (event, error) =>
          writeServiceDiagnostic(errorOutput, {
            component: "agent-service",
            event: `project.${event.toLowerCase()}`,
            code: stableErrorCode(error),
          }),
      })
    : undefined;
  if (projectWork) {
    subthreads.attachProjects(projectWork);
    pushPresence.whenOwnerComes(() => void projectWork.ownerCame());
  }
  return { subthreads, projectGithub, projectParts, projectWork, projectFiles };
}
