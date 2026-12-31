export const QUOTE_HOLDER_KINDS = ["skill", "soul", "soul-proposal"] as const;

export interface QuoteHolder {
  readonly holder: (typeof QUOTE_HOLDER_KINDS)[number];
  readonly holderId: string;
  readonly version: number;
  readonly evidenceRef: string;
}

export interface HeldQuote {
  readonly text: string;
  readonly messageId?: string;
  readonly runId?: string | null;
  readonly saidAt: string | null;
}

export interface DeletedMessages {
  readonly ids: ReadonlySet<string>;
  readonly saidAt: ReadonlySet<string>;
}

export interface RemovedQuotes extends Omit<QuoteHolder, "evidenceRef"> {
  readonly quotes: readonly { readonly at: number; readonly quote: HeldQuote }[];
}

export interface QuoteDeletionPlan {
  readonly versions: readonly QuoteHolder[];
  readonly removed: readonly RemovedQuotes[];
}

export const NO_QUOTE_CHANGES: QuoteDeletionPlan = Object.freeze({ versions: [], removed: [] });

export function withoutQuotesOf(
  quotes: readonly HeldQuote[],
  deleted: DeletedMessages,
): Pick<RemovedQuotes, "quotes"> & { readonly kept: readonly HeldQuote[] } {
  const isGone = ({ messageId, saidAt }: HeldQuote) =>
    messageId === undefined
      ? saidAt !== null && deleted.saidAt.has(saidAt)
      : deleted.ids.has(messageId);
  return {
    kept: quotes.filter((quote) => !isGone(quote)),
    quotes: quotes.flatMap((quote, at) => (isGone(quote) ? [{ at, quote }] : [])),
  };
}

export function withQuotesBack(
  quotes: readonly HeldQuote[],
  removed: RemovedQuotes["quotes"],
): readonly HeldQuote[] {
  const whole = [...quotes];
  for (const { at, quote } of removed.toSorted((left, right) => left.at - right.at))
    whole.splice(at, 0, quote);
  return whole;
}
