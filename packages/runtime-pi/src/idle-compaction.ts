import type { Context, Usage } from "@earendil-works/pi-ai";
import { convertToLlm, findCutPoint, SessionManager } from "@earendil-works/pi-coding-agent";
import { fullSummaryContext, idleCompactionTokens, keptMessageCount } from "./compaction-prefix.js";
import { summaryPoint } from "./history-kept-since.js";
import { nativeHistoryMessages } from "./pi-native-history.js";
import { isToolChange, withoutRequestHead } from "./tool-loadout.js";
import { clearedInHistory } from "./tool-result-clearing.js";
import { capToolResults } from "./tool-result-segments.js";

type SavedMessages = ReturnType<typeof nativeHistoryMessages>;

export interface IdleCompactionPlan {
  readonly summaryRequest: Context;
  readonly compacted: (summary: string, usage: Usage) => readonly unknown[];
}

function promptTokensOf(usage: Usage): number {
  return usage.input + usage.cacheRead + usage.cacheWrite;
}

function answeredRequest(messages: SavedMessages, promptTokens: number) {
  const answer = messages.at(-1);
  if (
    answer?.role !== "assistant" ||
    answer.stopReason !== "stop" ||
    promptTokensOf(answer.usage) !== promptTokens
  )
    return undefined;
  const summary = messages.findLast((message) => summaryPoint(message) !== undefined);
  return summary !== undefined && summary.timestamp > answer.timestamp ? undefined : answer;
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
  readonly lastRequest: Context;
  readonly history: readonly unknown[];
  readonly promptTokens: number;
  readonly keepRecentTokens: number;
  readonly contextWindow: number;
  readonly maxTokens: number;
  readonly cwd: string;
}): IdleCompactionPlan | undefined {
  const line = idleCompactionTokens(input.contextWindow);
  if (line === undefined || input.promptTokens < line) return undefined;
  const messages = nativeHistoryMessages(input.history);
  const answer = answeredRequest(messages, input.promptTokens);
  if (answer === undefined) return undefined;
  const session = SessionManager.inMemory(input.cwd);
  for (const message of messages) session.appendMessage(message);
  const branch = session.getBranch();
  const cut = findCutPoint(branch, 0, branch.length, input.keepRecentTokens).firstKeptEntryIndex;
  const firstKept = branch[cut];
  if (cut === 0 || firstKept === undefined) return undefined;
  const summaryRequest = fullSummaryContext({
    lastRequest: input.lastRequest,
    since: sentMessages([answer], input.keepRecentTokens),
    keptMessages: keptMessageCount(branch, firstKept.id),
    contextWindow: input.contextWindow,
    maxTokens: input.maxTokens,
  });
  if (summaryRequest === undefined) return undefined;
  return {
    summaryRequest,
    compacted: (summary, usage) => {
      session.appendCompaction(summary, firstKept.id, input.promptTokens, undefined, true, usage);
      return structuredClone(withoutRequestHead(session.buildSessionProjection().messages));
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
