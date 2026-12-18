import type { Context, Message } from "@earendil-works/pi-ai";
import { buildSessionProjection, convertToLlm } from "@earendil-works/pi-coding-agent";
import {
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

export function fullSummaryContext(input: {
  readonly lastRequest: Context | undefined;
  readonly since: readonly Message[];
  readonly keptMessages: number | undefined;
  readonly contextWindow: number;
  readonly maxTokens: number;
}): Context | undefined {
  const { lastRequest, since, keptMessages } = input;
  if (!lastRequest || keptMessages === undefined || since[0]?.role !== "assistant")
    return undefined;
  const history = [...lastRequest.messages, ...since];
  const instruction = [
    COMPACTION_SUMMARY_INSTRUCTION.text,
    renderPrompt(COMPACTION_SUMMARY_KEPT_NOTE, { count: String(keptMessages) }),
  ].join("\n\n");
  const estimated =
    approximateTokens(lastRequest.systemPrompt ?? "") +
    approximateTokens(JSON.stringify(lastRequest.tools ?? [])) +
    approximateTokens(instruction) +
    history.reduce((total, message) => total + approximateTokens(JSON.stringify(message)), 0);
  if (estimated + COMPACTION_REQUEST_ROOM_TOKENS + input.maxTokens > input.contextWindow)
    return undefined;
  return {
    ...lastRequest,
    messages: [
      ...history,
      { role: "user", content: instruction, timestamp: history.at(-1)?.timestamp ?? 0 },
    ],
  };
}

export const COMPACTION_TRIGGER_CAP_TOKENS = 150_000;
const PI_DEFAULT_RESERVE_TOKENS = 16_384;
const CLEARING_TO_COMPACTION_RATIO = 2 / 3;

export function compactionTriggerTokens(contextWindow: number): number | undefined {
  if (!Number.isSafeInteger(contextWindow) || contextWindow <= PI_DEFAULT_RESERVE_TOKENS)
    return undefined;
  return Math.min(COMPACTION_TRIGGER_CAP_TOKENS, contextWindow - PI_DEFAULT_RESERVE_TOKENS);
}

export function toolResultClearingTriggerTokens(contextWindow: number): number | undefined {
  const compaction = compactionTriggerTokens(contextWindow);
  return compaction === undefined
    ? undefined
    : Math.floor(compaction * CLEARING_TO_COMPACTION_RATIO);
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
