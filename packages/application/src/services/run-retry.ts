export type RunRetry = "same_conversation" | "previous_round";

const MODEL_REFUSED_TO_SERVE = new Set([
  "PI_MODEL_QUOTA_EXCEEDED",
  "PI_MODEL_KEY_REJECTED",
  "PI_MODEL_REFUSED",
  "PI_MODEL_GONE",
]);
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
  if (MODEL_REFUSED_TO_SERVE.has(failure.errorCode)) return null;
  if (CONVERSATION_UNUSABLE.has(failure.errorCode)) return "previous_round";
  return failure.causeCode !== undefined && REQUEST_REFUSED.has(failure.causeCode)
    ? "previous_round"
    : "same_conversation";
}
