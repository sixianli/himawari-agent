import type { RunId } from "@himawari-agent/domain";
import { ApplicationPortError, type CausationId, PORT_ERROR_CODES } from "../ports/common.js";
import type { TraceStorePort } from "../ports/observability.js";
import type { RecordTraceInput } from "./session-trace-recorder.js";

const TOOL_PLACE_EVENT_PREFIX = "runtime.tool_place.";

export const OWNER_MAC_PLACE = "mac_chrome";
export const OWNER_MAC_PLACE_RECORD_NAME = `${TOOL_PLACE_EVENT_PREFIX}${OWNER_MAC_PLACE}`;
export const OWNER_MAC_TITLE_RECORD_NAME = "runtime.tool_title.mac_chrome";

export const OWN_COMPUTER_PLACE = "own_computer";

export type ToolPlace = typeof OWNER_MAC_PLACE | typeof OWN_COMPUTER_PLACE;

export interface ToolPlaceMark {
  readonly runId: RunId;
  readonly toolCallId: string;
  readonly place: ToolPlace;
}

export function isToolPlaceEvent(eventType: string): boolean {
  return eventType.startsWith(TOOL_PLACE_EVENT_PREFIX);
}

export function toolPlaceRecorder(dependencies: {
  readonly trace: Pick<TraceStorePort, "readRun">;
  readonly record: (input: RecordTraceInput) => Promise<unknown>;
}): (mark: ToolPlaceMark) => Promise<void> {
  return async ({ runId, toolCallId, place }) => {
    const [first] = await dependencies.trace.readRun(runId, 0, 1);
    if (!first) throw new ApplicationPortError(PORT_ERROR_CODES.NOT_FOUND, "TOOL_PLACE_RUN");
    await dependencies.record({
      ownerId: first.ownerId,
      agentId: first.agentId,
      sessionId: first.sessionId,
      threadId: first.threadId,
      runId,
      turnId: null,
      parentEventId: null,
      causationId: toolCallId as CausationId,
      correlationId: first.correlationId,
      actorId: "agent-service",
      dataClassification: first.dataClassification,
      eventType: `${TOOL_PLACE_EVENT_PREFIX}${place}`,
    });
  };
}
