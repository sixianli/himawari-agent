export const SUBMISSION_VERDICTS = Object.freeze({
  same: Object.freeze(["same", "different"] as const),
  unsaid: Object.freeze(["nothing", "something"] as const),
  ready: Object.freeze(["ready", "not_ready"] as const),
  step: Object.freeze(["agent", "owner"] as const),
  plain: Object.freeze(["plain", "instructs"] as const),
});
export type SubmissionQuestion = keyof typeof SUBMISSION_VERDICTS;

export interface SubmissionCard {
  readonly title: string;
  readonly rows: readonly { readonly label: string; readonly value: string }[];
  readonly shares: readonly string[];
  readonly also: readonly string[];
}

export interface SubmissionCheckRequest {
  readonly card: SubmissionCard;
  readonly fields: readonly { readonly field: string; readonly words: string }[];
  readonly press: string | null;
  readonly filled: boolean;
  readonly signsUp?: boolean;
  readonly page: {
    readonly url: string;
    readonly title: string;
    readonly above: string;
    readonly below: string;
  };
}

export type SubmissionCheckAnswer = {
  readonly [Question in SubmissionQuestion]: {
    readonly verdict: (typeof SUBMISSION_VERDICTS)[Question][number];
    readonly confidence: number;
  };
};

export interface SubmissionCheckPort {
  check(request: SubmissionCheckRequest, signal?: AbortSignal): Promise<SubmissionCheckAnswer>;
}
