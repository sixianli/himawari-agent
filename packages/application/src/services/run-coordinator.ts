import type {
  AgentId,
  IdempotencyKey,
  OwnerId,
  RunExecutionLeaseId,
  RunId,
  RunStatus,
  ThreadId,
} from "@himawari-agent/domain";
import {
  createIdempotencyKey,
  highestClassification,
  isDataClassification,
} from "@himawari-agent/domain";
import type {
  AgentRuntimePort,
  AuthorityFence,
  ClockPort,
  PayloadRef,
  RunBackgroundHold,
  RunCheckpoint,
  RunCheckpointStore,
  RunExecutionLeaseClaim,
  RunLifecyclePort,
  RuntimeCancelReason,
  RuntimeEvent,
  RuntimeRequest,
  RuntimeRoundNote,
  StoredRun,
  StoredRunCheckpoint,
  TraceEventId,
  WorkerRunEvent,
  WorkerRunPort,
  WorkerRunRequest,
} from "../ports/index.js";
import {
  ApplicationPortError,
  activeHandoverPause,
  approvalPauseMs,
  PORT_ERROR_CODES,
} from "../ports/index.js";
import type { ContextFormationPort, ContextFormationRequest } from "./context-formation-service.js";
import type { RunEndingWords } from "./run-ending-words.js";
import { type RunRetry, retryAfterFailure } from "./run-retry.js";
import type { SessionTraceRecorder } from "./session-trace-recorder.js";
import { threadCommandFingerprint } from "./thread-command-service.js";

export interface RunTransitionCommand {
  readonly idempotencyKey: IdempotencyKey;
  readonly commandFingerprint: string;
  readonly payloadRef: PayloadRef;
}

export interface RunCoordinatorCommands {
  readonly buildingContext: RunTransitionCommand;
  readonly running: RunTransitionCommand;
  readonly reconcilingExternalResult: RunTransitionCommand;
  readonly completed: RunTransitionCommand;
  readonly failed: RunTransitionCommand;
  readonly cancelled: RunTransitionCommand;
}

export interface WorkerDelegation {
  readonly request: WorkerRunRequest;
  readonly parentTraceEventId?: TraceEventId;
}

export interface ExecuteCoordinatedRunInput {
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly runId: RunId;
  readonly authority: AuthorityFence;
  readonly executionLease: RunExecutionLeaseClaim;
  readonly roundMs?: number;
  readonly context: ContextFormationRequest;
  readonly runtime: Omit<
    RuntimeRequest,
    | "contextEnvelopeRef"
    | "workerResultRefs"
    | "executionLease"
    | "executionDeadlineAt"
    | "stepLimitMs"
  >;
  readonly workers: readonly WorkerDelegation[];
  readonly delegableCapabilityHandleRefs: readonly string[];
  readonly delegableContextRefs: readonly PayloadRef[];
  readonly commands: RunCoordinatorCommands;
}

export interface CoordinatedRunResult {
  readonly run: StoredRun;
  readonly checkpoint: RunCheckpoint;
  readonly workerResultRefs: readonly PayloadRef[];
  readonly resumed: boolean;
  readonly parked?: boolean;
}

export interface CancelCoordinatedRunInput {
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly runId: RunId;
  readonly authority: AuthorityFence;
  readonly command: RunTransitionCommand;
  readonly reasonCode: string;
}

export interface InterruptCoordinatedRunInput {
  readonly runId: RunId;
  readonly executionLeaseId: RunExecutionLeaseId;
  readonly reasonCode: string;
}

export interface ExecutionInterruptionFailure {
  readonly target: "runtime" | "worker" | "resource";
  readonly workerRunId?: string;
  readonly error: unknown;
}

export interface ExecutionInterruptionResult {
  readonly runId: RunId;
  readonly executionLeaseId: RunExecutionLeaseId;
  readonly reasonCode: string;
  readonly runtimeCancellationAttempted: boolean;
  readonly workerRunIds: readonly string[];
  readonly failures: readonly ExecutionInterruptionFailure[];
}

export class RunExecutionInterruptedError extends Error {
  readonly runId: RunId;
  readonly executionLeaseId: RunExecutionLeaseId;
  readonly reasonCode: string;

  constructor(input: InterruptCoordinatedRunInput) {
    super(`Execution attempt for Run ${input.runId} was interrupted: ${input.reasonCode}`);
    this.name = "RunExecutionInterruptedError";
    this.runId = input.runId;
    this.executionLeaseId = input.executionLeaseId;
    this.reasonCode = input.reasonCode;
  }
}

export class RunHandoverPausedError extends Error {
  readonly runId: RunId;
  readonly reasonCode: string;

  constructor(runId: RunId, reasonCode: string) {
    super(`Run ${runId} paused at a step boundary for the next service: ${reasonCode}`);
    this.name = "RunHandoverPausedError";
    this.runId = runId;
    this.reasonCode = reasonCode;
  }
}

export interface FinishedRound {
  readonly runId: RunId;
  readonly threadId: ThreadId | null;
  readonly elapsedMs: number;
}

export interface RunCoordinatorDependencies {
  readonly resources?: {
    stopRun(runId: RunId, reason: "run_finished" | "run_cancelled"): Promise<{ released: boolean }>;
  };
  readonly clock?: ClockPort;
  readonly runs: RunLifecyclePort;
  readonly checkpoints: RunCheckpointStore;
  readonly context: ContextFormationPort;
  readonly runtime: AgentRuntimePort;
  readonly workers?: WorkerRunPort;
  readonly trace: SessionTraceRecorder;
  readonly words?: Pick<RunEndingWords, "stopped" | "failed">;
  readonly nextRound?: (finished: FinishedRound) => Promise<RuntimeRoundNote | undefined>;
  readonly background?: {
    held(runId: RunId): readonly RunBackgroundHold[];
    stop(runId: RunId): Promise<void>;
  };
}

function defaultCheckpoint(): RunCheckpoint {
  return Object.freeze({
    phase: "accepted",
    contextRef: null,
    workerResults: Object.freeze({}),
    runtimeEventCount: 0,
    lastTraceEventId: null,
    terminalStatus: null,
    output: null,
    diagnosticCode: null,
  });
}

function isTerminalStatus(status: RunStatus): boolean {
  return status === "completed" || status === "failed" || status === "cancelled";
}

interface ExecutionAttempt {
  readonly cancellation: AbortController;
  readonly runId: RunId;
  readonly executionLeaseId: RunExecutionLeaseId;
  readonly activeWorkerRunIds: Set<string>;
  activeAt: number;
  stallTimer?: ReturnType<typeof setTimeout>;
  roundTimer?: ReturnType<typeof setInterval>;
  interrupted?: InterruptCoordinatedRunInput;
  interruption?: Promise<void>;
  interruptionResult?: ExecutionInterruptionResult;
  runtimeActive: boolean;
  runtimeCancellationIssued: boolean;
  pausedForHandover: boolean;
  readonly cancelledWorkerRunIds: Set<string>;
}

function executionAuthority(lease: ExecuteCoordinatedRunInput["executionLease"]) {
  return {
    deploymentId: lease.deploymentId,
    authorityEpoch: lease.authorityEpoch,
    fencingToken: lease.fencingToken,
  };
}

function withoutHandoverPause(checkpoint: RunCheckpoint): RunCheckpoint {
  const { handoverPause: _handoverPause, ...rest } = checkpoint;
  return rest;
}

