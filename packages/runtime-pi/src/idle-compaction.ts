import type { Context, Usage } from "@earendil-works/pi-ai";
import { convertToLlm, findCutPoint, SessionManager } from "@earendil-works/pi-coding-agent";
import {
  aheadCompactionTokens,
  fullSummaryContext,
  idleCompactionTokens,
  keptMessageCount,
} from "./compaction-prefix.js";
import { summaryPoint } from "./history-kept-since.js";
import { nativeHistoryMessages } from "./pi-native-history.js";
import { isToolChange, withoutRequestHead } from "./tool-loadout.js";
import { clearedInHistory } from "./tool-result-clearing.js";
import { capToolResults } from "./tool-result-segments.js";

type SavedMessages = ReturnType<typeof nativeHistoryMessages>;

export interface IdleCompactionPlan {
  readonly summaryRequest: Context;
  readonly compacted: (summary: string, usage: Usage) => readonly unknown[];
  readonly compactedLater: (
    summary: string,
    usage: Usage,
    history: readonly unknown[],
  ) => readonly unknown[] | undefined;
}

function saidSince(before: SavedMessages, now: SavedMessages): SavedMessages | undefined {
  const same = before.every(
    ({ role, timestamp }, index) =>
      now[index]?.role === role && now[index]?.timestamp === timestamp,
  );
  const since = now.slice(before.length);
  return same && since.every((message) => summaryPoint(message) === undefined) ? since : undefined;
}

function sessionWith(messages: SavedMessages, cwd: string): SessionManager {
  const session = SessionManager.inMemory(cwd);
  for (const message of messages) session.appendMessage(message);
  return session;
}

function promptTokensOf(usage: Usage): number {
  return usage.input + usage.cacheRead + usage.cacheWrite;
}

function finishedTurn(messages: SavedMessages, promptTokens: number): SavedMessages | undefined {
  const at = messages.findLastIndex(({ role }) => role === "assistant");
  const answer = messages[at];
  if (
    answer?.role !== "assistant" ||
    (answer.stopReason !== "stop" && answer.stopReason !== "toolUse") ||
    promptTokensOf(answer.usage) !== promptTokens
  )
    return undefined;
  const calls = answer.content.flatMap((part) => (part.type === "toolCall" ? [part.id] : []));
  const results = messages.slice(at + 1);
  const settled =
    results.length === calls.length &&
    results.every((result) => result.role === "toolResult" && calls.includes(result.toolCallId));
  if (!settled) return undefined;
  const summary = messages.findLast((message) => summaryPoint(message) !== undefined);
  return summary !== undefined && summary.timestamp > answer.timestamp
    ? undefined
    : [answer, ...results];
}

export function sentMessages(
  messages: SavedMessages,
  resultCapTokens: number,
): Context["messages"] {
  return convertToLlm(
    clearedInHistory(capToolResults(messages, resultCapTokens) ?? messages),
  ).filter((message) => message.role !== "system" || isToolChange(message));
}

export function planIdleCompaction(input: {
  readonly ahead: boolean;
  readonly lastRequest: Context;
  readonly history: readonly unknown[];
  readonly promptTokens: number;
  readonly keepRecentTokens: number;
  readonly contextWindow: number;
  readonly maxTokens: number;
  readonly cwd: string;
}): IdleCompactionPlan | undefined {
  const line = input.ahead
    ? aheadCompactionTokens(input.contextWindow)
    : idleCompactionTokens(input.contextWindow);
  if (line === undefined || input.promptTokens < line) return undefined;
  const messages = nativeHistoryMessages(input.history);
  const answered = finishedTurn(messages, input.promptTokens);
  if (answered === undefined) return undefined;
  const branch = sessionWith(messages, input.cwd).getBranch();
  const cut = findCutPoint(branch, 0, branch.length, input.keepRecentTokens).firstKeptEntryIndex;
  const firstKept = branch[cut];
  if (cut === 0 || firstKept === undefined) return undefined;
  const summaryRequest = fullSummaryContext({
    lastRequest: input.lastRequest,
    since: sentMessages(answered, input.keepRecentTokens),
    keptMessages: keptMessageCount(branch, firstKept.id),
    measuredTokens: input.promptTokens,
    contextWindow: input.contextWindow,
    maxTokens: input.maxTokens,
  });
  if (summaryRequest === undefined) return undefined;
  const shorten = (whole: SavedMessages, summary: string, usage: Usage) => {
    const session = sessionWith(whole, input.cwd);
    const kept = session.getBranch()[cut] ?? firstKept;
    session.appendCompaction(summary, kept.id, input.promptTokens, undefined, true, usage);
    return structuredClone(withoutRequestHead(session.buildSessionProjection().messages));
  };
  return {
    summaryRequest,
    compacted: (summary, usage) => shorten(messages, summary, usage),
    compactedLater: (summary, usage, history) => {
      const since = saidSince(messages, nativeHistoryMessages(history));
      return since && shorten([...messages, ...since], summary, usage);
    },
  };
}

export function requestAfterCompaction(
  lastRequest: Context,
  compacted: readonly unknown[],
  resultCapTokens: number,
): Context {
  const messages = sentMessages(nativeHistoryMessages(compacted), resultCapTokens);
  const answered = messages.findLastIndex(({ role }) => role !== "assistant");
  return { ...lastRequest, messages: messages.slice(0, answered + 1) };
}
