import type { Context, SystemMessage } from "@earendil-works/pi-ai";
import {
  buildSessionProjection,
  type CompactionResult,
  compact,
} from "@earendil-works/pi-coding-agent";
import {
  COMPACTION_SUMMARY_NEXT_MESSAGE,
  COMPACTION_TEXT_SUMMARY_FOCUS,
  renderPrompt,
} from "@himawari-agent/prompt-catalog";
import { closedSummary, keptMessageCount, summaryRequestOf } from "./compaction-prefix.js";
import { sentMessages } from "./idle-compaction.js";
import { withoutRequestHead } from "./tool-loadout.js";

function nextMessageNotes(message: string | undefined): string[] {
  return message === undefined ? [] : [renderPrompt(COMPACTION_SUMMARY_NEXT_MESSAGE, { message })];
}

export function turnStartSummaryContext(input: {
  readonly head: SystemMessage;
  readonly branchEntries: Parameters<typeof buildSessionProjection>[0];
  readonly firstKeptEntryId: string;
  readonly nextMessage: string | undefined;
  readonly resultCapTokens: number;
  readonly contextWindow: number;
  readonly maxTokens: number;
}): Context | undefined {
  const saved = withoutRequestHead(buildSessionProjection(input.branchEntries).messages);
  return summaryRequestOf({
    request: {
      systemPrompt: typeof input.head.content === "string" ? input.head.content : "",
      tools: input.head.toolsAdded ?? [],
      messages: sentMessages(saved as Parameters<typeof sentMessages>[0], input.resultCapTokens),
    },
    notes: nextMessageNotes(input.nextMessage),
    keptMessages: keptMessageCount(input.branchEntries, input.firstKeptEntryId),
    contextWindow: input.contextWindow,
    maxTokens: input.maxTokens,
  });
}

export async function textSummary(input: {
  readonly preparation: Parameters<typeof compact>[0];
  readonly model: Parameters<typeof compact>[1];
  readonly nextMessage: string | undefined;
  readonly signal: AbortSignal;
  readonly thinkingLevel: Parameters<typeof compact>[6];
  readonly stream: Parameters<typeof compact>[7];
}): Promise<CompactionResult> {
  const result = await compact(
    input.preparation,
    input.model,
    undefined,
    undefined,
    [COMPACTION_TEXT_SUMMARY_FOCUS.text, ...nextMessageNotes(input.nextMessage)].join("\n\n"),
    input.signal,
    input.thinkingLevel,
    input.stream,
  );
  return { ...result, summary: closedSummary(result.summary) };
}
