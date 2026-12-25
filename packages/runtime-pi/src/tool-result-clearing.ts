import type { ImageContent, TextContent, ToolResultMessage } from "@earendil-works/pi-ai";
import {
  renderPrompt,
  TOOL_RESULT_CLEARED_PLACEHOLDER,
  TOOL_RESULT_RECALL_NOT_FOUND,
} from "@himawari-agent/prompt-catalog";
import { namesRememberedValue } from "@himawari-agent/sensitive-capture";
import { RETENTION_WHEN_UNSTATED_MS } from "./cache-keepalive.js";
import { CLEARED_IN_HISTORY, clearedBefore } from "./cleared-in-history.js";
import { approximateTokens } from "./compaction-prefix.js";
import { summaryPoint } from "./history-kept-since.js";
import { TOOL_RESULT_RECALL_TOOL_NAME, toolResultSegment } from "./tool-result-segments.js";
import {
  clearRecalledConversations,
  type RecalledConversations,
  recalledConversations,
} from "./turn-material.js";

export { CLEARED_IN_HISTORY, TOOL_RESULT_RECALL_TOOL_NAME };

export interface ToolResultClearingSettings {
  readonly triggerTokens: number;
  readonly compactionTokens: number;
  readonly keepToolUses: number;
  readonly keepToolNames: ReadonlySet<string>;
  readonly model: { readonly provider: string; readonly id: string };
  readonly cacheKeptWarmUntil?: number;
}

export const DEFAULT_KEEP_TOOL_USES = 3;
const IMAGE_TOKENS = 1_600;
const FIVE_MINUTE_TIER_MS = 5 * 60_000;
const ONE_HOUR_TIER_MS = 60 * 60_000;

type ClearableMessage = { readonly role: string; readonly timestamp?: unknown };

function isToolResult(message: ClearableMessage): message is ToolResultMessage {
  return (
    message.role === "toolResult" &&
    typeof (message as Partial<ToolResultMessage>).toolCallId === "string" &&
    typeof (message as Partial<ToolResultMessage>).toolName === "string" &&
    Array.isArray((message as Partial<ToolResultMessage>).content)
  );
}

function usageOf(message: ClearableMessage): Record<string, unknown> | undefined {
  if (message.role !== "assistant") return undefined;
  const usage = (message as { usage?: unknown }).usage;
  return typeof usage === "object" && usage !== null
    ? (usage as Record<string, unknown>)
    : undefined;
}

