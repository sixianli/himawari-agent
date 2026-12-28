import type { RuntimeToolDescriptor } from "@himawari-agent/application";
import {
  TOOL_TASK_CANCEL,
  TOOL_TASK_CURSOR,
  TOOL_TASK_LIMIT,
  TOOL_TASK_OUTPUT,
  TOOL_TASK_RESOURCE_REF,
  TOOL_TASK_STATUS,
} from "@himawari-agent/prompt-catalog";

export const MANAGED_TASK_ACTIONS = ["status", "output", "cancel"] as const;
export function managedTaskDescriptors(): RuntimeToolDescriptor[] {
  return MANAGED_TASK_ACTIONS.map((action) => ({
    capabilityRef: `execution.task.${action}`,
    capabilityHandleRef: null,
    name: `background_task_${action}`,
    description:
      action === "status"
        ? TOOL_TASK_STATUS.text
        : action === "output"
          ? TOOL_TASK_OUTPUT.text
          : TOOL_TASK_CANCEL.text,
    parameters: {
      type: "object",
      properties: {
        resourceRef: { type: "string", description: TOOL_TASK_RESOURCE_REF.text },
        ...(action === "output"
          ? {
              cursor: { type: ["string", "null"], description: TOOL_TASK_CURSOR.text },
              limit: {
                type: "integer",
                minimum: 1,
                maximum: 32768,
                description: TOOL_TASK_LIMIT.text,
              },
            }
          : {}),
      },
      required: ["resourceRef"],
      additionalProperties: false,
    },
  }));
}