const CLEANUP_WAIT_LIMIT_MS = 30_000;
const LONGEST_ROUND_MS = 86_400_000;

export class RunCoordinator {
  private readonly dependencies: RunCoordinatorDependencies;
  private readonly activeWorkers = new Map<RunId, Set<string>>();
  private readonly cancelledRuns = new Set<RunId>();
  private readonly executionAttempts = new Map<RunId, ExecutionAttempt>();
  private readonly handoverWaiters = new Set<() => void>();

  constructor(dependencies: RunCoordinatorDependencies) {
    this.dependencies = dependencies;
  }

  async execute(input: ExecuteCoordinatedRunInput): Promise<CoordinatedRunResult> {
    if (input.runtime.knownToolResult) throw new Error("KNOWN_RESULT_REQUIRES_RECOVERY_ENTRY");
    return this.executeOwned(input, false);
  }

  async resumeToolResult(input: ExecuteCoordinatedRunInput): Promise<CoordinatedRunResult> {
    const saved = await this.readCheckpoint(input.runId);
    const run = await this.requireRun(input.runId);
    if (
      !input.runtime.knownToolResult ||
      input.runtime.knownToolResult.continuationRef !== input.runtime.continuationRef ||
      run.run.status !== "running" ||
      saved?.checkpoint.phase !== "runtime_running" ||
      saved.checkpoint.diagnosticCode !== "RUNTIME_TOOL_RESULT_UNKNOWN" ||
      saved.checkpoint.terminalStatus !== null ||
      saved.checkpoint.output !== null ||
      saved.checkpoint.contextRef === null
    )
      throw new Error("KNOWN_RESULT_RECOVERY_CHECKPOINT_CHANGED");
    return this.executeOwned(input, true);
  }

  private async executeOwned(
    input: ExecuteCoordinatedRunInput,
    knownResultRecovery: boolean,
  ): Promise<CoordinatedRunResult> {
    this.assertScope(input);
    const attempt = this.beginExecutionAttempt(input);
    try {
      this.startRounds(attempt, input);
      return await this.executeAttempt(input, attempt, knownResultRecovery);
    } finally {
      clearTimeout(attempt.stallTimer);
      clearInterval(attempt.roundTimer);
      if (attempt.interruption) await attempt.interruption;
      this.endExecutionAttempt(attempt);
    }
  }

  private async endApprovalPause(
    input: ExecuteCoordinatedRunInput,
    stored: StoredRunCheckpoint,
    run: StoredRun,
  ): Promise<StoredRunCheckpoint> {
    const suspension = stored.checkpoint.suspension;
    return suspension?.suspendedAt &&
      !suspension.resumedAt &&
      stored.checkpoint.phase === "awaiting_approval" &&
      !isTerminalStatus(run.run.status)
      ? await this.saveCheckpoint(input, stored, {
          ...stored.checkpoint,
          suspension: {
            ...suspension,
            resumedAt: new Date(this.executionNow()).toISOString(),
          },
        })
      : stored;
  }

  async interruptAllExecutions(reasonCode: string): Promise<void> {
    await Promise.all(
      [...this.executionAttempts.values()].map(({ runId, executionLeaseId }) =>
        this.interruptExecution({ runId, executionLeaseId, reasonCode }),
      ),
    );
  }

  async interruptExecution(
    input: InterruptCoordinatedRunInput,
  ): Promise<ExecutionInterruptionResult | undefined> {
    const attempt = this.executionAttempts.get(input.runId);
    if (!attempt || attempt.executionLeaseId !== input.executionLeaseId) return undefined;
    if (attempt.interruption) {
      await attempt.interruption;
      return attempt.interruptionResult;
    }
    attempt.interrupted = Object.freeze({ ...input });
    attempt.cancellation.abort();
    const cancellations: Promise<unknown>[] = [];
    const failures: ExecutionInterruptionFailure[] = [];
    const workerRunIds = [...attempt.activeWorkerRunIds];
    if (attempt.runtimeActive && !attempt.runtimeCancellationIssued) {
      attempt.runtimeCancellationIssued = true;
      cancellations.push(
        this.requestCleanup(() =>
          this.dependencies.runtime.cancel(input.runId, "execution_interrupted"),
        ).catch((error: unknown) => {
          failures.push({ target: "runtime", error });
        }),
      );
    }
    for (const workerRunId of workerRunIds) {
      if (attempt.cancelledWorkerRunIds.has(workerRunId)) continue;
      attempt.cancelledWorkerRunIds.add(workerRunId);
      cancellations.push(
        this.requestCleanup(() =>
          this.requireWorkers().cancel(workerRunId, input.reasonCode),
        ).catch((error: unknown) => {
          failures.push({ target: "worker", workerRunId, error });
        }),
      );
    }
    const resources = this.dependencies.resources;
    if (resources)
      cancellations.push(
        this.requestCleanup(() => resources.stopRun(input.runId, "run_cancelled")).catch(
          (error: unknown) => {
            failures.push({ target: "resource", error });
          },
        ),
      );
    attempt.interruption = Promise.all(cancellations).then(() => {
      attempt.interruptionResult = Object.freeze({
        runId: input.runId,
        executionLeaseId: input.executionLeaseId,
        reasonCode: input.reasonCode,
        runtimeCancellationAttempted: attempt.runtimeCancellationIssued,
        workerRunIds: Object.freeze(workerRunIds),
        failures: Object.freeze([...failures]),
      });
      return undefined;
    });
    await attempt.interruption;
    return attempt.interruptionResult;
  }

  private beginExecutionAttempt(input: ExecuteCoordinatedRunInput): ExecutionAttempt {
    const executionLease = input.executionLease;
    if (this.executionAttempts.has(input.runId)) {
      throw new ApplicationPortError(
        PORT_ERROR_CODES.CONFLICT,
        "An execution attempt is already active for this execution lease",
        { runId: input.runId, executionLeaseId: executionLease.executionLeaseId },
      );
    }
    const attempt: ExecutionAttempt = {
      cancellation: new AbortController(),
      runId: input.runId,
      executionLeaseId: executionLease.executionLeaseId,
      activeWorkerRunIds: new Set(),
      runtimeActive: false,
      runtimeCancellationIssued: false,
      pausedForHandover: false,
      cancelledWorkerRunIds: new Set(),
      activeAt: performance.now(),
    };
    this.executionAttempts.set(input.runId, attempt);
    return attempt;
  }

  private startRounds(attempt: ExecutionAttempt, input: ExecuteCoordinatedRunInput): void {
    const { roundMs } = input;
    if (roundMs === undefined) return;
    if (!Number.isSafeInteger(roundMs) || roundMs < 1 || roundMs > LONGEST_ROUND_MS)
      throw new ApplicationPortError(
        PORT_ERROR_CODES.INVALID_OPERATION,
        "Run round length is invalid",
      );
    const startedAt = attempt.activeAt;
    attempt.roundTimer = setInterval(() => {
      void this.finishRound(attempt, {
        runId: input.runId,
        threadId: input.runtime.threadId,
        elapsedMs: performance.now() - startedAt,
      });
    }, roundMs);
    attempt.roundTimer.unref?.();
    this.watchForStall(attempt, roundMs + CLEANUP_WAIT_LIMIT_MS);
  }

