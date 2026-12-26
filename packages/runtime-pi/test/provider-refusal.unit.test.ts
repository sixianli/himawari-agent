import { describe, expect, it } from "vitest";
import { readProviderRefusal, refusedWithoutReason } from "../src/provider-refusal.js";

const CREDIT =
  "Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.";
const OWN_LIMIT =
  "You have reached your specified API usage limits. You will regain access on 2027-01-01 at 00:00 UTC.";

const anthropic = (type: string, message: string, details?: Record<string, unknown>) =>
  JSON.stringify({
    type: "error",
    error: { type, message, ...(details ? { details } : {}) },
    request_id: "req_011CSHoEeqs5C35K2UUqR7Fy",
  });
const openai = (type: string, code: string | null, message: string) =>
  JSON.stringify({ error: { message, type, param: null, code } });

describe("[ADR-0363-D1] why a provider refused a model", () => {
  it.each([
    ["Anthropic credit used up", 400, anthropic("invalid_request_error", CREDIT)],
    ["Anthropic organization limit", 400, anthropic("invalid_request_error", OWN_LIMIT)],
    [
      "Anthropic workspace limit",
      400,
      anthropic(
        "invalid_request_error",
        "You have reached your specified workspace API usage limits. You will regain access on 2027-01-01 at 00:00 UTC.",
      ),
    ],
    ["Anthropic billing error", 402, anthropic("billing_error", "Check your payment details.")],
    [
      "Anthropic monthly spend cap",
      429,
      anthropic("rate_limit_error", "Monthly spend limit reached.", {
        error_visibility: "user_facing",
        error_code: "enforced_spend_limit_reached",
      }),
    ],
    [
      "OpenAI credit used up",
      429,
      openai(
        "insufficient_quota",
        "credit_balance_exhausted",
        "Your organization has no prepaid credits remaining.",
      ),
    ],
    [
      "OpenAI project limit",
      429,
      openai(
        "insufficient_quota",
        "project_spend_limit_exceeded",
        "Your project reached its enforced spend limit.",
      ),
    ],
    [
      "the gateway naming the provider before its words",
      400,
      anthropic(
        "invalid_request_error",
        `Claude 2: ${CREDIT} (HTTP 400, invalid_request_error, request id req_1)`,
      ),
    ],
    [
      "the gateway keeping the code only inside the words",
      429,
      openai(
        "rate_limit_error",
        null,
        "OpenAI: Your organization has no prepaid credits remaining. (HTTP 429, credit_balance_exhausted, request id req_2)\nmagpie: it rests for 30 minutes",
      ),
    ],
  ])("reads %s as a used-up quota", (_name, status, body) => {
    expect(readProviderRefusal(status, body).reason).toBe("quota_exceeded");
  });

  it.each([
    [401, "key_rejected"],
    [402, "quota_exceeded"],
    [403, "refused"],
    [404, "gone"],
    [410, "gone"],
  ])("reads HTTP %i without a known code by what the status means", (status, reason) => {
    expect(readProviderRefusal(status, "").reason).toBe(reason);
    expect(readProviderRefusal(status, "<html>no</html>").reason).toBe(reason);
  });

  it.each([
    [
      "a malformed request",
      400,
      anthropic("invalid_request_error", "messages.1.content.0.type: Input should be 'thinking'"),
    ],
    [
      "a malformed request that quotes the credit words",
      400,
      anthropic(
        "invalid_request_error",
        `messages.0.content: text "${CREDIT}" is longer than allowed`,
      ),
    ],
    [
      "a request that is too long",
      400,
      anthropic("invalid_request_error", "prompt is too long: 215000 tokens > 200000 maximum"),
    ],
    [
      "a plain rate limit",
      429,
      anthropic(
        "rate_limit_error",
        "This request would exceed your organization's rate limit of 50 requests per minute.",
      ),
    ],
    [
      "a per-minute limit named insufficient_quota",
      429,
      openai(
        "insufficient_quota",
        "insufficient_quota",
        "You exceeded your current requests list, tpm: 1000000",
      ),
    ],
    ["a timeout", 408, ""],
    ["an overloaded provider", 529, anthropic("overloaded_error", "Overloaded")],
    [
      "a failing provider that names a quota code",
      500,
      openai("server_error", "credit_balance_exhausted", "try later"),
    ],
  ])("REVERSE: %s is no reason to stop using the model", (_name, status, body) => {
    expect(readProviderRefusal(status, body).reason).toBeNull();
  });

  it("keeps the provider's sentence without the surrounding JSON, in any language, on one line", () => {
    expect(readProviderRefusal(400, anthropic("invalid_request_error", CREDIT)).words).toBe(CREDIT);
    expect(readProviderRefusal(402, openai("x", null, "余额不足\n请充值")).words).toBe(
      "余额不足 请充值",
    );
    expect(readProviderRefusal(403, '{"error":"no plan"}').words).toBe("no plan");
    expect(readProviderRefusal(403, "plain text").words).toBe("plain text");
  });

  it("asks for a second look only at a refusal that names no reason", () => {
    const unexplained = readProviderRefusal(400, openai("invalid_request_error", null, "No."));
    for (const status of [400, 404, 422])
      expect(refusedWithoutReason(status, unexplained)).toBe(true);
    expect(refusedWithoutReason(400, null)).toBe(true);
    for (const status of [200, 408, 429, 500, 503])
      expect(refusedWithoutReason(status, unexplained)).toBe(false);
    expect(
      refusedWithoutReason(
        400,
        readProviderRefusal(400, anthropic("invalid_request_error", CREDIT)),
      ),
    ).toBe(false);
  });
});
