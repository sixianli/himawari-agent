import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const EXAM_NOT_TAKEN = "EVAL_QUOTA_KEPT_FOR_PRODUCTION";
const USAGE_URL = "https://opencode.ai/inference/go/v1/usage";
const PRODUCTION_SHARE_PERCENT = 50;
const START_BELOW_PERCENT = { rolling: 35, weekly: 88, monthly: 82 };
const STOP_AT_PERCENT = { rolling: 50, weekly: 90, monthly: 85 };
const READ_EVERY_MS = 5 * 60_000;
const UNREAD_IN_A_ROW = 3;
const METERS = { rolling: "5 小时", weekly: "每周", monthly: "每月" };

export function shareLeftToExams(agreedUntil, now = Date.now()) {
  return now < Date.parse(agreedUntil ?? "") ? START_BELOW_PERCENT : PRODUCTION_SHARE_PERCENT;
}

const percentsOf = (usage) =>
  Object.fromEntries(Object.keys(METERS).map((key) => [key, usage[key].percent]));

export function sayUsed(before, after) {
  const parts = Object.entries(METERS).map(([key, name]) => {
    const grew = after[key] - before[key];
    return `${name} ${before[key]}% → ${after[key]}%${grew < 0 ? "（中间重算过）" : `（涨 ${grew}%）`}`;
  });
  return `这场考试前后套餐用量：${parts.join("，")}。同一时间生产聊天用掉的也算在里面`;
}

export function decideExam(usage, share = PRODUCTION_SHARE_PERCENT) {
  const meters = Object.entries(METERS).map(([key, name]) => ({
    ...usage?.[key],
    name,
    limit: typeof share === "number" ? share : share[key],
  }));
  const unread = meters.filter(
    ({ percent, status }) =>
      typeof status !== "string" || !Number.isInteger(percent) || percent < 0 || percent > 100,
  );
  if (unread.length > 0)
    return {
      allowed: false,
      unread: true,
      reason: `读不到套餐的${unread.map(({ name }) => name).join("、")}用量，这次不考`,
    };
  const told = meters
    .map(({ name, percent, resetsAt }) => `${name}用了 ${percent}%（${resetsAt} 重新算）`)
    .join("，");
  const full = meters.filter(({ percent, status, limit }) => status !== "ok" || percent >= limit);
  const percents = percentsOf(usage);
  return full.length > 0
    ? {
        allowed: false,
        percents,
        reason: `套餐的${full.map(({ name, limit }) => `${name}额度（上限 ${limit}%）`).join("、")}用到头了，剩下的留给生产，这次不考。${told}`,
      }
    : { allowed: true, percents, reason: `额度够，可以考。${told}` };
}

export async function askQuota(key, { url = USAGE_URL, timeoutMs = 10_000, share } = {}) {
  if (!key)
    return { allowed: false, unread: true, reason: "没有给套餐的钥匙，读不到用量，这次不考" };
  try {
    const response = await fetch(url, {
      headers: { authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok)
      return {
        allowed: false,
        unread: true,
        reason: `读套餐用量被拒（${response.status}），这次不考`,
      };
    return decideExam((await response.json()).usage, share);
  } catch (error) {
    return { allowed: false, unread: true, reason: `读套餐用量失败（${error.name}），这次不考` };
  }
}

export function watchQuota(key, { everyMs = READ_EVERY_MS, onReached = () => {}, ...asking } = {}) {
  let unread = 0;
  let reached;
  const timer = setInterval(async () => {
    const seen = await askQuota(key, { ...asking, share: STOP_AT_PERCENT });
    unread = seen.unread ? unread + 1 : 0;
    if (reached || seen.allowed || (seen.unread && unread < UNREAD_IN_A_ROW)) return;
    reached = `考到一半停下，把额度留给生产：${seen.reason}`;
    clearInterval(timer);
    onReached(reached);
  }, everyMs);
  return {
    get reached() {
      return reached;
    },
    stop: () => clearInterval(timer),
  };
}

async function sayWhatTheExamUsed(key, before) {
  const { percents, reason } = await askQuota(key);
  const said = percents ? sayUsed(JSON.parse(before), percents) : `考完没读到用量：${reason}`;
  console.log(`EVAL_QUOTA_USED ${said}`);
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${said}\n\n`);
}

async function letTheExamStart(key) {
  const { allowed, percents, reason, unread } = await askQuota(key, {
    share: shareLeftToExams(process.env.EVAL_QUOTA_AGREED_UNTIL),
  });
  console.log(`${allowed ? "EVAL_QUOTA_LEFT" : EXAM_NOT_TAKEN} ${reason}`);
  if (!allowed && !unread) console.error(`::error::${EXAM_NOT_TAKEN} ${reason}`);
  if (allowed && process.env.GITHUB_ENV)
    appendFileSync(process.env.GITHUB_ENV, `EVAL_QUOTA_BEFORE=${JSON.stringify(percents)}\n`);
  process.exitCode = allowed ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const key = process.env.EVAL_QUOTA_KEY;
  if (process.argv[2] === "--used") await sayWhatTheExamUsed(key, process.env.EVAL_QUOTA_BEFORE);
  else await letTheExamStart(key);
}