  private async finishRound(attempt: ExecutionAttempt, finished: FinishedRound): Promise<void> {
    const { nextRound, runtime } = this.dependencies;
    const noting = () =>
      attempt.runtimeActive && !attempt.interrupted && !attempt.pausedForHandover;
    if (!nextRound || !runtime.noteRound || !noting()) return;
    try {
      const note = await nextRound(finished);
      if (note && noting()) runtime.noteRound(finished.runId, note);
    } catch {}
  }

  private watchForStall(attempt: ExecutionAttempt, limitMs: number): void {
    const idleMs = Math.min(
      performance.now() - attempt.activeAt,
      this.dependencies.runtime.idleMs?.(attempt.runId) ?? Number.POSITIVE_INFINITY,
    );
    if (idleMs >= limitMs) {
      this.interruptForDeadline(attempt);
      return;
    }
    attempt.stallTimer = setTimeout(
      () => this.watchForStall(attempt, limitMs),
      Math.ceil(limitMs - idleMs),
    );
    attempt.stallTimer.unref?.();
  }

  private stepDeadline(roundMs: number): string {
    return new Date(this.executionNow() + roundMs).toISOString();
  }

  private endExecutionAttempt(attempt: ExecutionAttempt): void {
    if (this.executionAttempts.get(attempt.runId) === attempt)
      this.executionAttempts.delete(attempt.runId);
    this.notifyHandoverWaiters();
  }

  private notifyHandoverWaiters(): void {
    for (const check of [...this.handoverWaiters]) check();
  }

  async pauseAllForHandover(limitMs: number): Promise<{
    readonly paused: number;
    readonly unsettled: number;
  }> {
    this.dependencies.runtime.pauseForHandover?.(limitMs);
    const unsettled = () =>
      [...this.executionAttempts.values()].filter((attempt) => !attempt.pausedForHandover).length;
    if (unsettled() > 0 && limitMs > 0)
      await new Promise<void>((resolve) => {
        const finish = () => {
          clearTimeout(timer);
          this.handoverWaiters.delete(check);
          resolve();
        };
        const check = () => {
          if (unsettled() === 0) finish();
        };
        const timer = setTimeout(finish, limitMs);
        timer.unref?.();
        this.handoverWaiters.add(check);
      });
    return {
      paused: [...this.executionAttempts.values()].filter((attempt) => attempt.pausedForHandover)
        .length,
      unsettled: unsettled(),
    };
  }

  private async waitForInterruption(attempt: ExecutionAttempt): Promise<never> {
    attempt.pausedForHandover = true;
    this.notifyHandoverWaiters();
    const signal = attempt.cancellation.signal;
    if (!signal.aborted)
      await new Promise<void>((resolve) =>
        signal.addEventListener("abort", () => resolve(), { once: true }),
      );
    throw new RunHandoverPausedError(
      attempt.runId,
      attempt.interrupted?.reasonCode ?? "EXECUTION_INTERRUPTED",
    );
  }

  private requireWorkers(): WorkerRunPort {
    if (!this.dependencies.workers)
      throw new ApplicationPortError(
        PORT_ERROR_CODES.INVALID_OPERATION,
        "WORKER_SUBTASK_ADAPTER_UNAVAILABLE",
      );
    return this.dependencies.workers;
  }

  private executionNow(): number {
    const now = this.dependencies.clock ? Date.parse(this.dependencies.clock.now()) : Date.now();
    if (!Number.isFinite(now))
      throw new ApplicationPortError(PORT_ERROR_CODES.INVALID_OPERATION, "Run clock is invalid");
    return now;
  }

  private interruptForDeadline(attempt: ExecutionAttempt): void {
    void this.interruptExecution({
      runId: attempt.runId,
      executionLeaseId: attempt.executionLeaseId,
      reasonCode: "RUN_EXECUTION_DEADLINE_EXCEEDED",
    }).catch(() => undefined);
  }

  private assertExecutionActive(attempt: ExecutionAttempt): void {
    if (attempt.interrupted) throw new RunExecutionInterruptedError(attempt.interrupted);
  }

