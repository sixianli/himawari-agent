import type { ModelRefusalReason, RuntimeEvent } from "@himawari-agent/application/runtime-port";
import { type LineFailure, lineFailureOf, lineFailureWords } from "./dropped-model-line.js";
import type { ModelResponse, PiModelFallback } from "./model-binding.js";
import { readProviderRefusal, refusedWithoutReason } from "./provider-refusal.js";

export const PI_CONTEXT_WINDOW_EXHAUSTED = "PI_CONTEXT_WINDOW_EXHAUSTED";

export const PI_REQUEST_HEAD_DIVERGED = "PI_REQUEST_HEAD_DIVERGED";

function providerStatusOf(errorMessage: string | undefined): string | undefined {
  const message = errorMessage ?? "";
  return (
    /^(\d{3})(?:\s|:)/.exec(message)?.[1] ??
    /^Server requested \d+s retry delay \(max: \d+s\)\. (\d{3})(?:\s|:)/.exec(message)?.[1]
  );
}

const MODEL_REFUSAL_CODES = {
  key_rejected: "PI_MODEL_KEY_REJECTED",
  quota_exceeded: "PI_MODEL_QUOTA_EXCEEDED",
  refused: "PI_MODEL_REFUSED",
  gone: "PI_MODEL_GONE",
} as const satisfies Readonly<Record<ModelRefusalReason, string>>;

const PROVIDER_STATUS_CAUSE = "PROVIDER_STATUS_";

const MODEL_REFUSAL_FAILURES: ReadonlySet<string> = new Set(Object.values(MODEL_REFUSAL_CODES));

export function modelRefusalOf(
  errorMessage: string | undefined,
  answered: ModelResponse | undefined,
): ModelRefusalReason | null {
  const status = providerStatusOf(errorMessage);
  if (status === undefined) return null;
  return answered?.refusal != null && String(answered.status) === status
    ? answered.refusal.reason
    : readProviderRefusal(Number(status), "").reason;
}

export const LINE_FAILURE_CODES = {
  cut: "PI_MODEL_STREAM_CUT",
  unreachable: "PI_MODEL_UNREACHABLE",
} as const satisfies Readonly<Record<LineFailure, string>>;

export type ModelFailureCode =
  | (typeof MODEL_REFUSAL_CODES)[ModelRefusalReason]
  | (typeof LINE_FAILURE_CODES)[LineFailure]
  | typeof PI_CONTEXT_WINDOW_EXHAUSTED
  | typeof PI_REQUEST_HEAD_DIVERGED
  | "PI_MODEL_RATE_LIMITED"
  | "PI_MODEL_UNAVAILABLE"
  | "PI_MODEL_CALL_BLOCKED"
  | "PI_MODEL_ERROR";

function heldBackByUs(errorMessage: string | undefined): boolean {
  return (
    errorMessage !== undefined &&
    (errorMessage.startsWith("Model invocation ") || errorMessage.startsWith("Model budget "))
  );
}

export function refusedForAnUnknownReason(
  errorMessage: string | undefined,
  answered: ModelResponse | undefined,
): boolean {
  const status = providerStatusOf(errorMessage);
  return (
    status !== undefined &&
    refusedWithoutReason(Number(status), { reason: modelRefusalOf(errorMessage, answered) })
  );
}

export function modelFailureCode(
  errorMessage: string | undefined,
  answered: ModelResponse | undefined,
): ModelFailureCode {
  if (errorMessage === PI_CONTEXT_WINDOW_EXHAUSTED) return PI_CONTEXT_WINDOW_EXHAUSTED;
  const refused = modelRefusalOf(errorMessage, answered);
  if (refused !== null) return MODEL_REFUSAL_CODES[refused];
  const status = providerStatusOf(errorMessage);
  if (status === "429") return "PI_MODEL_RATE_LIMITED";
  if (status !== undefined && Number(status) >= 500 && Number(status) <= 599)
    return "PI_MODEL_UNAVAILABLE";
  if (status !== undefined) return "PI_MODEL_ERROR";
  if (errorMessage === PI_REQUEST_HEAD_DIVERGED) return PI_REQUEST_HEAD_DIVERGED;
  if (heldBackByUs(errorMessage)) return "PI_MODEL_CALL_BLOCKED";
  const line = lineFailureOf(errorMessage, answered?.status);
  return line === null ? "PI_MODEL_ERROR" : LINE_FAILURE_CODES[line];
}

export function modelFailureCause(errorMessage: string | undefined): {
  readonly causeCode?: string;
} {
  const status = providerStatusOf(errorMessage);
  return status === undefined ? {} : { causeCode: `${PROVIDER_STATUS_CAUSE}${status}` };
}

export async function stillUnavailable(
  fallback: PiModelFallback,
  modelRef: string,
): Promise<boolean> {
  if ((await fallback.unavailable(modelRef)) === undefined) return false;
  await fallback.recheck(modelRef);
  return (await fallback.unavailable(modelRef)) !== undefined;
}

export async function withProviderWords(
  event: RuntimeEvent,
  fallback: PiModelFallback | undefined,
  chosenModelRef: string,
  servingModelRef: string,
): Promise<RuntimeEvent> {
  if (event.type !== "runtime.failed") return event;
  const unexplained =
    event.errorCode === "PI_MODEL_ERROR" &&
    refusedWithoutReason(Number(event.causeCode?.slice(PROVIDER_STATUS_CAUSE.length)), null);
  if (!unexplained && !MODEL_REFUSAL_FAILURES.has(event.errorCode)) return event;
  const refusal = await fallback?.unavailable(servingModelRef);
  if (fallback === undefined || refusal === undefined) return event;
  const defaultRef = fallback.fallbackRef();
  const defaultAlsoRefused =
    defaultRef !== undefined &&
    defaultRef !== chosenModelRef &&
    (defaultRef === servingModelRef || (await fallback.unavailable(defaultRef)) !== undefined);
  return {
    ...event,
    ...(unexplained ? { errorCode: MODEL_REFUSAL_CODES[refusal.reason] } : {}),
    refusal: defaultAlsoRefused ? { ...refusal, defaultAlsoRefused: true } : refusal,
  };
}

export function loggableModelFailure(errorMessage: string | undefined): string {
  const message = errorMessage ?? "";
  if (heldBackByUs(message) || message === PI_REQUEST_HEAD_DIVERGED) return message;
  const status = providerStatusOf(message);
  return status === undefined
    ? (lineFailureWords(message) ?? "provider_message_withheld")
    : `provider_status_${status}`;
}
