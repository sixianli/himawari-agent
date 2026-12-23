import { readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const TARGETS_FILE = "ci/prep-time-targets.json";
const PHASE = "OPS_TIMELINE_PHASE ";
const HOUR_MS = 3_600_000;

export function phasesFrom(log) {
  const lines = log.split("\n").filter((line) => line.includes(PHASE));
  if (lines.length === 0) throw new Error("PREP_TIME_NO_PHASES");
  return lines.map((line) => {
    const phase = JSON.parse(line.slice(line.indexOf(PHASE) + PHASE.length));
    if (typeof phase?.id !== "string" || !Number.isFinite(Date.parse(phase.created_at)))
      throw new Error("PREP_TIME_PHASE_INVALID");
    return phase;
  });
}

export function percentile(values, share) {
  const sorted = [...values].sort((left, right) => left - right);
  const at = (sorted.length - 1) * share;
  const below = sorted[Math.floor(at)];
  return Math.round(below + (sorted[Math.ceil(at)] - below) * (at - Math.floor(at)));
}

function countedFrom(targets, now) {
  const countFrom = Date.parse(targets.countRoundsFrom);
  if (!Number.isFinite(countFrom)) throw new Error("PREP_TIME_COUNT_ROUNDS_FROM_INVALID");
  return Math.max(now - targets.windowHours * HOUR_MS, countFrom);
}

function roundsIn(phases, group, from) {
  return phases.filter(
    ({ id, created_at }) =>
      Date.parse(created_at) >= from &&
      id.startsWith(group.idPrefix) &&
      !(group.exceptPrefixes ?? []).some((prefix) => id.startsWith(prefix)),
  );
}

export function judge(phases, targets, now) {
  const from = countedFrom(targets, now);
  return targets.groups.map((group) => {
    const prep = roundsIn(phases, group, from)
      .map(({ request_ms }) => request_ms)
      .filter((ms) => typeof ms === "number");
    if (prep.length < targets.minimumRounds)
      return { name: group.name, rounds: prep.length, verdict: "too_few" };
    const medianMs = percentile(prep, 0.5);
    const p90Ms = percentile(prep, 0.9);
    const slow = medianMs > group.medianMs || p90Ms > group.p90Ms;
    return {
      name: group.name,
      rounds: prep.length,
      medianMs,
      p90Ms,
      limits: { medianMs: group.medianMs, p90Ms: group.p90Ms },
      verdict: slow ? "slow" : "ok",
    };
  });
}

export function report(results) {
  return results.map((result) => {
    if (result.verdict === "too_few")
      return `PREP_TIME_TOO_FEW ${result.name}：只有 ${result.rounds} 轮，这次不判`;
    const measured = `中位 ${result.medianMs} 毫秒（上限 ${result.limits.medianMs}），最慢一成 ${result.p90Ms} 毫秒起（上限 ${result.limits.p90Ms}），共 ${result.rounds} 轮`;
    return result.verdict === "slow"
      ? `PREP_TIME_SLOW ${result.name}：${measured}`
      : `PREP_TIME_OK ${result.name}：${measured}`;
  });
}

export function judgeFirstWords(phases, targets, now) {
  const limits = targets.firstWords;
  const spoken = roundsIn(phases, limits, countedFrom(targets, now)).filter(
    ({ first_text_ms }) => typeof first_text_ms === "number",
  );
  const lookups = spoken.filter(({ tools }) => tools > 0);
  const answers = lookups.map(({ answer_ms }) => answer_ms).filter((ms) => typeof ms === "number");
  const lines = [];
  let failed = false;
  if (spoken.length < targets.minimumRounds)
    lines.push(`FIRST_WORDS_TOO_FEW 第一个字：只有 ${spoken.length} 轮，这次不判`);
  else {
    const first = spoken.map(({ first_text_ms }) => first_text_ms);
    const [medianMs, p90Ms] = [percentile(first, 0.5), percentile(first, 0.9)];
    const slow = medianMs > limits.medianMs || p90Ms > limits.p90Ms;
    failed ||= slow;
    lines.push(
      `${slow ? "FIRST_WORDS_SLOW" : "FIRST_WORDS_OK"} 第一个字：中位 ${medianMs} 毫秒（上限 ${limits.medianMs}），最慢一成 ${p90Ms} 毫秒起（上限 ${limits.p90Ms}），共 ${first.length} 轮`,
    );
  }
  if (lookups.length < targets.minimumRounds)
    lines.push(`FIRST_WORDS_TOO_FEW 先开口：只有 ${lookups.length} 轮要用工具，这次不判`);
  else {
    const before = lookups.filter(({ tools_before_text }) => tools_before_text === 0).length;
    const silent = before / lookups.length < limits.spokenFirstShare;
    failed ||= silent;
    lines.push(
      `${silent ? "FIRST_WORDS_SILENT" : "FIRST_WORDS_OK"} 先开口：要用工具的 ${lookups.length} 轮里 ${before} 轮先说了一句（下限 ${limits.spokenFirstShare * 100}%）`,
    );
  }
  if (answers.length > 0)
    lines.push(
      `ANSWER_START 要用工具的回答：中位 ${percentile(answers, 0.5)} 毫秒，最慢一成 ${percentile(answers, 0.9)} 毫秒起，共 ${answers.length} 轮（最后一次查完后模型开始作答的时刻，只记录）`,
    );
  return { lines, failed };
}

function main(file, targetsFile) {
  const targets = JSON.parse(readFileSync(targetsFile, "utf8"));
  const phases = phasesFrom(readFileSync(file, "utf8"));
  const now = Date.now();
  const results = judge(phases, targets, now);
  const firstWords = judgeFirstWords(phases, targets, now);
  for (const line of [...report(results), ...firstWords.lines]) console.log(line);
  if (firstWords.failed || results.some(({ verdict }) => verdict === "slow")) process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const file = process.argv[2];
  if (!file) {
    console.error("用法：prep-time-gate.mjs <run-timeline 的输出文件> [上限文件]");
    process.exitCode = 2;
  } else main(file, process.argv[3] ?? path.join(repositoryRoot, TARGETS_FILE));
}
