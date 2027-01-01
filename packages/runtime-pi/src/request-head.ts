import { isDeepStrictEqual } from "node:util";
import {
  type Api,
  type Context,
  createInitialSystemMessage,
  getCurrentTools,
  type Model,
  type SystemMessage,
  type Tool,
  type TranscriptContext,
} from "@earendil-works/pi-ai";
import type { ContextWithSystemEvent, ToolDefinition } from "@earendil-works/pi-coding-agent";
import {
  localizeUtcInstants,
  type OwnerTimeZoneReader,
  ownerLocalTimestamp,
  type RuntimeProjection,
  splitSoul,
} from "@himawari-agent/application/runtime-port";
import {
  CHAT_CAPABILITIES_RUNTIME_ENVIRONMENT,
  CHAT_DEFERRED_TOOLS_HEADER,
  CHAT_LIVE_PICTURE,
  CHAT_SPEAK_BEFORE_TOOLS,
  CHAT_TOOL_GUIDELINES_HEADER,
  CHAT_TOOL_SNIPPETS_HEADER,
  CHAT_TURN_CONTEXT_PREFACE,
  CHAT_TURN_MATERIAL_RULES,
  CHAT_TURN_TIME,
  CHAT_TURN_TIME_ZONE_UNKNOWN,
  renderPrompt,
} from "@himawari-agent/prompt-catalog";
import { callRulesToAttach, saidInCall, sightRulesToAttach } from "./call-rules.js";
import { requestAfterCompaction } from "./idle-compaction.js";
import { withPictureNotes } from "./live-picture.js";
import { splitMemorySnapshot } from "./memory-snapshot-block.js";
import { compactionSettings } from "./rebuilt-session.js";
import {
  type RuntimeEnvironmentSending,
  splitRuntimeEnvironment,
} from "./runtime-environment-block.js";
import { skillChangesToAttach } from "./skill-changes.js";
import { soulToAttach } from "./soul-changes.js";
import { processIconsSection } from "./tool-activity.js";
import { isToolChange, requestTranscript } from "./tool-loadout.js";
import { toolPurpose } from "./tool-residency.js";
import { materialToAttach, sentMaterial, speakFirstReminder } from "./turn-material.js";

export type PiToolDefinitionText = Pick<
  ToolDefinition,
  | "name"
  | "label"
  | "description"
  | "parameters"
  | "promptSnippet"
  | "promptGuidelines"
  | "constrainedSampling"
>;

export function frozenToolText(definition: PiToolDefinitionText) {
  return {
    name: definition.name,
    label: definition.label,
    description: definition.description,
    parameters: definition.parameters,
    ...(definition.promptSnippet === undefined ? {} : { promptSnippet: definition.promptSnippet }),
    ...(definition.promptGuidelines === undefined
      ? {}
      : { promptGuidelines: definition.promptGuidelines }),
    ...(definition.constrainedSampling === undefined
      ? {}
      : { constrainedSampling: definition.constrainedSampling }),
  };
}

export function providerTool(
  definition: Pick<Tool, "name" | "description" | "parameters" | "constrainedSampling">,
): Tool {
  return {
    name: definition.name,
    description: definition.description,
    parameters: definition.parameters,
    ...(definition.constrainedSampling === undefined
      ? {}
      : { constrainedSampling: definition.constrainedSampling }),
  };
}

export function productSystemPrompt(
  systemInstruction: string,
  tools: readonly PiToolDefinitionText[],
  deferred: readonly PiToolDefinitionText[] = [],
): string {
  const snippets = tools.flatMap(({ name, promptSnippet }) =>
    promptSnippet ? [`- ${name}: ${promptSnippet}`] : [],
  );
  const guidelines = [
    ...new Set(
      tools.flatMap(({ promptGuidelines }) =>
        (promptGuidelines ?? []).map((guideline) => guideline.trim()).filter(Boolean),
      ),
    ),
  ];
  const { rest, soul } = splitSoul(systemInstruction);
  return [
    rest,
    CHAT_TURN_MATERIAL_RULES.text,
    ...(snippets.length > 0 ? [[CHAT_TOOL_SNIPPETS_HEADER.text, ...snippets].join("\n")] : []),
    ...(guidelines.length > 0
      ? [
          [
            CHAT_TOOL_GUIDELINES_HEADER.text,
            ...guidelines.map((guideline) => `- ${guideline}`),
          ].join("\n"),
        ]
      : []),
    ...(deferred.length > 0
      ? [
          [
            CHAT_DEFERRED_TOOLS_HEADER.text,
            ...deferred.map((tool) => `- ${tool.name}: ${toolPurpose(tool)}`),
          ].join("\n"),
        ]
      : []),
    ...processIconsSection(tools),
    ...(soul === undefined ? [] : [soul]),
  ].join("\n\n");
}

function localWeekday(occurredAt: string, timeZone: string): string {
  return new Intl.DateTimeFormat("zh-CN", { timeZone, weekday: "long" }).format(
    new Date(occurredAt),
  );
}

