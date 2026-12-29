import type { RuntimeEvent } from "@himawari-agent/application";
import type {
  RunObservationStorePort,
  ToolCallObservation,
} from "@himawari-agent/application/run-observations";

type OwnerId = ToolCallObservation["ownerId"];
type AgentId = ToolCallObservation["agentId"];
type RunId = ToolCallObservation["runId"];

const REMEMBERED_TOOL_CALLS = 512;
const REMEMBERED_RUNS = 256;

export interface RunObservationRecording {
  readonly store: Pick<RunObservationStorePort, "recordToolCall" | "recordFirstText">;
  readonly onFailure: (error: unknown) => void;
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

export function observeRunEvents(input: {
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly recording: RunObservationRecording;
}): (event: RuntimeEvent) => Promise<void> {
  const toolCallsStartedAt = new Map<string, string>();
  const runsWithText = new Map<RunId, true>();
  const keep = async (work: () => Promise<void>) => {
    try {
      await work();
    } catch (error) {
      input.recording.onFailure(error);
    }
  };
  return async (event) => {
    if (event.type === "runtime.tool_intent") {
      remember(
        toolCallsStartedAt,
        `${event.runId}\u0000${event.toolCallId}`,
        event.occurredAt,
        REMEMBERED_TOOL_CALLS,
      );
      return;
    }
    if (event.type === "runtime.tool_result") {
      const key = `${event.runId}\u0000${event.toolCallId}`;
      const startedAt = toolCallsStartedAt.get(key);
      toolCallsStartedAt.delete(key);
      const execution = event.outcome.execution;
      await keep(() =>
        input.recording.store.recordToolCall({
          ownerId: input.ownerId,
          agentId: input.agentId,
          runId: event.runId,
          toolCallId: event.toolCallId,
          tool: event.toolName,
          outcome: event.outcome.outcome,
          errorCode: event.outcome.errorCode || null,
          durationMs: execution
            ? elapsedMs(execution.startedAt, execution.endedAt)
            : elapsedMs(startedAt, event.occurredAt),
          occurredAt: event.occurredAt,
        }),
      );
      return;
    }
    if (
      event.type === "runtime.message" &&
      event.role === "assistant" &&
      event.progress?.outputBoundary?.kind === "text" &&
      !runsWithText.has(event.runId)
    ) {
      remember(runsWithText, event.runId, true, REMEMBERED_RUNS);
      await keep(() =>
        input.recording.store.recordFirstText({
          ownerId: input.ownerId,
          agentId: input.agentId,
          runId: event.runId,
          firstTextAt: event.occurredAt,
        }),
      );
    }
  };
}