function count(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function usageTokens(message: ClearableMessage): number | undefined {
  const usage = usageOf(message);
  if (!usage) return undefined;
  const total = ["input", "cacheRead", "cacheWrite"].reduce(
    (sum, key) => sum + (count(usage[key]) ?? 0),
    0,
  );
  return total > 0 ? total : undefined;
}

function timestampOf(message: ClearableMessage): number | undefined {
  return typeof message.timestamp === "number" && Number.isFinite(message.timestamp)
    ? message.timestamp
    : undefined;
}

function blockTokens(block: unknown): number {
  if (typeof block !== "object" || block === null) return approximateTokens(String(block));
  const { type, text } = block as { readonly type?: unknown; readonly text?: unknown };
  if (type === "image") return IMAGE_TOKENS;
  return approximateTokens(typeof text === "string" ? text : (JSON.stringify(block) ?? ""));
}

export function contentTokens(content: readonly (TextContent | ImageContent)[]): number {
  return content.reduce((total, block) => total + blockTokens(block), 0);
}

function textsOf(message: ToolResultMessage): string[] {
  return message.content.flatMap((block) => {
    const text = (block as { readonly text?: unknown } | null)?.text;
    return typeof text === "string" ? [text] : [];
  });
}

function messageTokens(message: ClearableMessage): number {
  if (isToolResult(message)) return contentTokens(message.content);
  return approximateTokens(JSON.stringify(message) ?? "");
}

interface ModelCall {
  readonly at: number | undefined;
  readonly provider: string | undefined;
  readonly model: string | undefined;
  readonly retentionMs: number;
  readonly stopReason: unknown;
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function sameModel(
  left: { readonly provider: string | undefined; readonly model: string | undefined },
  right: { readonly provider: string | undefined; readonly model: string | undefined },
): boolean {
  return (
    left.provider === undefined ||
    right.provider === undefined ||
    left.model === undefined ||
    right.model === undefined ||
    (left.provider === right.provider && left.model === right.model)
  );
}

function modelCall(message: ClearableMessage, previous: ModelCall | undefined): ModelCall {
  const fields = message as { provider?: unknown; model?: unknown; stopReason?: unknown };
  const usage = usageOf(message) ?? {};
  const call = {
    at: timestampOf(message),
    provider: text(fields.provider),
    model: text(fields.model),
    stopReason: fields.stopReason,
  };
  const oneHour = count(usage["cacheWrite1h"]);
  const written = count(usage["cacheWrite"]) ?? 0;
  const retentionMs =
    oneHour === undefined
      ? RETENTION_WHEN_UNSTATED_MS
      : oneHour > 0
        ? ONE_HOUR_TIER_MS
        : written > 0
          ? FIVE_MINUTE_TIER_MS
          : previous && sameModel(previous, call)
            ? previous.retentionMs
            : RETENTION_WHEN_UNSTATED_MS;
  return { ...call, retentionMs };
}

function placeholderTokens(message: ToolResultMessage): number {
  return contentTokens(clearedToolResultPlaceholder(message).content);
}

interface Clearable {
  readonly key: string;
  readonly toolName: string | undefined;
  readonly turn: number;
  readonly saves: () => number;
  readonly texts: () => readonly string[];
  readonly recalled?: RecalledConversations | undefined;
  namesSecret?: boolean;
}

export interface ContextClearing {
  readonly cleared: ReadonlySet<string>;
  readonly newlyCleared: ReadonlySet<string>;
  readonly sentTokens: number | undefined;
}

function recallKey(index: number): string {
  return `recalled-conversations:${index}`;
}

function startsTurn(
  message: ClearableMessage,
  turn: number,
  requestsThisTurn: number,
  lastCall: ModelCall | undefined,
): boolean {
  return (
    (message.role === "user" || message.role === "custom") &&
    (turn === 0 || (requestsThisTurn > 0 && lastCall?.stopReason !== "toolUse"))
  );
}

export function contextClearing(
  messages: readonly ClearableMessage[],
  settings: ToolResultClearingSettings,
): ContextClearing {
  const cleared = new Set<string>();
  const newlyCleared = new Set<string>();
  const seen: Clearable[] = [];
  let readByModel = 0;
  let toolResults = 0;
  let latestRecall: Clearable | undefined;
  let measured: number | undefined;
  let sinceMeasured = 0;
  let compactedAt: number | undefined;
  let turn = 0;
  let turnStartedAt: number | undefined;
  let requestsThisTurn = 0;
  let lastCall: ModelCall | undefined;
  for (const [index, message] of messages.entries()) {
    if (message.role === "assistant") {
      readByModel = seen.length;
      requestsThisTurn++;
      lastCall = modelCall(message, lastCall);
    } else if (startsTurn(message, turn, requestsThisTurn, lastCall)) {
      turn++;
      turnStartedAt = timestampOf(message);
      requestsThisTurn = 0;
    }
    if (summaryPoint(message)?.kind === "compactionSummary") {
      compactedAt = timestampOf(message) ?? compactedAt;
      measured = undefined;
      sinceMeasured = 0;
      continue;
    }
    const usage = usageTokens(message);
    const stamp = timestampOf(message);
    const fresh = compactedAt === undefined || (stamp !== undefined && stamp > compactedAt);
    if (usage !== undefined && fresh) {
      measured = usage;
      sinceMeasured = 0;
      continue;
    }
    const tokens = messageTokens(message);
    const recalled = isToolResult(message) ? undefined : recalledConversations(message);
    if (!isToolResult(message) && !recalled) {
      sinceMeasured += tokens;
      continue;
    }
    const item: Clearable = isToolResult(message)
      ? {
          key: message.toolCallId,
          toolName: message.toolName,
          turn,
          saves: () => tokens - placeholderTokens(message),
          texts: () => textsOf(message),
        }
      : {
          key: recallKey(index),
          toolName: undefined,
          turn,
          saves: () =>
            approximateTokens(recalled?.sent ?? "") - approximateTokens(recalled?.note ?? ""),
          texts: () => [recalled?.sent ?? ""],
          recalled,
        };
    const before = clearedBefore(message);
    if (before) cleared.add(item.key);
    sinceMeasured += before ? tokens - Math.max(0, item.saves()) : tokens;
    if (isToolResult(message)) toolResults++;
    else latestRecall = item;
    seen.push(item);
  }
  let clearedSinceMeasured = 0;
  const estimate = () => (measured ?? 0) + sinceMeasured - clearedSinceMeasured;
  const sentTokens = measured === undefined ? undefined : estimate();
  if (measured === undefined) return { cleared, newlyCleared, sentTokens };
  const pointedAt = new Set(latestRecall?.recalled?.pointsAt);
  const latestRecallNeeds = (item: Clearable) =>
    item === latestRecall || item.recalled?.turns.some((turn) => pointedAt.has(turn)) === true;
  const eligible = (item: Clearable) => {
    if (cleared.has(item.key) || latestRecallNeeds(item)) return false;
    if (item.toolName === undefined && item.saves() <= 0) return false;
    if (item.toolName !== undefined && settings.keepToolNames.has(item.toolName)) return false;
    item.namesSecret ??= item.texts().some(namesRememberedValue);
    return !item.namesSecret;
  };
  const clear = (item: Clearable) => {
    cleared.add(item.key);
    newlyCleared.add(item.key);
    clearedSinceMeasured += Math.max(0, item.saves());
  };
  const keptWarm =
    settings.cacheKeptWarmUntil !== undefined &&
    turnStartedAt !== undefined &&
    turnStartedAt < settings.cacheKeptWarmUntil;
  const next = { provider: settings.model.provider, model: settings.model.id };
  const cacheExpired =
    lastCall !== undefined &&
    requestsThisTurn === 0 &&
    (!sameModel(lastCall, next) ||
      (!keptWarm &&
        lastCall.at !== undefined &&
        turnStartedAt !== undefined &&
        turnStartedAt - lastCall.at > lastCall.retentionMs));
  if (estimate() > settings.triggerTokens && cacheExpired) {
    let older = toolResults - settings.keepToolUses;
    for (const item of seen)
      if ((item.toolName === undefined || older-- > 0) && eligible(item)) clear(item);
  }
  if (estimate() > settings.compactionTokens) {
    const read = seen.slice(0, readByModel);
    const ordered = [
      ...read.filter((item) => item.turn !== turn),
      ...read.filter((item) => item.turn === turn),
    ];
    for (const item of ordered) {
      if (estimate() <= settings.triggerTokens) break;
      if (eligible(item)) clear(item);
    }
  }
  return { cleared, newlyCleared, sentTokens };
}

export function clearedContextKeys(
  messages: readonly ClearableMessage[],
  settings: ToolResultClearingSettings,
): ReadonlySet<string> {
  return contextClearing(messages, settings).cleared;
}

export function sentContextTokens(
  messages: readonly ClearableMessage[],
  settings: ToolResultClearingSettings,
  headTokens: number,
): number {
  return (
    contextClearing(messages, settings).sentTokens ??
    messages.reduce((total, message) => total + messageTokens(message), headTokens)
  );
}

export function recordContextClearing(
  history: readonly ClearableMessage[],
  sent: readonly ClearableMessage[],
  keys: ReadonlySet<string>,
  at: number,
): void {
  for (const [index, message] of sent.entries()) {
    const recalled = isToolResult(message) ? undefined : recalledConversations(message);
    if (!keys.has(isToolResult(message) ? message.toolCallId : recallKey(index))) continue;
    const kept = isToolResult(message)
      ? history.find(
          (candidate) => isToolResult(candidate) && candidate.toolCallId === message.toolCallId,
        )
      : history.find(
          (candidate) =>
            candidate.role === message.role &&
            candidate.timestamp === message.timestamp &&
            recalledConversations(candidate)?.sent === recalled?.sent,
        );
    if (kept) (kept as Record<string, unknown>)[CLEARED_IN_HISTORY] = at;
  }
}

export function clearedInHistory<T extends ClearableMessage>(messages: readonly T[]): T[] {
  return (
    applyContextClearing(
      messages,
      new Set(
        messages.flatMap((message, index) =>
          clearedBefore(message)
            ? [isToolResult(message) ? message.toolCallId : recallKey(index)]
            : [],
        ),
      ),
    ) ?? [...messages]
  );
}

export function clearedToolResultPlaceholder(message: ToolResultMessage): ToolResultMessage {
  return {
    ...message,
    content: [
      {
        type: "text",
        text: renderPrompt(TOOL_RESULT_CLEARED_PLACEHOLDER, {
          toolName: message.toolName,
          toolCallId: message.toolCallId,
        }),
      },
    ],
  };
}

export function applyContextClearing<T extends ClearableMessage>(
  messages: readonly T[],
  cleared: ReadonlySet<string>,
): T[] | undefined {
  if (cleared.size === 0) return undefined;
  let changed = false;
  const result = messages.map((message, index) => {
    if (cleared.has(recallKey(index))) {
      changed = true;
      return clearRecalledConversations(message);
    }
    if (!isToolResult(message) || !cleared.has(message.toolCallId)) return message;
    changed = true;
    return clearedToolResultPlaceholder(message) as unknown as T;
  });
  return changed ? result : undefined;
}

export function clearOldContext<T extends ClearableMessage>(
  messages: readonly T[],
  settings: ToolResultClearingSettings,
): T[] | undefined {
  return applyContextClearing(messages, clearedContextKeys(messages, settings));
}

export function recallToolResult(
  messages: readonly ClearableMessage[],
  toolCallId: unknown,
  segment: unknown,
  capTokens: number,
): { readonly content: (TextContent | ImageContent)[]; readonly found: boolean } {
  const id = typeof toolCallId === "string" ? toolCallId.trim() : "";
  const found =
    id.length === 0
      ? undefined
      : messages.find(
          (message): message is ToolResultMessage =>
            isToolResult(message) && message.toolCallId === id,
        );
  if (found && !(found.toolName === TOOL_RESULT_RECALL_TOOL_NAME && found.isError)) {
    if (found.toolName === TOOL_RESULT_RECALL_TOOL_NAME)
      return { content: structuredClone(found.content), found: true };
    const wanted = typeof segment === "number" && Number.isSafeInteger(segment) ? segment : 1;
    return toolResultSegment(found, Math.max(1, wanted), capTokens);
  }
  return {
    content: [
      { type: "text", text: renderPrompt(TOOL_RESULT_RECALL_NOT_FOUND, { toolCallId: id }) },
    ],
    found: false,
  };
}
