export interface SkillVersionEvidence {
  readonly skillId: string;
  readonly version: number;
  readonly evidenceRef: string;
}

export interface SkillQuote {
  readonly text: string;
  readonly messageId: string;
  readonly runId: string | null;
  readonly saidAt: string;
}

export interface RemovedSkillQuotes {
  readonly skillId: string;
  readonly version: number;
  readonly quotes: readonly { readonly at: number; readonly quote: SkillQuote }[];
}

export interface SkillDeletionPlan {
  readonly versions: readonly SkillVersionEvidence[];
  readonly removed: readonly RemovedSkillQuotes[];
}

export const NO_SKILL_CHANGES: SkillDeletionPlan = Object.freeze({ versions: [], removed: [] });

export function withoutSkillQuotes(
  quotes: readonly SkillQuote[],
  messageIds: ReadonlySet<string>,
): Pick<RemovedSkillQuotes, "quotes"> & { readonly kept: readonly SkillQuote[] } {
  return {
    kept: quotes.filter(({ messageId }) => !messageIds.has(messageId)),
    quotes: quotes.flatMap((quote, at) => (messageIds.has(quote.messageId) ? [{ at, quote }] : [])),
  };
}

export function withSkillQuotes(
  quotes: readonly SkillQuote[],
  removed: RemovedSkillQuotes["quotes"],
): readonly SkillQuote[] {
  const whole = [...quotes];
  for (const { at, quote } of removed.toSorted((left, right) => left.at - right.at))
    whole.splice(at, 0, quote);
  return whole;
}