  private async executeAttempt(
    input: ExecuteCoordinatedRunInput,
    attempt: ExecutionAttempt,
    knownResultRecovery = false,
  ): Promise<CoordinatedRunResult> {
    const initialCheckpoint = await this.readCheckpoint(input.runId);
    this.assertExecutionActive(attempt);
    const resumed = initialCheckpoint !== undefined;
    let storedRun = await this.requireRun(input.runId);
    this.assertExecutionActive(attempt);
    if (
      storedRun.run.ownerId !== input.ownerId ||
      storedRun.run.agentId !== input.agentId ||
      storedRun.run.sessionId !== input.runtime.sessionId ||
      (storedRun.run.threadId ?? null) !== input.runtime.threadId
    )
      throw new ApplicationPortError(
        PORT_ERROR_CODES.NOT_AUTHORITATIVE,
        "Runtime scope does not match the canonical Run",
      );
    let storedCheckpoint = initialCheckpoint
      ? await this.endApprovalPause(input, initialCheckpoint, storedRun)
      : {
          runId: input.runId,
          revision: 0,
          checkpoint: defaultCheckpoint(),
        };

    if (isTerminalStatus(storedRun.run.status)) {
      return this.result(storedRun, storedCheckpoint.checkpoint, resumed);
    }
    const queuedToolBatch = storedCheckpoint.queuedToolBatch;
    const handoverPause = activeHandoverPause(storedCheckpoint.checkpoint);
    const interrupted =
      storedCheckpoint.checkpoint.phase === "runtime_running" &&
      storedCheckpoint.checkpoint.terminalStatus === null &&
      !queuedToolBatch &&
      !handoverPause &&
      !knownResultRecovery;
    const missingOutput =
      storedCheckpoint.checkpoint.terminalStatus === "completed" &&
      storedCheckpoint.checkpoint.output === null;
    if (
      interrupted ||
      missingOutput ||
      storedCheckpoint.checkpoint.phase === "reconciling_external_result"
    ) {
      this.assertExecutionActive(attempt);
      storedCheckpoint = await this.saveCheckpoint(input, storedCheckpoint, {
        ...storedCheckpoint.checkpoint,
        phase: "reconciling_external_result",
        diagnosticCode: interrupted
          ? "RUNTIME_ATTEMPT_INTERRUPTED"
          : missingOutput
            ? "RUNTIME_COMPLETION_OUTPUT_MISSING"
            : storedCheckpoint.checkpoint.diagnosticCode,
      });
      this.assertExecutionActive(attempt);
      storedRun = await this.transition(input, storedRun, "reconciling_external_result");
      this.assertExecutionActive(attempt);
      return this.result(storedRun, storedCheckpoint.checkpoint, resumed);
    }
    if (storedRun.run.status === "accepted") {
      this.assertExecutionActive(attempt);
      storedRun = await this.transition(input, storedRun, "building_context");
      this.assertExecutionActive(attempt);
    }

    if (
      storedCheckpoint.checkpoint.contextRef === null &&
      storedCheckpoint.checkpoint.terminalStatus === null
    ) {
      const formed = await this.dependencies.context.form({
        ...input.context,
        signal: attempt.cancellation.signal,
        ...(input.roundMs === undefined ? {} : { deadlineAt: this.stepDeadline(input.roundMs) }),
      });
      this.assertExecutionActive(attempt);
      storedCheckpoint = await this.saveCheckpoint(input, storedCheckpoint, {
        ...storedCheckpoint.checkpoint,
        phase: "context_formed",
        contextRef: formed.contextEnvelopeRef,
        lastTraceEventId: formed.traceEventIds.at(-1) ?? null,
      });
      this.assertExecutionActive(attempt);
    }

    if (storedRun.run.status === "awaiting_approval") {
      const suspension = storedCheckpoint.checkpoint.suspension;
      if (!suspension) throw new Error("RUN_SUSPENSION_MISSING");
      storedRun = await this.transition(input, storedRun, "running", suspension.continuationRef);
    }
    if (storedRun.run.status === "building_context") {
      this.assertExecutionActive(attempt);
      storedRun = await this.transition(input, storedRun, "running");
      this.assertExecutionActive(attempt);
    }

    if (this.cancelledRuns.has(input.runId)) {
      this.assertExecutionActive(attempt);
      storedRun = await this.transition(input, storedRun, "cancelled");
      this.assertExecutionActive(attempt);
      storedCheckpoint = await this.saveCheckpoint(input, storedCheckpoint, {
        ...storedCheckpoint.checkpoint,
        phase: "cancelled",
        terminalStatus: "cancelled",
      });
      this.assertExecutionActive(attempt);
      return this.result(storedRun, storedCheckpoint.checkpoint, resumed);
    }

    this.assertExecutionActive(attempt);
    const workerOutcome =
      storedCheckpoint.checkpoint.terminalStatus === null && !knownResultRecovery
        ? await this.runWorkers(input, storedRun, storedCheckpoint, attempt)
        : { run: storedRun, checkpoint: storedCheckpoint };
    this.assertExecutionActive(attempt);
    storedRun = workerOutcome.run;
    storedCheckpoint = workerOutcome.checkpoint;
    if (
      isTerminalStatus(storedRun.run.status) ||
      storedRun.run.status === "reconciling_external_result"
    ) {
      return this.result(storedRun, storedCheckpoint.checkpoint, resumed);
    }

    if (storedCheckpoint.checkpoint.terminalStatus === null) {
      this.assertExecutionActive(attempt);
      storedCheckpoint = await this.saveCheckpoint(input, storedCheckpoint, {
        ...storedCheckpoint.checkpoint,
        phase: "runtime_running",
      });
      this.assertExecutionActive(attempt);
      const resumeRef = queuedToolBatch?.continuationRef ?? handoverPause?.continuationRef;
      const runtimeInput = resumeRef
        ? {
            ...input,
            runtime: { ...input.runtime, continuationRef: resumeRef },
          }
        : input;
      const terminal = await this.runRuntime(runtimeInput, storedCheckpoint, attempt);
      this.assertExecutionActive(attempt);
      storedCheckpoint = terminal.checkpoint;
      if (
        terminal.retry &&
        !queuedToolBatch &&
        !handoverPause &&
        !knownResultRecovery &&
        !this.cancelledRuns.has(input.runId)
      ) {
        storedCheckpoint = await this.saveCheckpoint(input, storedCheckpoint, {
          ...storedCheckpoint.checkpoint,
          phase: "runtime_running",
          terminalStatus: null,
          output: null,
        });
        this.assertExecutionActive(attempt);
        const retried = await this.runRuntime(
          {
            ...runtimeInput,
            runtime: {
              ...runtimeInput.runtime,
              ...(terminal.retry === "previous_round" ? { historyFallback: terminal.retry } : {}),
              ...(terminal.modelCalls === undefined
                ? {}
                : { modelCallsBefore: terminal.modelCalls }),
            },
          },
          storedCheckpoint,
          attempt,
        );
        this.assertExecutionActive(attempt);
        storedCheckpoint = retried.checkpoint;
      }
      if (activeHandoverPause(storedCheckpoint.checkpoint)) await this.waitForInterruption(attempt);
    }

    if (
      storedCheckpoint.checkpoint.phase === "awaiting_approval" ||
      storedCheckpoint.checkpoint.phase === "reconciling_external_result"
    )
      await this.dependencies.background?.stop(input.runId);
    if (storedCheckpoint.checkpoint.phase === "awaiting_approval") {
      storedRun = await this.transition(
        input,
        storedRun,
        "awaiting_approval",
        storedCheckpoint.checkpoint.suspension?.continuationRef,
      );
      return this.result(storedRun, storedCheckpoint.checkpoint, resumed);
    }
    if (storedCheckpoint.checkpoint.phase === "reconciling_external_result") {
      this.assertExecutionActive(attempt);
      storedRun = await this.transition(input, storedRun, "reconciling_external_result");
      return this.result(storedRun, storedCheckpoint.checkpoint, resumed);
    }
    const terminalStatus = storedCheckpoint.checkpoint.terminalStatus;
    if (!terminalStatus) {
      throw new ApplicationPortError(
        PORT_ERROR_CODES.INVALID_OPERATION,
        `Runtime for Run ${input.runId} ended without a terminal event`,
        { runId: input.runId },
      );
    }
    const holds =
      terminalStatus === "completed" &&
      storedCheckpoint.checkpoint.output?.kind === "assistant-answer" &&
      this.dependencies.runs.finishBackgroundRun
        ? (this.dependencies.background?.held(input.runId) ?? [])
        : [];
    if (holds.length > 0) {
      storedRun = await this.commitCompletedOutput(
        input,
        storedCheckpoint,
        attempt,
        undefined,
        holds,
      );
      return Object.freeze({
        ...this.result(storedRun, storedCheckpoint.checkpoint, resumed),
        parked: true,
      });
    }
    await this.dependencies.background?.stop(input.runId);
    const resourcePort = this.dependencies.resources;
    let resources: { readonly released: boolean } | undefined;
    if (resourcePort) {
      try {
        resources = await this.requestCleanup(() =>
          resourcePort.stopRun(input.runId, "run_finished"),
        );
      } catch (error: unknown) {
        this.assertExecutionActive(attempt);
        const recorded = await this.dependencies.trace.record({
          ...this.traceScope(input),
          parentEventId: storedCheckpoint.checkpoint.lastTraceEventId,
          causationId: storedCheckpoint.checkpoint.lastTraceEventId,
          eventType: "runtime.resource_cleanup_unconfirmed",
          payload: {
            reasonCode:
              error instanceof Error && error.message === "RUN_CLEANUP_TIMEOUT"
                ? "RUN_CLEANUP_TIMEOUT"
                : "RUN_RESOURCE_CLEANUP_REJECTED",
          },
        });
        this.assertExecutionActive(attempt);
        storedCheckpoint = await this.saveCheckpoint(input, storedCheckpoint, {
          ...storedCheckpoint.checkpoint,
          lastTraceEventId: recorded.event.id,
        });
        resources = { released: false };
      }
    }
    this.assertExecutionActive(attempt);
    if (terminalStatus === "completed" && resources?.released === false) {
      storedCheckpoint = await this.saveCheckpoint(input, storedCheckpoint, {
        ...storedCheckpoint.checkpoint,
        phase: "reconciling_external_result",
        terminalStatus: null,
        diagnosticCode: "RUN_RESOURCE_CLEANUP_UNCONFIRMED",
      });
      this.assertExecutionActive(attempt);
      storedRun = await this.transition(input, storedRun, "reconciling_external_result");
      this.assertExecutionActive(attempt);
      return this.result(storedRun, storedCheckpoint.checkpoint, resumed);
    }
    if (terminalStatus === "completed") {
      storedRun = await this.commitCompletedOutput(input, storedCheckpoint, attempt);
    } else {
      this.assertExecutionActive(attempt);
      storedRun = await this.transition(
        input,
        storedRun,
        terminalStatus,
        undefined,
        terminalStatus === "failed" ? await this.failedAnswer(input) : undefined,
      );
      this.assertExecutionActive(attempt);
    }
    this.assertExecutionActive(attempt);
    storedCheckpoint = await this.saveCheckpoint(input, storedCheckpoint, {
      ...storedCheckpoint.checkpoint,
      phase:
        storedRun.run.status === "cancelled"
          ? "cancelled"
          : storedRun.run.status === "failed"
            ? "failed"
            : terminalStatus,
      terminalStatus:
        storedRun.run.status === "cancelled"
          ? "cancelled"
          : storedRun.run.status === "failed"
            ? "failed"
            : terminalStatus,
    });
    this.assertExecutionActive(attempt);
    return this.result(storedRun, storedCheckpoint.checkpoint, resumed);
  }

