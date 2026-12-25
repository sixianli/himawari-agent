export const OUTBOUND_CONTENT_VERDICTS = Object.freeze(["clean", "carries"] as const);
export type OutboundContentVerdict = (typeof OUTBOUND_CONTENT_VERDICTS)[number];

export interface OutgoingContent {
  readonly kind: "web_address" | "typed_text" | "task_brief";
  readonly to: string;
  readonly content: string;
}

export interface OutboundContentCheckRequest {
  readonly ownerWords: readonly string[];
  readonly task: string | null;
  readonly outgoing: OutgoingContent;
  readonly readings: readonly string[];
  readonly earlier: readonly string[];
}

export interface OutboundContentAnswer {
  readonly verdict: OutboundContentVerdict;
  readonly confidence: number;
}

export interface OutboundContentCheckPort {
  check(request: OutboundContentCheckRequest, signal?: AbortSignal): Promise<OutboundContentAnswer>;
}