function turnTime(occurredAt: string, zone: OwnerTimeZoneReader): string {
  const timeZone = zone.current();
  const time = ownerLocalTimestamp(occurredAt, timeZone);
  const weekday = localWeekday(occurredAt, timeZone);
  return zone.known()
    ? renderPrompt(CHAT_TURN_TIME, { timeZone, localTime: time, weekday })
    : renderPrompt(CHAT_TURN_TIME_ZONE_UNKNOWN, { utcTime: time, weekday });
}

export function environmentSending(
  systemPrompt: string,
  timeZone: string,
): RuntimeEnvironmentSending {
  return {
    timeZone,
    bySection: systemPrompt.includes(CHAT_CAPABILITIES_RUNTIME_ENVIRONMENT.text),
  };
}

export function turnPrompt(
  projection: RuntimeProjection,
  zone: OwnerTimeZoneReader,
  systemPrompt: string,
): string {
  const timeZone = zone.current();
  const { blocks: withoutEnvironment, environment } = splitRuntimeEnvironment(
    projection,
    environmentSending(systemPrompt, timeZone),
  );
  const { blocks, snapshot, changes } = splitMemorySnapshot({
    ...projection,
    contextBlocks: withoutEnvironment,
  });
  const onlyChanged = systemPrompt.includes(CHAT_TURN_MATERIAL_RULES.text);
  const material = onlyChanged
    ? materialToAttach(blocks, projection.nativeHistory?.messages ?? [], timeZone)
    : blocks.map((block) => sentMaterial(block, timeZone));
  const skills = skillChangesToAttach({
    current: projection.systemInstruction,
    frozen: systemPrompt,
    messages: projection.nativeHistory?.messages ?? [],
  });
  const soul = soulToAttach({
    current: projection.systemInstruction,
    frozen: systemPrompt,
    messages: projection.nativeHistory?.messages ?? [],
  });
  const { content: words, from, livePicture } = projection.prompt;
  const history = projection.nativeHistory?.messages ?? [];
  const reminder =
    from !== "outside" && systemPrompt.includes(CHAT_SPEAK_BEFORE_TOOLS) && !saidInCall(words)
      ? speakFirstReminder(history)
      : undefined;
  const callRules = from === "outside" ? undefined : callRulesToAttach(words, history);
  const sightRules = livePicture ? sightRulesToAttach(history) : undefined;
  return [
    "<himawari-context>",
    ...(onlyChanged ? [] : [CHAT_TURN_CONTEXT_PREFACE.text]),
    turnTime(projection.prompt.occurredAt, zone),
    ...(snapshot ? [sentMaterial(snapshot, timeZone)] : []),
    ...material,
    ...(skills === undefined ? [] : [skills]),
    ...(soul === undefined ? [] : [soul]),
    ...(changes ? [sentMaterial(changes, timeZone)] : []),
    ...(environment ? [environment] : []),
    ...(reminder === undefined ? [] : [reminder]),
    "</himawari-context>",
    "",
    ...(callRules === undefined ? [] : [callRules, ""]),
    ...(sightRules === undefined ? [] : [sightRules, ""]),
    ...(from === "outside"
      ? ["<outside-events>", localizeUtcInstants(words, timeZone), "</outside-events>"]
      : ["<owner-message>", words, "</owner-message>"]),
    ...(livePicture ? ["", withPictureNotes(CHAT_LIVE_PICTURE.text, [livePicture])] : []),
  ].join("\n");
}

export function frozenHead(systemPrompt: string, tools: Tool[]): SystemMessage {
  return (
    createInitialSystemMessage(systemPrompt, tools) ?? {
      role: "system",
      content: "",
      timestamp: 0,
    }
  );
}

export function himawariRequestHead(
  messages: ContextWithSystemEvent["messages"],
  head: SystemMessage,
): ContextWithSystemEvent["messages"] | undefined {
  return requestTranscript(messages, head);
}

export function himawariRequestContext(
  requested: TranscriptContext,
  head: SystemMessage,
): Context | undefined {
  const [first, ...rest] = requested.messages;
  if (!isDeepStrictEqual(first, head)) return undefined;
  if (rest.some((message) => message.role === "system" && !isToolChange(message))) return undefined;
  const systemPrompt = typeof head.content === "string" ? head.content : "";
  return { systemPrompt, tools: head.toolsAdded ?? [], messages: rest };
}

export function himawariSummaryContext(requested: TranscriptContext): Context | undefined {
  if (getCurrentTools(requested.messages).length > 0) return undefined;
  const [first, ...rest] = requested.messages;
  if (first?.role !== "system" || typeof first.content !== "string") return undefined;
  return {
    systemPrompt: first.content,
    tools: [],
    messages: rest.filter((message) => message.role !== "system"),
  };
}

export function requestWithHistory(
  model: Model<Api>,
  lastRequest: Context,
  history: readonly unknown[],
): Context {
  return requestAfterCompaction(
    lastRequest,
    history,
    compactionSettings(model).getCompactionKeepRecentTokens(model),
  );
}
