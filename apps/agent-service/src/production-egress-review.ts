import {
  type OwnerIntentCheckConfiguration,
  type SubmissionCheckPort,
  submissionLeavesNothing,
} from "@himawari-agent/application";
import { SubmissionDecision } from "@himawari-agent/platform-node";
import type { EgressReview } from "@himawari-agent/runtime-sandbox/computers";
import {
  configuredDecision,
  type ProductionOwnerIntentOptions,
} from "./production-owner-intent.js";

export function egressReview(
  check: SubmissionCheckPort,
  settings: Pick<OwnerIntentCheckConfiguration, "minConfidence" | "timeoutMs">,
): EgressReview {
  return async ({ line: _line, ...submission }, signal) => {
    const answer = await check.check(
      submission,
      AbortSignal.any([signal, AbortSignal.timeout(settings.timeoutMs)]),
    );
    return submissionLeavesNothing(answer, settings.minConfidence)
      ? { action: "allow" }
      : { action: "deny", reason: "LEAVES_SOMETHING_BEHIND" };
  };
}

export function productionEgressReview(
  options: Pick<
    ProductionOwnerIntentOptions,
    "configuration" | "secretSource" | "fetch" | "baseUrl"
  >,
): EgressReview {
  const judge = configuredDecision(options);
  return judge
    ? egressReview(new SubmissionDecision(judge.decision), judge.settings)
    : async () => ({ action: "deny", reason: "NOT_JUDGED" });
}
