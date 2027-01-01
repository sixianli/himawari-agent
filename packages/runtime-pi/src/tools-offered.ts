import type {
  RuntimeToolDescriptor,
  ToolFailureCode,
} from "@himawari-agent/application/runtime-port";
import type { RestoredPiToolBatch } from "./pi-tool-batch-continuation.js";

export function showsWebPages(descriptor: RuntimeToolDescriptor): boolean {
  return "showsWebPages" in descriptor && descriptor.showsWebPages === true;
}

export const TOOL_NOT_LOADED_DETAILS = Object.freeze({
  productOutcome: "failed",
  dispatchState: "not_sent",
  errorCode: "TOOL_NOT_LOADED" satisfies ToolFailureCode,
});

export const RETIRED_TOOL_CAPABILITY_REF = "runtime.tool.retired";

export const RETIRED_TOOL_REASON = "TOOL_RETIRED" satisfies ToolFailureCode;

export function withRetiredTools(
  offered: readonly RuntimeToolDescriptor[],
  frozenTools: string,
): readonly RuntimeToolDescriptor[] {
  const frozen = JSON.parse(frozenTools) as Pick<
    Extract<RuntimeToolDescriptor, { readonly description: string }>,
    "name" | "description" | "parameters"
  >[];
  const byName = new Map(offered.map((descriptor) => [descriptor.name as string, descriptor]));
  if (frozen.every(({ name }) => byName.has(name))) return offered;
  const frozenNames = new Set(frozen.map(({ name }) => name));
  return [
    ...frozen.map(
      ({ name, description, parameters }): RuntimeToolDescriptor =>
        byName.get(name) ?? {
          name,
          description,
          parameters,
          capabilityRef: RETIRED_TOOL_CAPABILITY_REF,
          executionMode: "parallel",
        },
    ),
    ...offered.filter(({ name }) => !frozenNames.has(name)),
  ];
}

export function offersWaitingTool(
  descriptors: readonly RuntimeToolDescriptor[],
  batch: RestoredPiToolBatch,
): boolean {
  const waiting = batch.assistant.content.find(
    (part) => part.type === "toolCall" && part.id === batch.waitingToolCallId,
  );
  return waiting?.type === "toolCall" && descriptors.some(({ name }) => name === waiting.name);
}
