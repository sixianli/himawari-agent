import {
  type AgentId,
  ApplicationPortError,
  type ClockPort,
  type OwnerId,
  PORT_ERROR_CODES,
  type RunLifecyclePort,
  type RunReconciliationCandidate,
  type RunReconciliationPort,
} from "@himawari-agent/application";
import type { ProductionRunReconciler } from "./production-run-dispatcher.js";

export function createProductionRunReconciler(options: {
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly runs: Pick<RunLifecyclePort, "readRun">;
  readonly recovery: RunReconciliationPort;
  readonly clock: ClockPort;
  readonly settleExpired?: (candidate: RunReconciliationCandidate) => Promise<boolean>;
  readonly onAbandoned?: (runId: RunReconciliationCandidate["runId"]) => void;
}): ProductionRunReconciler {
  const conclude = async ({
    candidate,
    reasonCode,
    executionLease,
  }: Parameters<ProductionRunReconciler>[0]): Promise<boolean> => {
    if (candidate.ownerId !== options.ownerId || candidate.agentId !== options.agentId)
      throw new ApplicationPortError(PORT_ERROR_CODES.NOT_AUTHORITATIVE, "Recovery scope mismatch");
    const current = await options.runs.readRun(candidate.runId);
    if (!current)
      throw new ApplicationPortError(PORT_ERROR_CODES.NOT_FOUND, "Recovery Run missing");
    if (["completed", "failed", "cancelled"].includes(current.run.status)) return false;
    if (!executionLease && (await options.settleExpired?.(candidate))) return true;
    if (reasonCode === "RUN_EXECUTION_FAILED_WITHOUT_RESULT") {
      try {
        const failed = await options.recovery.failUnstarted({
          runId: candidate.runId,
          expectedRunRevision: current.revision,
          expectedLeaseRevision: executionLease?.revision ?? candidate.leaseRevision,
          ...(executionLease ? { executionLeaseId: executionLease.executionLeaseId } : {}),
          reasonCode,
          at: options.clock.now(),
        });
        if (failed.settled) return true;
      } catch (error) {
        if (!(error instanceof ApplicationPortError && error.code === PORT_ERROR_CODES.CONFLICT))
          throw error;
      }
    }
    await options.recovery.quarantine({
      runId: candidate.runId,
      expectedRunRevision: current.revision,
      expectedLeaseRevision: executionLease?.revision ?? candidate.leaseRevision,
      ...(executionLease ? { executionLeaseId: executionLease.executionLeaseId } : {}),
      reasonCode,
      at: options.clock.now(),
    });
    return true;
  };
  const abandoned = new Set<string>();
  return async (input) => {
    const { runId } = input.candidate;
    if (!(await conclude(input)) || abandoned.has(runId)) return;
    abandoned.add(runId);
    options.onAbandoned?.(runId);
  };
}
