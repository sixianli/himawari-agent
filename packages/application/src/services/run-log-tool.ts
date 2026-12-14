import { redactObservation } from "@himawari-agent/sensitive-capture";
import { TOOL_CALL_OUTCOMES, type ToolResultOutcome } from "../ports/run-observations.js";

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export interface RunLogTool {
  readonly toolCallId: string;
  readonly toolName: string;
  readonly arguments: unknown;
  readonly outcome: ToolResultOutcome | null;
}

function isOutcome(value: unknown): value is ToolResultOutcome {
  const outcome = record(value);
  return (
    (TOOL_CALL_OUTCOMES as readonly unknown[]).includes(outcome["outcome"]) &&
    typeof outcome["productOutcome"] === "string" &&
    typeof outcome["errorCode"] === "string"
  );
}

export async function runLogTool(
  envelope: Readonly<Record<string, unknown>>,
  read: (ref: string) => Promise<unknown>,
  options: { readonly ended: boolean; readonly arguments: boolean },
): Promise<RunLogTool | undefined> {
  const ended = options.ended;
  if (typeof envelope["toolCallId"] === "string" && typeof envelope["toolName"] === "string") {
    const toolCallId = envelope["toolCallId"];
    let args: unknown;
    if (!ended && options.arguments && typeof envelope["payloadRef"] === "string") {
      const content = record(await read(envelope["payloadRef"]))["content"];
      const call = Array.isArray(content)
        ? content
            .map(record)
            .find((part) => part["type"] === "toolCall" && part["id"] === toolCallId)
        : undefined;
      args = call ? redactObservation(call["arguments"]) : undefined;
    }
    return {
      toolCallId,
      toolName: envelope["toolName"],
      arguments: args,
      outcome: ended && isOutcome(envelope["outcome"]) ? envelope["outcome"] : null,
    };
  }
  return undefined;
}