  private async commitCompletedOutput(
    input: ExecuteCoordinatedRunInput,
    storedCheckpoint: StoredRunCheckpoint,
    attempt: ExecutionAttempt,
    recoveryCheckpointRevision?: number,
    holds: readonly RunBackgroundHold[] = [],
  ): Promise<StoredRun> {
    const output = storedCheckpoint.checkpoint.output;
    if (!output)
      throw new ApplicationPortError(
        PORT_ERROR_CODES.INVALID_OPERATION,
        "Runtime completion output is missing",
      );
    const latest = await this.requireRun(input.runId);
    this.assertExecutionActive(attempt);
    if (!isTerminalStatus(latest.run.status)) {
      if (
        !isDataClassification(input.runtime.dataClassification) ||
        !isDataClassification(input.context.dataClassification)
      )
        throw new ApplicationPortError(
          PORT_ERROR_CODES.INVALID_OPERATION,
          "Invalid completion classification",
        );
      const dataClassification = highestClassification(input.runtime.dataClassification, [
        input.context.dataClassification,
      ]);
      await this.dependencies.runs.completeRun({
        ...input.commands.completed,
        ownerId: input.ownerId,
        agentId: input.agentId,
        runId: input.runId,
        authority: input.authority,
        expectedRevision: latest.revision,
        output,
        dataClassification,
        executionLease: input.executionLease,
        ...(recoveryCheckpointRevision === undefined ? {} : { recoveryCheckpointRevision }),
        ...(holds.length > 0 ? { background: { holds } } : {}),
      });
    }
    this.assertExecutionActive(attempt);
    return this.requireRun(input.runId);
  }

  async recoverCompleted(input: ExecuteCoordinatedRunInput): Promise<CoordinatedRunResult> {
    this.assertScope(input);
    const attempt = this.beginExecutionAttempt(input);
    try {
      const checkpoint = await this.readCheckpoint(input.runId);
      const run = await this.requireRun(input.runId);
      this.assertExecutionActive(attempt);
      if (
        run.run.ownerId !== input.ownerId ||
        run.run.agentId !== input.agentId ||
        run.run.sessionId !== input.runtime.sessionId ||
        (run.run.threadId ?? null) !== input.runtime.threadId
      )
        throw new ApplicationPortError(
          PORT_ERROR_CODES.NOT_AUTHORITATIVE,
          "Completion recovery scope mismatch",
        );
      if (isTerminalStatus(run.run.status))
        return this.result(run, checkpoint?.checkpoint ?? defaultCheckpoint(), true);
      if (
        !checkpoint ||
        !["running", "reconciling_external_result"].includes(run.run.status) ||
        !(
          (checkpoint.checkpoint.phase === "runtime_settled" &&
            checkpoint.checkpoint.terminalStatus === "completed") ||
          (checkpoint.checkpoint.phase === "reconciling_external_result" &&
            checkpoint.checkpoint.diagnosticCode === "RUN_RESOURCE_CLEANUP_UNCONFIRMED" &&
            (checkpoint.checkpoint.terminalStatus === null ||
              checkpoint.checkpoint.terminalStatus === "completed"))
        ) ||
        checkpoint.checkpoint.output === null
      )
        throw new ApplicationPortError(
          PORT_ERROR_CODES.INVALID_OPERATION,
          "RUN_COMPLETION_RECOVERY_NOT_ELIGIBLE",
        );
      const current = await this.readCheckpoint(input.runId);
      this.assertExecutionActive(attempt);
      if (!current || current.revision !== checkpoint.revision)
        throw new ApplicationPortError(
          PORT_ERROR_CODES.CONFLICT,
          "RUN_COMPLETION_RECOVERY_CHANGED",
        );
      const completed = await this.commitCompletedOutput(
        input,
        checkpoint,
        attempt,
        checkpoint.revision,
      );
      this.assertExecutionActive(attempt);
      if (completed.run.status !== "completed")
        return this.result(completed, checkpoint.checkpoint, true);
      const saved = await this.saveCheckpoint(input, checkpoint, {
        ...checkpoint.checkpoint,
        phase: "completed",
        terminalStatus: "completed",
      });
      return this.result(completed, saved.checkpoint, true);
    } finally {
      if (attempt.interruption) await attempt.interruption;
      this.endExecutionAttempt(attempt);
    }
  }

  async cancel(input: CancelCoordinatedRunInput): Promise<StoredRun> {
    const existing = await this.requireRun(input.runId);
    if (existing.run.ownerId !== input.ownerId || existing.run.agentId !== input.agentId)
      throw new ApplicationPortError(
        PORT_ERROR_CODES.NOT_AUTHORITATIVE,
        "Cancellation scope does not match the canonical Run",
      );
    if (isTerminalStatus(existing.run.status)) {
      if (existing.run.status === "cancelled" || existing.run.status === "failed")
        await this.cancelExecutionTargets(
          input,
          this.executionAttempts.get(input.runId)?.runtimeActive === true
            ? existing.run.status === "cancelled"
              ? "run_cancelled"
              : "execution_interrupted"
            : null,
        );
      return existing;
    }
    const stoppedAnswerRef = existing.run.threadId
      ? await this.captureStoppedAnswer(input.runId)
      : null;
    await this.dependencies.runs.cancelRun({
      ownerId: input.ownerId,
      agentId: input.agentId,
      runId: input.runId,
      authority: input.authority,
      expectedRevision: existing.revision,
      idempotencyKey: input.command.idempotencyKey,
      commandFingerprint: input.command.commandFingerprint,
      payloadRef: input.command.payloadRef,
      ...(stoppedAnswerRef ? { stoppedAnswerRef } : {}),
    });
    const storedRun = await this.requireRun(input.runId);
    if (storedRun.run.status !== "cancelled") return storedRun;
    this.cancelledRuns.add(input.runId);
    this.executionAttempts.get(input.runId)?.cancellation.abort();
    await this.cancelExecutionTargets(input, "run_cancelled");
    return storedRun;
  }

  private async captureStoppedAnswer(runId: RunId): Promise<PayloadRef | null> {
    const { runtime, words } = this.dependencies;
    try {
      const shown =
        this.executionAttempts.get(runId)?.runtimeActive === true
          ? await this.requestCleanup(async () => runtime.captureStoppedAnswer?.(runId))
          : undefined;
      return shown ?? (words ? await this.requestCleanup(() => words.stopped(runId)) : null);
    } catch {
      return null;
    }
  }

