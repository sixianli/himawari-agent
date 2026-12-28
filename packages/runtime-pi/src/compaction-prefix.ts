import type { AssistantMessage, Context, Message } from "@earendil-works/pi-ai";
import { buildSessionProjection, convertToLlm } from "@earendil-works/pi-coding-agent";
import {
  COMPACTION_SUMMARY_CLOSING,
  COMPACTION_SUMMARY_INSTRUCTION,
  COMPACTION_SUMMARY_KEPT_NOTE,
  renderPrompt,
} from "@himawari-agent/prompt-catalog";

export function keptMessageCount(
  branchEntries: Parameters<typeof buildSessionProjection>[0],
  firstKeptEntryId: string,
): number | undefined {
  const { entries } = buildSessionProjection(branchEntries);
  const cut = entries.findIndex((entry) => entry.sourceEntry.id === firstKeptEntryId);
  if (cut <= 0) return undefined;
  return convertToLlm(entries.slice(cut).flatMap((entry) => entry.messages)).filter(
    (message) => message.role !== "system",
  ).length;
}

const COMPACTION_REQUEST_ROOM_TOKENS = 4096;

export function approximateTokens(text: string): number {
  let ascii = 0;
  for (let index = 0; index < text.length; index++) if (text.charCodeAt(index) < 128) ascii++;
  return Math.ceil(ascii / 3 + (text.length - ascii) / 1.2);
}

function messageTokens(messages: readonly Message[]): number {
  return messages.reduce((total, message) => total + approximateTokens(JSON.stringify(message)), 0);
}

function contextTokens(request: Context): number {
  return (
    approximateTokens(request.systemPrompt ?? "") +
    approximateTokens(JSON.stringify(request.tools ?? [])) +
    messageTokens(request.messages)
  );
}

export function fullSummaryContext(input: {
  readonly lastRequest: Context | undefined;
  readonly since: readonly Message[];
  readonly keptMessages: number | undefined;
  readonly measuredTokens?: number;
  readonly contextWindow: number;
  readonly maxTokens: number;
}): Context | undefined {
  const { lastRequest, since } = input;
  if (!lastRequest || since[0]?.role !== "assistant") return undefined;
  return summaryRequestOf({
    ...input,
    ...(input.measuredTokens === undefined
      ? {}
      : { requestTokens: input.measuredTokens + messageTokens(since) }),
    request: { ...lastRequest, messages: [...lastRequest.messages, ...since] },
  });
}

export function summaryRequestOf(input: {
  readonly request: Context;
  readonly requestTokens?: number;
  readonly notes?: readonly string[];
  readonly keptMessages: number | undefined;
  readonly contextWindow: number;
  readonly maxTokens: number;
}): Context | undefined {
  const { request, keptMessages } = input;
  if (keptMessages === undefined) return undefined;
  const instruction = [
    COMPACTION_SUMMARY_INSTRUCTION.text,
    renderPrompt(COMPACTION_SUMMARY_KEPT_NOTE, { count: String(keptMessages) }),
    ...(input.notes ?? []),
  ].join("\n\n");
  const estimated =
    (input.requestTokens ?? contextTokens(request)) + approximateTokens(instruction);
  if (estimated + COMPACTION_REQUEST_ROOM_TOKENS + input.maxTokens > input.contextWindow)
    return undefined;
  return {
    ...request,
    messages: [
      ...request.messages,
      { role: "user", content: instruction, timestamp: request.messages.at(-1)?.timestamp ?? 0 },
    ],
  };
}

export function closedSummary(summary: string): string {
  return `${summary}\n\n${COMPACTION_SUMMARY_CLOSING.text}`;
}

export function summaryReply(
  reply: AssistantMessage,
): { readonly summary: string } | { readonly failure: string } {
  if (reply.stopReason === "error" || reply.stopReason === "aborted")
    return { failure: reply.errorMessage ?? reply.stopReason };
  if (reply.stopReason === "length") return { failure: "summary_hit_token_cap" };
  if (reply.content.some((block) => block.type === "toolCall"))
    return { failure: "summary_called_a_tool" };
  const summary = reply.content
    .flatMap((block) => (block.type === "text" ? [block.text] : []))
    .join("")
    .trim();
  return summary.length === 0 ? { failure: "summary_empty" } : { summary: closedSummary(summary) };
}

export const COMPACTION_TRIGGER_CAP_TOKENS = 300_000;
const PI_DEFAULT_RESERVE_TOKENS = 16_384;
const IDLE_TO_MID_CHAT_RATIO = 1 / 2;
const AHEAD_TO_MID_CHAT_RATIO = 4 / 5;
const CLEARING_TO_IDLE_RATIO = 2 / 3;

export function windowFullTokens(contextWindow: number): number | undefined {
  if (!Number.isSafeInteger(contextWindow) || contextWindow <= PI_DEFAULT_RESERVE_TOKENS)
    return undefined;
  return contextWindow - PI_DEFAULT_RESERVE_TOKENS;
}

export function compactionTriggerTokens(contextWindow: number): number | undefined {
  const full = windowFullTokens(contextWindow);
  return full === undefined ? undefined : Math.min(COMPACTION_TRIGGER_CAP_TOKENS, full);
}

export function aheadCompactionTokens(contextWindow: number): number | undefined {
  const midChat = compactionTriggerTokens(contextWindow);
  return midChat === undefined ? undefined : Math.floor(midChat * AHEAD_TO_MID_CHAT_RATIO);
}

export function idleCompactionTokens(contextWindow: number): number | undefined {
  const midChat = compactionTriggerTokens(contextWindow);
  return midChat === undefined ? undefined : Math.floor(midChat * IDLE_TO_MID_CHAT_RATIO);
}

export function toolResultClearingTriggerTokens(contextWindow: number): number | undefined {
  const idle = idleCompactionTokens(contextWindow);
  return idle === undefined ? undefined : Math.floor(idle * CLEARING_TO_IDLE_RATIO);
}

export function compactionModelOverrides(model: {
  readonly provider: string;
  readonly id: string;
  readonly contextWindow: number;
}): Record<string, { reserveTokens: number }> {
  if (!Number.isSafeInteger(model.contextWindow) || model.contextWindow <= 0) return {};
  if (model.contextWindow - PI_DEFAULT_RESERVE_TOKENS <= COMPACTION_TRIGGER_CAP_TOKENS) return {};
  return {
    [`${model.provider}/${model.id}`]: {
      reserveTokens: model.contextWindow - COMPACTION_TRIGGER_CAP_TOKENS,
    },
  };
}
