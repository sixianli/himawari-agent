export const WEB_REQUEST_VERDICTS = Object.freeze(["nothing", "leaves"] as const);
export type WebRequestVerdict = (typeof WEB_REQUEST_VERDICTS)[number];

export interface WebRequest {
  readonly method: string;
  readonly url: string;
  readonly contentType: string | null;
  readonly body: string;
  readonly bodyIsText: boolean;
  readonly bodyTruncated: boolean;
}

export interface WebRequestAnswer {
  readonly verdict: WebRequestVerdict;
  readonly confidence: number;
}

export interface WebRequestCheckPort {
  check(submission: WebRequest, signal?: AbortSignal): Promise<WebRequestAnswer>;
}