  private async failedAnswer(input: ExecuteCoordinatedRunInput): Promise<PayloadRef | undefined> {
    const { words } = this.dependencies;
    const { threadId } = input.runtime;
    if (!words || threadId === null) return undefined;
    try {
      return (await this.requestCleanup(() => words.failed(input.runId, threadId))) ?? undefined;
    } catch {
      return undefined;
    }
  }

  private requestCleanup<T>(stop: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error("RUN_CLEANUP_TIMEOUT")),
        CLEANUP_WAIT_LIMIT_MS,
      );
      Promise.resolve()
        .then(stop)
        .then(
          (result) => {
            clearTimeout(timer);
            resolve(result);
          },
          (error: unknown) => {
            clearTimeout(timer);
            reject(error);
          },
        );
    });
  }

  private async cancelExecutionTargets(
    input: Pick<CancelCoordinatedRunInput, "runId" | "reasonCode">,
    runtimeReason: RuntimeCancelReason | null,
  ): Promise<void> {
    const resources = this.dependencies.resources;
    const stops: (() => Promise<unknown>)[] = [
      ...(runtimeReason === null
        ? []
        : [() => this.dependencies.runtime.cancel(input.runId, runtimeReason)]),
      ...(resources ? [() => resources.stopRun(input.runId, "run_cancelled")] : []),
      ...[...(this.activeWorkers.get(input.runId) ?? [])].map(
        (workerRunId) => () => this.requireWorkers().cancel(workerRunId, input.reasonCode),
      ),
    ];
    const results = await Promise.allSettled(stops.map((stop) => this.requestCleanup(stop)));
    const failures = results.flatMap((result) =>
      result.status === "rejected" ? [result.reason] : [],
    );
    if (failures.length) throw new AggregateError(failures, "Run cancellation cleanup incomplete");
  }

  private async runWorkers(
    input: ExecuteCoordinatedRunInput,
    initialRun: StoredRun,
    initialCheckpoint: StoredRunCheckpoint,
    attempt: ExecutionAttempt,
  ): Promise<{ readonly run: StoredRun; readonly checkpoint: StoredRunCheckpoint }> {
    let storedRun = initialRun;
    let storedCheckpoint = initialCheckpoint;
    const active = this.activeWorkers.get(input.runId) ?? new Set<string>();
    this.activeWorkers.set(input.runId, active);

    for (const delegation of input.workers) {
      this.assertExecutionActive(attempt);
      const request = delegation.request;
      if (storedCheckpoint.checkpoint.workerResults[request.workerRunId]) continue;
      this.assertWorkerDelegation(input, request);
      active.add(request.workerRunId);
      const delegated = await this.dependencies.trace.record({
        ...this.traceScope(input),
        parentEventId:
          delegation.parentTraceEventId ?? storedCheckpoint.checkpoint.lastTraceEventId,
        causationId: storedCheckpoint.checkpoint.lastTraceEventId,
        eventType: "worker.delegated",
        payload: request,
      });
      this.assertExecutionActive(attempt);
      storedCheckpoint = await this.saveCheckpoint(input, storedCheckpoint, {
        ...storedCheckpoint.checkpoint,
        phase: "workers_running",
        lastTraceEventId: delegated.event.id,
      });
      this.assertExecutionActive(attempt);
      let progressCount = 0;
      let terminal: WorkerRunEvent | undefined;
      try {
        this.assertExecutionActive(attempt);
        attempt.activeWorkerRunIds.add(request.workerRunId);
        this.assertExecutionActive(attempt);
        for await (const event of this.requireWorkers().run(request)) {
          this.assertExecutionActive(attempt);
          if (event.workerRunId !== request.workerRunId) {
            throw new ApplicationPortError(
              PORT_ERROR_CODES.INVALID_OPERATION,
              `Worker event scope does not match ${request.workerRunId}`,
              { eventWorkerRunId: event.workerRunId, workerRunId: request.workerRunId },
            );
          }
          if (event.type === "worker.progress") {
            progressCount += 1;
            if (progressCount > request.budget.maxProgressEvents) {
              await this.requireWorkers().cancel(request.workerRunId, "WORKER_PROGRESS_BUDGET");
              terminal = {
                type: "worker.failed",
                workerRunId: request.workerRunId,
                errorCode: "WORKER_PROGRESS_BUDGET_EXCEEDED",
                occurredAt: event.occurredAt,
              };
              break;
            }
          } else {
            terminal = event;
          }
          const recorded = await this.dependencies.trace.record({
            ...this.traceScope(input),
            parentEventId: storedCheckpoint.checkpoint.lastTraceEventId,
            causationId: delegated.event.id,
            eventType: event.type,
            occurredAt: event.occurredAt,
            payload: event,
          });
          this.assertExecutionActive(attempt);
          storedCheckpoint = await this.saveCheckpoint(input, storedCheckpoint, {
            ...storedCheckpoint.checkpoint,
            lastTraceEventId: recorded.event.id,
          });
          this.assertExecutionActive(attempt);
          if (terminal) break;
        }
      } finally {
        attempt.activeWorkerRunIds.delete(request.workerRunId);
        active.delete(request.workerRunId);
      }

      this.assertExecutionActive(attempt);
      if (!terminal) {
        throw new ApplicationPortError(
          PORT_ERROR_CODES.INVALID_OPERATION,
          `Worker ${request.workerRunId} ended without a terminal event`,
        );
      }
      if (
        terminal.type === "worker.completed" &&
        (terminal.costMicros > request.budget.maxCostMicros ||
          terminal.durationMs > request.budget.maxDurationMs)
      ) {
        terminal = {
          type: "worker.failed",
          workerRunId: request.workerRunId,
          errorCode: "WORKER_BUDGET_EXCEEDED",
          occurredAt: terminal.occurredAt,
        };
      }
      if (
        terminal.type === "worker.failed" &&
        (terminal.errorCode === "WORKER_PROGRESS_BUDGET_EXCEEDED" ||
          terminal.errorCode === "WORKER_BUDGET_EXCEEDED")
      ) {
        this.assertExecutionActive(attempt);
        const recorded = await this.dependencies.trace.record({
          ...this.traceScope(input),
          parentEventId: storedCheckpoint.checkpoint.lastTraceEventId,
          causationId: delegated.event.id,
          eventType: terminal.type,
          occurredAt: terminal.occurredAt,
          payload: terminal,
        });
        this.assertExecutionActive(attempt);
        storedCheckpoint = await this.saveCheckpoint(input, storedCheckpoint, {
          ...storedCheckpoint.checkpoint,
          lastTraceEventId: recorded.event.id,
        });
        this.assertExecutionActive(attempt);
      }
      if (terminal.type === "worker.completed") {
        this.assertExecutionActive(attempt);
        storedCheckpoint = await this.saveCheckpoint(input, storedCheckpoint, {
          ...storedCheckpoint.checkpoint,
          workerResults: Object.freeze({
            ...storedCheckpoint.checkpoint.workerResults,
            [request.workerRunId]: terminal.resultRef,
          }),
        });
        this.assertExecutionActive(attempt);
      } else if (terminal.type === "worker.result_unknown") {
        this.assertExecutionActive(attempt);
        storedRun = await this.transition(input, storedRun, "reconciling_external_result");
        this.assertExecutionActive(attempt);
        storedCheckpoint = await this.saveCheckpoint(input, storedCheckpoint, {
          ...storedCheckpoint.checkpoint,
          phase: "reconciling_external_result",
        });
        this.assertExecutionActive(attempt);
        return { run: storedRun, checkpoint: storedCheckpoint };
      } else {
        const nextStatus = terminal.type === "worker.cancelled" ? "cancelled" : "failed";
        this.assertExecutionActive(attempt);
        storedRun = await this.transition(input, storedRun, nextStatus);
        this.assertExecutionActive(attempt);
        storedCheckpoint = await this.saveCheckpoint(input, storedCheckpoint, {
          ...storedCheckpoint.checkpoint,
          phase: nextStatus,
          terminalStatus: nextStatus,
        });
        this.assertExecutionActive(attempt);
        return { run: storedRun, checkpoint: storedCheckpoint };
      }
    }
    return { run: storedRun, checkpoint: storedCheckpoint };
  }

  private async runRuntime(
    input: ExecuteCoordinatedRunInput,
    initialCheckpoint: StoredRunCheckpoint,
    attempt: ExecutionAttempt,
  ): Promise<{
    readonly checkpoint: StoredRunCheckpoint;
    readonly retry: RunRetry | null;
    readonly modelCalls: number | undefined;
  }> {
    let storedCheckpoint = initialCheckpoint;
    let observed = initialCheckpoint.checkpoint.runtimeEventCount;
    let toolsStarted = false;
    let retry: RunRetry | null = null;
    let modelCalls: number | undefined;
    let lastTraceEventId = initialCheckpoint.checkpoint.lastTraceEventId;
    const runtimeRequest: RuntimeRequest = {
      ...input.runtime,
      ...(!input.runtime.knownToolResult &&
      !input.runtime.continuationRef &&
      storedCheckpoint.checkpoint.suspension
        ? { continuationRef: storedCheckpoint.checkpoint.suspension.continuationRef }
        : {}),
      executionLease: input.executionLease,
      ...(input.roundMs === undefined
        ? {}
        : { executionDeadlineAt: this.stepDeadline(input.roundMs), stepLimitMs: input.roundMs }),
      contextEnvelopeRef: storedCheckpoint.checkpoint.contextRef as PayloadRef,
      workerResultRefs: Object.entries(storedCheckpoint.checkpoint.workerResults).map(
        ([workerRunId, resultRef]) => ({ workerRunId, resultRef }),
      ),
    };
    this.assertExecutionActive(attempt);
    attempt.activeAt = performance.now();
    attempt.runtimeActive = true;
    try {
      this.assertExecutionActive(attempt);
      for await (const event of this.dependencies.runtime.run(runtimeRequest)) {
        attempt.activeAt = performance.now();
        this.assertExecutionActive(attempt);
        if (event.runId !== input.runId) {
          throw new ApplicationPortError(
            PORT_ERROR_CODES.INVALID_OPERATION,
            `Runtime event scope does not match Run ${input.runId}`,
            { eventRunId: event.runId, runId: input.runId },
          );
        }
        observed += 1;
        if (event.type === "runtime.tool_intent") toolsStarted = true;
        const recorded = await this.dependencies.trace.record({
          ...this.traceScope(input),
          parentEventId: lastTraceEventId,
          causationId: lastTraceEventId,
          eventType: event.type,
          occurredAt: event.occurredAt,
          payload: event,
        });
        lastTraceEventId = recorded.event.id;
        this.assertExecutionActive(attempt);
        if (event.type === "runtime.handover_paused") {
          storedCheckpoint = await this.saveCheckpoint(input, storedCheckpoint, {
            ...storedCheckpoint.checkpoint,
            phase: "runtime_running",
            terminalStatus: null,
            output: null,
            runtimeEventCount: observed,
            lastTraceEventId: recorded.event.id,
            diagnosticCode: null,
            handoverPause: {
              version: "handover-pause.v1",
              continuationRef: event.continuationRef,
              toolCallId: event.toolCallId,
              traceEventId: recorded.event.id,
              pausedAt: event.occurredAt,
              authority: executionAuthority(input.executionLease),
            },
          });
          break;
        }
        if (event.type === "runtime.suspended") {
          storedCheckpoint = await this.saveCheckpoint(input, storedCheckpoint, {
            ...withoutHandoverPause(storedCheckpoint.checkpoint),
            phase: "awaiting_approval",
            terminalStatus: null,
            output: null,
            runtimeEventCount: observed,
            lastTraceEventId: recorded.event.id,
            diagnosticCode: null,
            suspension: {
              version: "runtime-suspension.v1",
              continuationRef: event.continuationRef,
              approval: event.approval,
              authority: executionAuthority(input.executionLease),
              suspendedAt: new Date(this.executionNow()).toISOString(),
              pausedMs: approvalPauseMs(
                storedCheckpoint.checkpoint,
                new Date(this.executionNow()).toISOString(),
              ),
            },
          });
          break;
        }
        if (event.type === "runtime.result_unknown") {
          storedCheckpoint = await this.saveCheckpoint(input, storedCheckpoint, {
            ...withoutHandoverPause(storedCheckpoint.checkpoint),
            phase: "reconciling_external_result",
            runtimeEventCount: observed,
            lastTraceEventId: recorded.event.id,
            terminalStatus: null,
            output: null,
            diagnosticCode: "RUNTIME_TOOL_RESULT_UNKNOWN",
          });
          this.assertExecutionActive(attempt);
          break;
        }
        const invalidOutput =
          event.type === "runtime.completed" &&
          (event.output.kind === "no-answer"
            ? input.runtime.threadId !== null
            : event.output.contentRef.trim().length === 0);
        const terminalStatus = invalidOutput ? "failed" : this.runtimeTerminalStatus(event);
        if (event.type === "runtime.failed") {
          retry = retryAfterFailure(event);
          modelCalls = event.modelCalls;
        }
        const diagnosticCode = invalidOutput
          ? "RUNTIME_FINAL_ANSWER_INVALID"
          : event.type === "runtime.failed"
            ? event.errorCode
            : input.runtime.knownToolResult && !terminalStatus
              ? "RUNTIME_TOOL_RESULT_UNKNOWN"
              : null;
        if (
          !terminalStatus &&
          storedCheckpoint.checkpoint.phase === "runtime_running" &&
          storedCheckpoint.checkpoint.diagnosticCode === diagnosticCode &&
          storedCheckpoint.checkpoint.handoverPause === undefined
        )
          continue;
        storedCheckpoint = await this.saveCheckpoint(input, storedCheckpoint, {
          ...withoutHandoverPause(storedCheckpoint.checkpoint),
          phase: terminalStatus ? "runtime_settled" : "runtime_running",
          runtimeEventCount: observed,
          lastTraceEventId: recorded.event.id,
          terminalStatus,
          output: event.type === "runtime.completed" && !invalidOutput ? event.output : null,
          diagnosticCode,
        });
        this.assertExecutionActive(attempt);
        if (terminalStatus) break;
      }
    } finally {
      attempt.runtimeActive = false;
    }
    return {
      checkpoint: storedCheckpoint,
      retry:
        storedCheckpoint.checkpoint.terminalStatus === "failed" &&
        !toolsStarted &&
        runtimeRequest.continuationRef === undefined &&
        runtimeRequest.knownToolResult === undefined
          ? retry
          : null,
      modelCalls,
    };
  }

  private runtimeTerminalStatus(event: RuntimeEvent): RunCheckpoint["terminalStatus"] {
    if (event.type === "runtime.completed") return "completed";
    if (event.type === "runtime.cancelled") return "cancelled";
    if (event.type === "runtime.failed") return "failed";
    return null;
  }

  private assertScope(input: ExecuteCoordinatedRunInput): void {
    const executionLeaseMatchesAuthority =
      Object.isFrozen(input.executionLease) &&
      input.executionLease.authorityLeaseId === input.authority.leaseId &&
      input.executionLease.authorityFencingToken === input.authority.fencingToken &&
      input.executionLease.fencingToken === input.authority.fencingToken;
    if (!executionLeaseMatchesAuthority) {
      throw new ApplicationPortError(
        PORT_ERROR_CODES.NOT_AUTHORITATIVE,
        "Execution lease claim does not match the active authority fence",
        { runId: input.runId },
      );
    }
    const matches =
      input.context.ownerId === input.ownerId &&
      input.context.agentId === input.agentId &&
      input.context.runId === input.runId &&
      input.runtime.ownerId === input.ownerId &&
      input.runtime.agentId === input.agentId &&
      input.runtime.runId === input.runId &&
      input.runtime.sessionId === input.context.sessionId &&
      input.runtime.threadId === input.context.threadId;
    if (!matches) {
      throw new ApplicationPortError(
        PORT_ERROR_CODES.INVALID_OPERATION,
        "Run Coordinator input scopes do not match",
        { runId: input.runId },
      );
    }
  }

  private assertWorkerDelegation(
    input: ExecuteCoordinatedRunInput,
    worker: WorkerRunRequest,
  ): void {
    const budgetValues = [
      worker.budget.maxDurationMs,
      worker.budget.maxCostMicros,
      worker.budget.maxProgressEvents,
    ];
    const validBudget = budgetValues.every((value) => Number.isSafeInteger(value) && value >= 0);
    const allowedHandles = new Set(input.delegableCapabilityHandleRefs);
    const allowedContext = new Set([
      ...input.delegableContextRefs,
      ...input.context.threadMessages.map(({ payloadRef }) => payloadRef),
      input.context.trigger.payloadRef,
    ]);
    const valid =
      worker.ownerId === input.ownerId &&
      worker.agentId === input.agentId &&
      worker.parentRunId === input.runId &&
      worker.capabilityHandleRefs.every((ref) => allowedHandles.has(ref)) &&
      worker.delegatedContextRefs.every((ref) => allowedContext.has(ref)) &&
      worker.secretRefs.length === 0 &&
      worker.allowedModelRefs.includes(worker.selectedModelRef) &&
      validBudget &&
      !Number.isNaN(Date.parse(worker.deadlineAt));
    if (!valid) {
      throw new ApplicationPortError(
        PORT_ERROR_CODES.NOT_AUTHORITATIVE,
        `Worker ${worker.workerRunId} exceeds its explicit delegation`,
        { workerRunId: worker.workerRunId, runId: input.runId },
      );
    }
  }

  private async transition(
    input: ExecuteCoordinatedRunInput,
    stored: StoredRun,
    nextStatus: Exclude<RunStatus, "accepted">,
    continuationRef?: string,
    stoppedAnswerRef?: PayloadRef,
  ): Promise<StoredRun> {
    if (stored.run.status === nextStatus) return stored;
    let command: RunTransitionCommand;
    switch (nextStatus) {
      case "building_context":
        command = input.commands.buildingContext;
        break;
      case "running":
        command = input.commands.running;
        break;
      case "reconciling_external_result":
        command = input.commands.reconcilingExternalResult;
        break;
      case "completed":
        command = input.commands.completed;
        break;
      case "failed":
        command = input.commands.failed;
        break;
      case "cancelled":
        command = input.commands.cancelled;
        break;
      case "awaiting_approval":
        if (!continuationRef) throw new Error("RUN_SUSPENSION_MISSING");
        command = input.commands.running;
        break;
    }
    if (continuationRef || input.runtime.knownToolResult) {
      const fingerprint = threadCommandFingerprint({
        ...(input.runtime.knownToolResult
          ? { recoveryLease: input.executionLease.executionLeaseId }
          : {}),
        runId: input.runId,
        continuationRef,
        nextStatus,
      });
      command = {
        ...command,
        idempotencyKey: createIdempotencyKey(fingerprint),
        commandFingerprint: fingerprint,
      };
    }
    return this.transitionWithCommand(
      input.ownerId,
      input.agentId,
      input.authority,
      stored,
      nextStatus,
      command,
      input.executionLease,
      stoppedAnswerRef,
    );
  }

  private async transitionWithCommand(
    ownerId: OwnerId,
    agentId: AgentId,
    authority: AuthorityFence,
    stored: StoredRun,
    nextStatus: Exclude<RunStatus, "accepted">,
    command: RunTransitionCommand,
    executionLease: RunExecutionLeaseClaim,
    stoppedAnswerRef?: PayloadRef,
  ): Promise<StoredRun> {
    const latest = await this.requireRun(stored.run.id);
    if (latest.run.status === nextStatus) return latest;
    if (isTerminalStatus(latest.run.status)) return latest;
    await this.dependencies.runs.transitionRun({
      runId: latest.run.id,
      ownerId,
      agentId,
      expectedRevision: latest.revision,
      nextStatus,
      idempotencyKey: command.idempotencyKey,
      commandFingerprint: command.commandFingerprint,
      authority,
      payloadRef: command.payloadRef,
      executionLease,
      ...(stoppedAnswerRef ? { stoppedAnswerRef } : {}),
    });
    return this.requireRun(latest.run.id);
  }

  private async requireRun(runId: RunId): Promise<StoredRun> {
    const stored = await this.dependencies.runs.readRun(runId);
    if (!stored) {
      throw new ApplicationPortError(PORT_ERROR_CODES.NOT_FOUND, `Run ${runId} not found`, {
        runId,
      });
    }
    return stored;
  }

  private async readCheckpoint(runId: RunId): Promise<StoredRunCheckpoint | undefined> {
    return this.dependencies.checkpoints.read(runId);
  }

  private async saveCheckpoint(
    input: ExecuteCoordinatedRunInput,
    current: StoredRunCheckpoint,
    checkpoint: RunCheckpoint,
  ): Promise<StoredRunCheckpoint> {
    try {
      const record = await this.dependencies.checkpoints.compareAndSet({
        runId: input.runId,
        expectedRevision: current.revision === 0 ? null : current.revision,
        checkpoint,
        executionLease: input.executionLease,
      });
      return record;
    } catch (error) {
      if (error instanceof ApplicationPortError && error.code === PORT_ERROR_CODES.CONFLICT) {
        const latest = await this.readCheckpoint(input.runId);
        if (latest && latest.checkpoint.terminalStatus !== null) return latest;
      }
      throw error;
    }
  }

  private traceScope(input: ExecuteCoordinatedRunInput) {
    return {
      ownerId: input.ownerId,
      agentId: input.agentId,
      sessionId: input.context.sessionId,
      threadId: input.context.threadId,
      runId: input.runId,
      turnId: null,
      correlationId: input.context.correlationId,
      actorId: input.context.actorId,
      dataClassification: input.context.dataClassification,
    };
  }

  private result(
    run: StoredRun,
    checkpoint: RunCheckpoint,
    resumed: boolean,
  ): CoordinatedRunResult {
    return Object.freeze({
      run,
      checkpoint,
      workerResultRefs: Object.freeze(Object.values(checkpoint.workerResults)),
      resumed,
    });
  }
}
