import type { ProductAuthorityFence, RunId } from "@himawari-agent/domain";
import type { PayloadRef, TraceEventId } from "./common.js";
import type { RuntimeApprovalWait, RuntimeEvent, RuntimeSuccessfulOutput } from "./intelligence.js";
import type { RunExecutionLeaseClaim } from "./run-dispatch.js";

export type RunCheckpointPhase =
  | "accepted"
  | "context_formed"
  | "workers_running"
  | "runtime_running"
  | "awaiting_approval"
  | "runtime_settled"
  | "reconciling_external_result"
  | "completed"
  | "failed"
  | "cancelled";

export interface RunCheckpoint {
  readonly suspension?: {
    readonly version: "runtime-suspension.v1";
    readonly continuationRef: PayloadRef;
    readonly approval: RuntimeApprovalWait;
    readonly suspendedAt?: string;
    readonly resumedAt?: string;
    readonly pausedMs?: number;
    readonly authority?: ProductAuthorityFence;
  };
  readonly handoverPause?: RunHandoverPause;
  readonly phase: RunCheckpointPhase;
  readonly contextRef: PayloadRef | null;
  readonly workerResults: Readonly<Record<string, PayloadRef>>;
  readonly runtimeEventCount: number;
  readonly lastTraceEventId: TraceEventId | null;
  readonly terminalStatus: "completed" | "failed" | "cancelled" | null;
  readonly output: RuntimeSuccessfulOutput | null;
  readonly diagnosticCode: string | null;
}

export interface RunHandoverPause {
  readonly version: "handover-pause.v1";
  readonly continuationRef: PayloadRef;
  readonly toolCallId: string;
  readonly traceEventId: TraceEventId;
  readonly pausedAt: string;
  readonly authority: ProductAuthorityFence;
}

export function activeHandoverPause(
  checkpoint: RunCheckpoint | undefined,
): RunHandoverPause | undefined {
  const pause = checkpoint?.handoverPause;
  return pause &&
    checkpoint.phase === "runtime_running" &&
    checkpoint.terminalStatus === null &&
    checkpoint.lastTraceEventId === pause.traceEventId
    ? pause
    : undefined;
}

export type RunStopKind = Extract<RuntimeEvent, { readonly continuationRef: PayloadRef }>["type"];

export interface RunStop {
  readonly kind: RunStopKind;
  readonly continuationRef: PayloadRef;
  readonly authority: ProductAuthorityFence | null;
}

export const RUN_STOPS: {
  readonly [Kind in RunStopKind]: (checkpoint: RunCheckpoint) => Omit<RunStop, "kind"> | undefined;
} = {
  "runtime.handover_paused": (checkpoint) => activeHandoverPause(checkpoint),
  "runtime.suspended": ({ phase, terminalStatus, suspension }) =>
    suspension &&
    terminalStatus === null &&
    (phase === "awaiting_approval" || phase === "runtime_running")
      ? { continuationRef: suspension.continuationRef, authority: suspension.authority ?? null }
      : undefined,
};

export function latestRunStop(checkpoint: RunCheckpoint | undefined): RunStop | undefined {
  if (!checkpoint) return undefined;
  for (const kind of Object.keys(RUN_STOPS) as RunStopKind[]) {
    const stop = RUN_STOPS[kind](checkpoint);
    if (stop) return { kind, continuationRef: stop.continuationRef, authority: stop.authority };
  }
  return undefined;
}

export interface StoredRunCheckpoint {
  readonly queuedToolBatch?: import("./sandbox-execution-journal.js").SandboxQueuedToolBatch;
  readonly runId: RunId;
  readonly revision: number;
  readonly savedAt?: string;
  readonly checkpoint: RunCheckpoint;
}

export interface CompareAndSetRunCheckpointInput {
  readonly runId: RunId;
  readonly expectedRevision: number | null;
  readonly checkpoint: RunCheckpoint;
  readonly executionLease?: RunExecutionLeaseClaim;
}

export interface RunCheckpointStore {
  read(runId: RunId): Promise<StoredRunCheckpoint | undefined>;
  compareAndSet(input: CompareAndSetRunCheckpointInput): Promise<StoredRunCheckpoint>;
}

export function approvalPauseMs(checkpoint: RunCheckpoint | undefined, now: string): number {
  const suspension = checkpoint?.suspension;
  const earlier = suspension?.pausedMs ?? 0;
  if (!suspension?.suspendedAt) return earlier;
  const end = suspension.resumedAt ?? (checkpoint?.phase === "awaiting_approval" ? now : undefined);
  if (end === undefined) return earlier;
  return earlier + Math.max(0, Date.parse(end) - Date.parse(suspension.suspendedAt));
}

export function pausedDeadline(
  deadlineAt: string | undefined,
  checkpoint: RunCheckpoint | undefined,
  now: string,
): string | undefined {
  if (deadlineAt === undefined || !Number.isFinite(Date.parse(deadlineAt))) return deadlineAt;
  const paused = approvalPauseMs(checkpoint, now);
  return paused === 0 ? deadlineAt : new Date(Date.parse(deadlineAt) + paused).toISOString();
}

export function recoveryDeadline(
  round: { readonly startedAt: string; readonly deadlineAt: string },
  stored: Pick<StoredRunCheckpoint, "checkpoint" | "savedAt">,
  now: string,
): string {
  const firstRoundEnds = pausedDeadline(round.deadlineAt, stored.checkpoint, now) as string;
  if (stored.savedAt === undefined) return firstRoundEnds;
  const roundMs = Date.parse(round.deadlineAt) - Date.parse(round.startedAt);
  const lastStepEnds = new Date(Date.parse(stored.savedAt) + roundMs).toISOString();
  return lastStepEnds > firstRoundEnds ? lastStepEnds : firstRoundEnds;
}
