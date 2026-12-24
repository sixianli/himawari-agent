export interface ShortReplyQuestion {
  readonly id: string;
  readonly earlier: { readonly ask: string; readonly answer: string };
  readonly ask: string;
  readonly answer: string;
  readonly followUp?: { readonly reply: string; readonly answer: string };
  readonly reply: string;
  readonly expect: readonly string[];
  readonly avoid: readonly string[];
}

export type ShortReplyOutcome = "right" | "wrong-topic" | "did-not-start";

export const SHORT_REPLY_OUTCOMES: readonly ShortReplyOutcome[];

export function scoreShortReply(
  question: Pick<ShortReplyQuestion, "expect" | "avoid">,
  queries: readonly string[],
): ShortReplyOutcome;
