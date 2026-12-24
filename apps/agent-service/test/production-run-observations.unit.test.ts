import type { RuntimeEvent } from "@himawari-agent/application";
import type { ToolCallObservation } from "@himawari-agent/application/run-observations";
import { describe, expect, it } from "vitest";
import { observeRunEvents } from "../src/production-run-observations.js";

function toolResult(toolCallId: string, outcome: Record<string, unknown>): RuntimeEvent {
  return {
    type: "runtime.tool_result",
    runId: "run-1",
    capabilityRef: "context.tool_result_get",
    toolCallId,
    toolName: "tool_result_get",
    outcome: { productOutcome: "", execution: null, displayImageRef: null, ...outcome },
    occurredAt: "2026-12-18T00:00:01.000Z",
  } as unknown as RuntimeEvent;
}

describe("tool calls are recorded with the error code the tool returned", () => {
  it("keeps the code of a call stopped before it ran and leaves a successful call without one", async () => {
    const recorded: ToolCallObservation[] = [];
    const observe = observeRunEvents({
      ownerId: "o" as never,
      agentId: "a" as never,
      recording: {
        store: {
          recordToolCall: async (observation) => {
            recorded.push(observation);
          },
          recordFirstText: async () => {},
        },
        onFailure: (error) => {
          throw error;
        },
      },
    });
    await observe(
      toolResult("rejected", { outcome: "not_dispatched", errorCode: "TOOL_REJECTED_BEFORE_RUN" }),
    );
    await observe(toolResult("ok", { outcome: "succeeded", errorCode: "" }));
    expect(
      recorded.map(({ toolCallId, outcome, errorCode }) => [toolCallId, outcome, errorCode]),
    ).toEqual([
      ["rejected", "not_dispatched", "TOOL_REJECTED_BEFORE_RUN"],
      ["ok", "succeeded", null],
    ]);
  });
});
