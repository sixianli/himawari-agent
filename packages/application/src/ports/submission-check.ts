export const SUBMISSION_VERDICTS = Object.freeze(["nothing", "leaves"] as const);
export type SubmissionVerdict = (typeof SUBMISSION_VERDICTS)[number];

export interface WebSubmission {
  readonly method: string;
  readonly url: string;
  readonly contentType: string | null;
  readonly body: string;
  readonly bodyIsText: boolean;
  readonly bodyTruncated: boolean;
}

export interface SubmissionAnswer {
  readonly verdict: SubmissionVerdict;
  readonly confidence: number;
}

export interface SubmissionCheckPort {
  check(submission: WebSubmission, signal: AbortSignal): Promise<SubmissionAnswer>;
}
