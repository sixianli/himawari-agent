export interface MemoryVersionEvidence {
  readonly eventId: number;
  readonly contentRef: string;
  readonly stance: string | null;
  readonly quoteRef: string | null;
  readonly writtenInDeletedRound: boolean;
}

export interface MemoryDeletionEvidence {
  readonly memoryId: string;
  readonly status: string;
  readonly staysAs: "reminder" | "rule" | null;
  readonly contentRef: string;
  readonly deletedMessageRefs: readonly string[];
  readonly keptMessageRefs: readonly string[];
  readonly versions: readonly MemoryVersionEvidence[];
}

export interface MemoryDeletionPlan {
  readonly forget: readonly string[];
  readonly reword: readonly {
    readonly memoryId: string;
    readonly contentRef: string;
    readonly stance: string | null;
  }[];
  readonly dropEventIds: readonly number[];
  readonly clearQuoteEventIds: readonly number[];
  readonly stays: readonly { readonly memoryId: string; readonly as: "reminder" | "rule" }[];
}

export const NO_MEMORY_CHANGES: MemoryDeletionPlan = Object.freeze({
  forget: [],
  reword: [],
  dropEventIds: [],
  clearQuoteEventIds: [],
  stays: [],
});

export interface MemoryDeletionTexts {
  readonly deletedMessages: readonly string[];
  readonly read: (ref: string) => string | undefined;
  readonly quoteFrom: (quote: string, message: string) => boolean;
}

export function planMemoryDeletion(
  memories: readonly MemoryDeletionEvidence[],
  texts: MemoryDeletionTexts,
  forgetMemories: boolean,
): MemoryDeletionPlan {
  const forget: string[] = [];
  const reword: { memoryId: string; contentRef: string; stance: string | null }[] = [];
  const dropEventIds: number[] = [];
  const clearQuoteEventIds: number[] = [];
  const stays: { memoryId: string; as: "reminder" | "rule" }[] = [];
  for (const memory of memories) {
    const kept = memory.keptMessageRefs.flatMap((ref) => texts.read(ref) ?? []);
    const judged = memory.versions.map((version) => {
      const quote = version.quoteRef === null ? undefined : texts.read(version.quoteRef);
      const saidInDeleted =
        quote !== undefined &&
        texts.deletedMessages.some((message) => texts.quoteFrom(quote, message));
      const saidElsewhere =
        quote !== undefined && kept.some((message) => texts.quoteFrom(quote, message));
      return {
        version,
        quoteGone: saidInDeleted && !saidElsewhere,
        gone: saidInDeleted
          ? !saidElsewhere
          : quote === undefined && !saidElsewhere && fromDeletedRound(memory, version),
      };
    });
    const touched = judged.some(({ gone, quoteGone }) => gone || quoteGone);
    if (!touched) continue;
    const quotes = judged
      .filter(({ quoteGone }) => quoteGone)
      .map(({ version }) => version.eventId);
    if (memory.staysAs !== null || !forgetMemories) {
      clearQuoteEventIds.push(...quotes);
      if (memory.staysAs !== null) stays.push({ memoryId: memory.memoryId, as: memory.staysAs });
      continue;
    }
    const standing = new Set(
      judged.filter(({ gone }) => !gone).map(({ version }) => version.contentRef),
    );
    if (standing.size === 0) {
      forget.push(memory.memoryId);
      continue;
    }
    for (const { version, gone } of judged) if (gone) dropEventIds.push(version.eventId);
    if (standing.has(memory.contentRef)) continue;
    const previous = judged.findLast(({ gone }) => !gone)?.version;
    if (previous)
      reword.push({
        memoryId: memory.memoryId,
        contentRef: previous.contentRef,
        stance: previous.stance,
      });
  }
  return { forget, reword, dropEventIds, clearQuoteEventIds, stays };
}

function fromDeletedRound(memory: MemoryDeletionEvidence, version: MemoryVersionEvidence): boolean {
  return (
    version.writtenInDeletedRound ||
    (memory.deletedMessageRefs.length > 0 && memory.keptMessageRefs.length === 0)
  );
}
