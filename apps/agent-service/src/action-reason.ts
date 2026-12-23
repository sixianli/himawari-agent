import {
  ACTION_REASON_CHARACTERS,
  type JsonObject,
  type RuntimeToolDescriptor,
  type RuntimeToolInvocation,
  type ToolActionRegistry,
  type ToolActionRow,
} from "@himawari-agent/application";
import { TOOL_ACTION_REASON } from "@himawari-agent/prompt-catalog";

export const ACTION_REASON_ARGUMENT = "why";

function listed(row: ToolActionRow | undefined): boolean {
  return row?.undo !== undefined && row.undo !== "not_listed";
}

function properties(parameters: JsonObject): JsonObject | undefined {
  const found = parameters["properties"];
  return found !== null && typeof found === "object" && !Array.isArray(found)
    ? (found as JsonObject)
    : undefined;
}

export function withActionReason(
  registry: Pick<ToolActionRegistry, "forTool">,
  descriptors: readonly RuntimeToolDescriptor[],
): RuntimeToolDescriptor[] {
  return descriptors.map((descriptor) => {
    if (descriptor.definition !== undefined || descriptor.capabilityHandleRef !== null)
      return descriptor;
    const existing = properties(descriptor.parameters);
    if (
      !existing ||
      ACTION_REASON_ARGUMENT in existing ||
      !listed(registry.forTool(descriptor.name))
    )
      return descriptor;
    return {
      ...descriptor,
      parameters: {
        ...descriptor.parameters,
        properties: {
          ...existing,
          [ACTION_REASON_ARGUMENT]: {
            type: "string",
            maxLength: ACTION_REASON_CHARACTERS,
            description: TOOL_ACTION_REASON.text,
          },
        },
      },
    };
  });
}

export function takeActionReason(
  registry: Pick<ToolActionRegistry, "forCapability">,
  invocation: RuntimeToolInvocation,
): RuntimeToolInvocation {
  if (
    invocation.capabilityHandleRef !== null ||
    !(ACTION_REASON_ARGUMENT in invocation.arguments) ||
    !listed(registry.forCapability(invocation.capabilityRef))
  )
    return invocation;
  const { [ACTION_REASON_ARGUMENT]: reason, ...rest } = invocation.arguments;
  const kept = typeof reason === "string" ? reason.replace(/\s+/gu, " ").trim() : "";
  const { actionReason: _previous, ...base } = invocation;
  return {
    ...base,
    arguments: rest,
    ...(kept.length > 0
      ? { actionReason: Array.from(kept).slice(0, ACTION_REASON_CHARACTERS).join("") }
      : {}),
  };
}
