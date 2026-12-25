import type { AgentId, OwnerId, RunId } from "@himawari-agent/domain";
import type { RunEndingStorePort } from "./run-endings.js";

export const TOOL_CALL_OUTCOMES = ["succeeded", "failed", "not_dispatched", "unresolved"] as const;

export type ToolCallOutcome = (typeof TOOL_CALL_OUTCOMES)[number];

export interface ToolCallObservation {
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly runId: RunId;
  readonly toolCallId: string;
  readonly tool: string;
  readonly outcome: ToolCallOutcome;
  readonly errorCode: string | null;
  readonly durationMs: number | null;
  readonly occurredAt: string;
}

export interface FirstTextObservation {
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly runId: RunId;
  readonly firstTextAt: string;
}

export interface RunObservationStorePort extends RunEndingStorePort {
  recordToolCall(observation: ToolCallObservation): Promise<void>;
  recordFirstText(observation: FirstTextObservation): Promise<void>;
}

const NOT_DISPATCHED_ERROR_CODES = new Set([
  "WORKER_ADMISSION_CONFLICT",
  "WORKER_NOT_DISPATCHED",
  "RUNTIME_TOOL_CHECKPOINT_FAILED",
  "FILE_VERSION_CONFLICT",
]);

const UNRESOLVED_ERROR_CODES = new Set([
  "RUNTIME_TOOL_EXECUTION_UNRESOLVED",
  "WORKER_RESULT_RECONCILIATION_REQUIRED",
]);

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function word(value: unknown): string {
  return typeof value === "string" ? value : "";
}

export interface ToolResultOutcome {
  readonly outcome: ToolCallOutcome;
  readonly productOutcome: string;
  readonly errorCode: string;
  readonly execution: { readonly startedAt: string; readonly endedAt: string } | null;
  readonly displayImageRef: string | null;
}

export function toolResultOutcome(toolResult: unknown): ToolResultOutcome {
  const tool = record(toolResult);
  const details = record(record(tool["result"])["details"]);
  const errorCode = word(details["errorCode"]);
  const productOutcome = word(details["productOutcome"]);
  const dispatchState = word(details["dispatchState"]);
  const legacyNotDispatched = NOT_DISPATCHED_ERROR_CODES.has(errorCode);
  const notDispatched =
    dispatchState === "not_sent" || (dispatchState === "" && legacyNotDispatched);
  const unresolved =
    productOutcome === "result_unknown" ||
    (productOutcome === "succeeded" && notDispatched) ||
    (legacyNotDispatched && ["possibly_sent", "accepted"].includes(dispatchState)) ||
    (details["dispatchState"] !== undefined &&
      !["not_sent", "possibly_sent", "accepted"].includes(dispatchState)) ||
    UNRESOLVED_ERROR_CODES.has(errorCode);
  const failed = tool["isError"] === true || productOutcome === "failed" || errorCode.length > 0;
  const timing = record(details["executionTiming"]);
  const startedAt = word(timing["startedAt"]);
  const endedAt = word(timing["endedAt"]);
  const timed =
    Number.isFinite(Date.parse(startedAt)) &&
    Number.isFinite(Date.parse(endedAt)) &&
    Date.parse(endedAt) >= Date.parse(startedAt);
  return {
    outcome: unresolved
      ? "unresolved"
      : notDispatched
        ? "not_dispatched"
        : failed
          ? "failed"
          : "succeeded",
    productOutcome,
    errorCode,
    execution: timed ? { startedAt, endedAt } : null,
    displayImageRef: word(details["displayImageRef"]) || null,
  };
}
