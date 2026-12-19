import type { RuntimeToolDescriptor } from "@himawari-agent/application";

export const TOOL_RESULT_RECALL_CAPABILITY_REF = "context.tool_result_get";
export const TOOL_SEARCH_CAPABILITY_REF = "context.tool_search";
export const RUNTIME_CONTEXT_EXECUTOR = "runtime_context";

export function toolResultRecallDescriptor(): RuntimeToolDescriptor {
  return {
    definition: "tool-result-recall",
    name: "tool_result_get",
    capabilityRef: TOOL_RESULT_RECALL_CAPABILITY_REF,
    capabilityHandleRef: null,
  };
}

export function toolSearchDescriptor(): RuntimeToolDescriptor {
  return {
    definition: "tool-search",
    name: "tool_search",
    capabilityRef: TOOL_SEARCH_CAPABILITY_REF,
    capabilityHandleRef: null,
  };
}
