import {
  type JudgmentPort,
  WebRequestJudgment,
  webRequestLeavesNothing,
} from "@himawari-agent/application";
import type { EgressReview, ProjectLine } from "@himawari-agent/runtime-sandbox/computers";

export function productionEgressReview(judge: JudgmentPort | undefined): EgressReview {
  const settings = judge?.settings("webRequest");
  if (!judge || !settings) return async () => ({ action: "deny", reason: "NOT_JUDGED" });
  const check = new WebRequestJudgment(judge);
  return async ({ line: _line, ...submission }, signal) =>
    webRequestLeavesNothing(await check.check(submission, signal), settings.minConfidence)
      ? { action: "allow" }
      : { action: "deny", reason: "LEAVES_SOMETHING_BEHIND" };
}

export function agreedOrReviewed(
  agreed: (line: ProjectLine, url: string) => Promise<boolean>,
  review: EgressReview,
): EgressReview {
  return async (submission, signal) =>
    (await agreed(submission.line, submission.url).catch(() => false))
      ? { action: "allow" }
      : review(submission, signal);
}
