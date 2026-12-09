import type { RuntimeProjectionCapture, RuntimeProjectionPort } from "@himawari-agent/application";
import {
  type RunObservationStorePort,
  type ToolCallObservation,
  toolResultOutcome,
} from "@himawari-agent/application/run-observations";

type OwnerId = ToolCallObservation["ownerId"];
type AgentId = ToolCallObservation["agentId"];
type RunId = ToolCallObservation["runId"];

const REMEMBERED_TOOL_CALLS = 512;
const REMEMBERED_RUNS = 256;

export interface RunObservationRecording {
  readonly store: RunObservationStorePort;
  readonly onFailure: (error: unknown) => void;
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function remember<K, V>(map: Map<K, V>, key: K, value: V, limit: number): void {
  map.delete(key);
  map.set(key, value);
  if (map.size > limit) {
    const oldest = map.keys().next();
    if (!oldest.done) map.delete(oldest.value);
  }
}

function elapsedMs(from: string | undefined, to: string): number | null {
  if (from === undefined) return null;
  const elapsed = Date.parse(to) - Date.parse(from);
  return Number.isFinite(elapsed) && elapsed >= 0 ? Math.round(elapsed) : null;
}

export function observeRunCaptures<P extends Pick<RuntimeProjectionPort, "capture">>(
  projection: P,
  input: {
    readonly ownerId: OwnerId;
    readonly agentId: AgentId;
    readonly recording: RunObservationRecording;
    readonly now: () => string;
  },
): P {
  const toolCallsStartedAt = new Map<string, string>();
  const runsWithText = new Map<RunId, true>();
  const keep = async (work: () => Promise<void>) => {
    try {
      await work();
    } catch (error) {
      input.recording.onFailure(error);
    }
  };
  const observe = async (capture: RuntimeProjectionCapture, at: string) => {
    const value = record(capture.value);
    const toolCallId = value["toolCallId"];
    const tool = value["toolName"];
    if (capture.kind === "tool_intent" && typeof toolCallId === "string") {
      remember(
        toolCallsStartedAt,
        `${capture.runId}\u0000${toolCallId}`,
        at,
        REMEMBERED_TOOL_CALLS,
      );
      return;
    }
    if (
      capture.kind === "tool_result" &&
      typeof toolCallId === "string" &&
      typeof tool === "string"
    ) {
      const key = `${capture.runId}\u0000${toolCallId}`;
      const judged = toolResultOutcome(value);
      const startedAt = toolCallsStartedAt.get(key);
      toolCallsStartedAt.delete(key);
      await keep(() =>
        input.recording.store.recordToolCall({
          ownerId: input.ownerId,
          agentId: input.agentId,
          runId: capture.runId,
          toolCallId,
          tool,
          outcome: judged.outcome,
          durationMs: judged.execution
            ? elapsedMs(judged.execution.startedAt, judged.execution.endedAt)
            : elapsedMs(startedAt, at),
          occurredAt: at,
        }),
      );
      return;
    }
    if (
      capture.kind === "message" &&
      value["role"] === "assistant" &&
      record(value["outputBoundary"])["kind"] === "text" &&
      !runsWithText.has(capture.runId)
    ) {
      remember(runsWithText, capture.runId, true, REMEMBERED_RUNS);
      await keep(() =>
        input.recording.store.recordFirstText({
          ownerId: input.ownerId,
          agentId: input.agentId,
          runId: capture.runId,
          firstTextAt: at,
        }),
      );
    }
  };
  return Object.assign(Object.create(projection) as P, {
    capture: async (capture: RuntimeProjectionCapture) => {
      const at = input.now();
      const ref = await projection.capture(capture);
      await observe(capture, at);
      return ref;
    },
  });
}
