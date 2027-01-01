import type {
  RunCoordinator,
  RunDispatchPort,
  RunExecutionInputService,
  RuntimeRequest,
} from "@himawari-agent/application";
import type { BackgroundRoom } from "./production-background-room.js";
import type { ProductionBackgroundRuns } from "./production-background-runs.js";
import { ProductionRunDispatcher } from "./production-run-dispatcher.js";
import { createProductionRunExpiry } from "./production-run-expiry.js";
import { createProductionRunReconciler } from "./production-run-reconciler.js";
import type { RunTimingDiagnostic } from "./production-run-timing.js";
import type { RunContext } from "./run-context.js";

export interface RunDispatcherNeeds {
  readonly failedAnswer: (
    runId: RuntimeRequest["runId"],
    threadId: NonNullable<RuntimeRequest["threadId"]>,
  ) => Promise<string | null>;
  readonly dispatch: RunDispatchPort;
  readonly coordinator: RunCoordinator;
  readonly input: RunExecutionInputService;
  readonly room: BackgroundRoom;
  readonly wakeLoop: () => boolean | undefined;
  readonly background: ProductionBackgroundRuns | undefined;
}

export function createRunDispatcher(
  running: RunContext,
  { failedAnswer, dispatch, coordinator, input, room, wakeLoop, background }: RunDispatcherNeeds,
) {
  const {
    options,
    repository,
    protector,
    clock,
    ids,
    ownerId,
    agentId,
    fence,
    lease,
    authority,
    timings,
    configuration,
  } = running;
  const describeSettledRun = (result: {
    readonly checkpoint: {
      readonly terminalStatus: string | null;
      readonly diagnosticCode: string | null;
    };
  }): RunTimingDiagnostic => ({
    ...(result.checkpoint.terminalStatus
      ? { terminalStatus: result.checkpoint.terminalStatus }
      : {}),
    ...(result.checkpoint.diagnosticCode
      ? { diagnosticCode: result.checkpoint.diagnosticCode }
      : {}),
  });
  const reportTiming = (diagnostic: RunTimingDiagnostic) => options.onRunTiming?.(diagnostic);
  const settledRun = async <
    T extends {
      readonly run: {
        readonly run: { readonly id: RuntimeRequest["runId"]; readonly status: string };
      };
    },
  >(
    runId: string,
    work: Promise<T>,
  ): Promise<T> => {
    const result = await work;
    const status = result.run.run.status;
    if (status === "completed" || status === "failed" || status === "cancelled") {
      options.onRunSettled?.(runId, status);
    }
    if (status === "failed") options.onRunFailed?.(result.run.run.id);
    return result;
  };
  const thenSettleProjects = async <T>(work: Promise<T>): Promise<T> => {
    try {
      return await work;
    } finally {
      options.projects?.runEnded();
    }
  };
  const settleExpired = createProductionRunExpiry({
    repository,
    protector,
    clock,
    ids,
    scope: [ownerId, agentId, fence, lease, options.instanceId],
    executionLeaseDurationMs: 30000,
    failedAnswer,
  });
  const reconcile = createProductionRunReconciler({
    ownerId,
    agentId,
    runs: repository.runLifecycle(ownerId, agentId, fence),
    recovery: repository.runReconciliation(ownerId, agentId, fence, lease, options.instanceId),
    settleExpired: async (candidate) => {
      const settled = await settleExpired(candidate);
      if (settled) options.onRunFailed?.(candidate.runId);
      return settled;
    },
    clock,
    ...(options.onRunAbandoned ? { onAbandoned: options.onRunAbandoned } : {}),
  });
  const dispatcher = new ProductionRunDispatcher({
    authority,
    dispatch,
    coordinator: {
      execute: (input) =>
        timings.attempt(
          input.runId,
          "execute",
          () => thenSettleProjects(settledRun(input.runId, coordinator.execute(input))),
          reportTiming,
          describeSettledRun,
        ),
      recoverCompleted: (input) =>
        timings.attempt(
          input.runId,
          "recover_completed",
          () => thenSettleProjects(coordinator.recoverCompleted(input)),
          reportTiming,
        ),
      interruptExecution: (input) => coordinator.interruptExecution(input),
    },
    input: (candidate) => input.create(candidate),
    reconcile: (input) => thenSettleProjects(reconcile(input)),
    clock,
    executionLeaseDurationMs: 30000,
    room,
    recoveryPageSize: configuration.concurrency.totalRuns,
    onCapacityFreed: wakeLoop,
    instanceId: options.instanceId,
    ...(background ? { background } : {}),
    ...(options.isolateFailure ? { isolateFailure: options.isolateFailure } : {}),
  });
  return dispatcher;
}
