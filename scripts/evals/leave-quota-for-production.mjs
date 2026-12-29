import { pathToFileURL } from "node:url";

const USAGE_URL = "https://opencode.ai/inference/go/v1/usage";
const PRODUCTION_SHARE_PERCENT = 50;
const AGREED_SHARE_PERCENT = 80;
const METERS = { rolling: "5 小时", weekly: "每周", monthly: "每月" };

export function shareLeftToExams(agreedUntil, now = Date.now()) {
  return now < Date.parse(agreedUntil ?? "") ? AGREED_SHARE_PERCENT : PRODUCTION_SHARE_PERCENT;
}

export function decideExam(usage, share = PRODUCTION_SHARE_PERCENT) {
  const meters = Object.entries(METERS).map(([key, name]) => ({
    ...usage?.[key],
    name,
    limit: key === "rolling" ? PRODUCTION_SHARE_PERCENT : share,
  }));
  const unread = meters.filter(
    ({ percent, status }) =>
      typeof status !== "string" || !Number.isInteger(percent) || percent < 0 || percent > 100,
  );
  if (unread.length > 0)
    return {
      allowed: false,
      reason: `读不到套餐的${unread.map(({ name }) => name).join("、")}用量，这次不考`,
    };
  const told = meters
    .map(({ name, percent, resetsAt }) => `${name}用了 ${percent}%（${resetsAt} 重新算）`)
    .join("，");
  const full = meters.filter(({ percent, status, limit }) => status !== "ok" || percent >= limit);
  return full.length > 0
    ? {
        allowed: false,
        reason: `套餐的${full.map(({ name, limit }) => `${name}额度（上限 ${limit}%）`).join("、")}用到头了，剩下的留给生产，这次不考。${told}`,
      }
    : { allowed: true, reason: `额度够，可以考。${told}` };
}

export async function askQuota(key, { url = USAGE_URL, timeoutMs = 10_000, share } = {}) {
  if (!key) return { allowed: false, reason: "没有给套餐的钥匙，读不到用量，这次不考" };
  try {
    const response = await fetch(url, {
      headers: { authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok)
      return { allowed: false, reason: `读套餐用量被拒（${response.status}），这次不考` };
    return decideExam((await response.json()).usage, share);
  } catch (error) {
    return { allowed: false, reason: `读套餐用量失败（${error.name}），这次不考` };
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { allowed, reason } = await askQuota(process.env.EVAL_QUOTA_KEY, {
    share: shareLeftToExams(process.env.EVAL_QUOTA_AGREED_UNTIL),
  });
  console.log(`${allowed ? "EVAL_QUOTA_LEFT" : "EVAL_QUOTA_KEPT_FOR_PRODUCTION"} ${reason}`);
  process.exitCode = allowed ? 0 : 1;
}
