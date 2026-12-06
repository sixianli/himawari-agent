export const CONVERSATION_RECALL_USED_EVENT = "conversation.recall.used";
export const RECALL_CITATION_OPEN = "〔引用";
export const RECALL_CITATION_CLOSE = "〕";
export const RECALL_CITATION_SEPARATOR = "#";

export interface RecallCitation {
  readonly conversationId: string;
  readonly sequence: number;
}

export interface CitableRecalledTurn {
  readonly conversationId: string;
  readonly sequence: number;
  readonly shownFrom?: number;
}

function lastLineStart(text: string): number {
  const trimmed = text.trimEnd();
  return trimmed.lastIndexOf("\n") + 1;
}

function parsedCitations(line: string): RecallCitation[] | undefined {
  if (!line.startsWith(RECALL_CITATION_OPEN) || !line.endsWith(RECALL_CITATION_CLOSE))
    return undefined;
  const body = line
    .slice(RECALL_CITATION_OPEN.length, line.length - RECALL_CITATION_CLOSE.length)
    .trim();
  const cited: RecallCitation[] = [];
  for (const item of body.split(/[\s,，、;；]+/u)) {
    if (!item) continue;
    const at = item.lastIndexOf(RECALL_CITATION_SEPARATOR);
    const conversationId = item.slice(0, at);
    const sequence = Number(item.slice(at + 1));
    if (at <= 0 || !Number.isSafeInteger(sequence) || sequence < 1) return undefined;
    cited.push({ conversationId, sequence });
  }
  return cited;
}

export function splitRecallCitations(text: string): {
  readonly answer: string;
  readonly cited: readonly RecallCitation[];
} {
  const start = lastLineStart(text);
  const cited = parsedCitations(text.slice(start).trim());
  if (!cited) return { answer: text, cited: [] };
  return { answer: text.slice(0, start).trimEnd(), cited };
}

export function withoutPendingRecallCitation(text: string): string {
  const start = lastLineStart(text);
  const line = text.slice(start).trim();
  if (line.length === 0) return text;
  const pending = line.startsWith(RECALL_CITATION_OPEN)
    ? !line.endsWith(RECALL_CITATION_CLOSE) || parsedCitations(line) !== undefined
    : RECALL_CITATION_OPEN.startsWith(line);
  return pending ? text.slice(0, start).trimEnd() : text;
}

export function citedRecalledTurns<T extends CitableRecalledTurn>(
  turns: readonly T[],
  cited: readonly RecallCitation[],
): T[] {
  return turns.filter((turn) =>
    cited.some(
      (citation) =>
        citation.conversationId === turn.conversationId &&
        (citation.sequence === turn.sequence || citation.sequence === turn.shownFrom),
    ),
  );
}
