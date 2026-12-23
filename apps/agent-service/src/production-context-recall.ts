import type { RuntimeToolDescriptor } from "@himawari-agent/application";

export const TOOL_RESULT_RECALL_CAPABILITY_REF = "context.tool_result_get";
export const TOOL_SEARCH_CAPABILITY_REF = "context.tool_search";
export const OWNER_TELL_CAPABILITY_REF = "context.owner_tell";
export const RUNTIME_CONTEXT_EXECUTOR = "runtime_context";

export function ownerTellDescriptor(): RuntimeToolDescriptor {
  return {
    definition: "owner-tell",
    name: "user_tell",
    capabilityRef: OWNER_TELL_CAPABILITY_REF,
    capabilityHandleRef: null,
  };
}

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
