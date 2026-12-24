export type RunRetry = "same_conversation" | "previous_round";

const OUT_OF_CREDIT_OR_KEY = new Set(["PI_MODEL_QUOTA_EXCEEDED", "PI_MODEL_AUTH_FAILED"]);
const CONVERSATION_UNUSABLE = new Set(["PI_CONTEXT_WINDOW_EXHAUSTED", "PI_RUNTIME_ERROR"]);
const REQUEST_REFUSED = new Set([
  "PROVIDER_STATUS_400",
  "PROVIDER_STATUS_413",
  "PROVIDER_STATUS_422",
]);

export function retryAfterFailure(failure: {
  readonly errorCode: string;
  readonly causeCode?: string;
}): RunRetry | null {
  if (OUT_OF_CREDIT_OR_KEY.has(failure.errorCode)) return null;
  if (CONVERSATION_UNUSABLE.has(failure.errorCode)) return "previous_round";
  return failure.causeCode !== undefined && REQUEST_REFUSED.has(failure.causeCode)
    ? "previous_round"
    : "same_conversation";
}
