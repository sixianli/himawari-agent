import {
  type JudgmentPort,
  WebRequestJudgment,
  webRequestLeavesNothing,
} from "@himawari-agent/application";
import type { EgressReview } from "@himawari-agent/runtime-sandbox/computers";

export function productionEgressReview(judge: JudgmentPort | undefined): EgressReview {
  const settings = judge?.settings("webRequest");
  if (!judge || !settings) return async () => ({ action: "deny", reason: "NOT_JUDGED" });
  const check = new WebRequestJudgment(judge);
  return async ({ line: _line, ...submission }, signal) =>
    webRequestLeavesNothing(await check.check(submission, signal), settings.minConfidence)
      ? { action: "allow" }
      : { action: "deny", reason: "LEAVES_SOMETHING_BEHIND" };
}
