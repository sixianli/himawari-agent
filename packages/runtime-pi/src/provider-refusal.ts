import type { ModelRefusalReason } from "@himawari-agent/application/runtime-port";

export interface ProviderRefusal {
  readonly reason: ModelRefusalReason | null;
  readonly words: string;
}

const REASON_BY_STATUS: ReadonlyMap<number, ModelRefusalReason> = new Map([
  [401, "key_rejected"],
  [402, "quota_exceeded"],
  [403, "refused"],
  [404, "gone"],
  [410, "gone"],
]);

const QUOTA_ERROR_CODES: ReadonlySet<string> = new Set([
  "billing_error",
  "enforced_spend_limit_reached",
  "contract_spend_limit_reached",
  "credit_balance_too_low",
  "credit_balance_exhausted",
  "organization_spend_limit_exceeded",
  "project_spend_limit_exceeded",
  "api_key_spend_limit_exceeded",
  "organization_usage_limit_exceeded",
]);

const UNTYPED_QUOTA_STATUS = 400;
const UNTYPED_QUOTA_TYPE = "invalid_request_error";
const UNTYPED_QUOTA_OPENINGS = [
  "Your credit balance is too low",
  "You have reached your specified API usage limits",
  "You have reached your specified workspace API usage limits",
] as const;

const GATEWAY_NAME_BEFORE_WORDS = /^[^:\n]{1,64}: /u;
const GATEWAY_CODE_AFTER_WORDS =
  /\(HTTP \d{3}, ([A-Za-z0-9_.-]+)(?:, request id [^)\n]*)?\)(?=\n|$)/u;
const PROVIDER_WORDS_LIMIT = 4000;

const PASSING_STATUSES: ReadonlySet<number> = new Set([408, 429]);

export function refusedWithoutReason(
  status: number,
  refusal: { readonly reason: ModelRefusalReason | null } | null | undefined,
): boolean {
  return status >= 400 && status <= 499 && !PASSING_STATUSES.has(status) && refusal?.reason == null;
}

type Fields = Readonly<Record<string, unknown>>;

function fields(value: unknown): Fields | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Fields)
    : null;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function parsed(body: string): Fields | null {
  try {
    return fields(JSON.parse(body));
  } catch {
    return null;
  }
}

function readable(words: string): string {
  return words
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, " ")
    .trim()
    .slice(0, PROVIDER_WORDS_LIMIT);
}

export function readProviderRefusal(status: number, body: string): ProviderRefusal {
  const root = parsed(body);
  const error = fields(root?.["error"]) ?? root;
  const message = text(error?.["message"]) ?? text(root?.["error"]);
  const words = readable(message ?? body);
  if (status < 400 || status > 499) return { reason: null, words };
  const type = text(error?.["type"]);
  const codes = [
    text(fields(error?.["details"])?.["error_code"]),
    text(error?.["code"]),
    type,
    message === null ? null : (GATEWAY_CODE_AFTER_WORDS.exec(message)?.[1] ?? null),
  ];
  if (codes.some((code) => code !== null && QUOTA_ERROR_CODES.has(code)))
    return { reason: "quota_exceeded", words };
  const byStatus = REASON_BY_STATUS.get(status);
  if (byStatus !== undefined) return { reason: byStatus, words };
  const saysQuotaIsGone =
    status === UNTYPED_QUOTA_STATUS &&
    (type === null || type === UNTYPED_QUOTA_TYPE) &&
    message !== null &&
    [message, message.replace(GATEWAY_NAME_BEFORE_WORDS, "")].some((candidate) =>
      UNTYPED_QUOTA_OPENINGS.some((opening) => candidate.startsWith(opening)),
    );
  return { reason: saysQuotaIsGone ? "quota_exceeded" : null, words };
}
