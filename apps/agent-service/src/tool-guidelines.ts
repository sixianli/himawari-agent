import type { RuntimeToolDescriptor } from "@himawari-agent/application";
import {
  TOOL_GUIDELINE_LOOKING_BACK,
  TOOL_GUIDELINE_REMEMBERING,
  TOOL_GUIDELINE_REMINDING,
  TOOL_GUIDELINE_THE_WEB,
} from "@himawari-agent/prompt-catalog";

const GUIDELINES: readonly (readonly [string, readonly string[]])[] = [
  [TOOL_GUIDELINE_LOOKING_BACK.text, ["memory_open", "conversation_search", "memory_search"]],
  [
    TOOL_GUIDELINE_REMEMBERING.text,
    ["memory_create", "memory_update", "memory_delete", "memory_import"],
  ],
  [
    TOOL_GUIDELINE_REMINDING.text,
    ["reminder_create", "scheduled_task_create", "condition_task_create"],
  ],
  [TOOL_GUIDELINE_THE_WEB.text, ["web_search", "web_fetch", "browser"]],
];

const GUIDELINES_BY_TOOL: ReadonlyMap<string, readonly string[]> = new Map(
  [...new Set(GUIDELINES.flatMap(([, tools]) => tools))].map((tool) => [
    tool,
    GUIDELINES.filter(([, tools]) => tools.includes(tool)).map(([text]) => text),
  ]),
);

export function withToolGuidelines(
  descriptors: readonly RuntimeToolDescriptor[],
): RuntimeToolDescriptor[] {
  return descriptors.map((descriptor) => {
    const guidelines = GUIDELINES_BY_TOOL.get(descriptor.name);
    return guidelines && descriptor.definition === undefined
      ? { ...descriptor, promptGuidelines: guidelines }
      : descriptor;
  });
}
