import { readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const TARGETS_FILE = "ci/prep-time-targets.json";
const PHASE = "OPS_TIMELINE_PHASE ";
const WORDS = "OPS_TIMELINE_WORDS ";
const HOUR_MS = 3_600_000;
const FOR_A_JOB = new Set(["this_job", "job_done"]);
const ROUNDS_TO_CALL_IT_BROKEN = 5;
const JOB_GAVE_UP = new Set(["failed", "cancelled"]);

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

export function wordsFrom(log) {
  return log
    .split("\n")
    .filter((line) => line.includes(WORDS))
    .map((line) => JSON.parse(line.slice(line.indexOf(WORDS) + WORDS.length)));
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

function waitedForAnother({ waited_for, waited_ms }) {
  return typeof waited_for === "string" && typeof waited_ms === "number";
}

function pickedRecall({ pick_ms }) {
  return typeof pick_ms === "number";
}

function heldUpByPicking(round) {
  if (!pickedRecall(round)) return false;
  if (typeof round.picked_ms !== "number" || typeof round.formed_ms !== "number")
    throw new Error(`PREP_TIME_PICKED_AT_MISSING ${round.id}`);
  return round.picked_ms <= round.formed_ms;
}

function ownPrep(round) {
  const prep =
    round.request_ms -
    (waitedForAnother(round) ? round.waited_ms : 0) -
    (heldUpByPicking(round) ? round.pick_ms : 0);
  if (prep < 0) throw new Error(`PREP_TIME_NEGATIVE ${round.id} ${prep}`);
  return prep;
}

export function judgeRecallPicks(phases, targets, now) {
  const limits = targets.recallPick;
  if (!Number.isFinite(limits?.medianMs) || !Number.isFinite(limits?.p90Ms))
    throw new Error("RECALL_PICK_LIMIT_INVALID");
  const from = Math.max(countedFrom(targets, now), Date.parse(limits.countRoundsFrom));
  if (!Number.isFinite(from)) throw new Error("RECALL_PICK_COUNT_ROUNDS_FROM_INVALID");
  const picks = phases
    .filter((round) => Date.parse(round.created_at) >= from && pickedRecall(round))
    .map(({ pick_ms }) => pick_ms);
  if (picks.length >= ROUNDS_TO_CALL_IT_BROKEN && picks.every((ms) => ms >= limits.p90Ms))
    return {
      failed: true,
      lines: [
        `RECALL_PICK_NEVER_ANSWERS 挑旧对话：${picks.length} 轮每一轮都到了 ${limits.p90Ms} 毫秒上限，一段都没挑出来；查 I-261229-z7fb 为什么又出现`,
      ],
    };
  if (picks.length < targets.minimumRounds)
    return {
      failed: false,
      lines: [`RECALL_PICK_TOO_FEW 挑旧对话：只有 ${picks.length} 轮，这次不判`],
    };
  const [medianMs, p90Ms] = [percentile(picks, 0.5), percentile(picks, 0.9)];
  const failed = medianMs > limits.medianMs || p90Ms > limits.p90Ms;
  return {
    failed,
    lines: [
      `${failed ? "RECALL_PICK_SLOW" : "RECALL_PICK_OK"} 挑旧对话：中位 ${medianMs} 毫秒（上限 ${limits.medianMs}），最慢一成 ${p90Ms} 毫秒起（上限 ${limits.p90Ms}），共 ${picks.length} 轮`,
    ],
  };
}

export function judgeWaits(phases, targets, now) {
  const from = countedFrom(targets, now);
  let waits = 0;
  const long = targets.groups.flatMap((group) => {
    const limitMs = group.waitedForOthersMs;
    if (!Number.isFinite(limitMs)) throw new Error("PREP_TIME_WAITED_LIMIT_INVALID");
    const waited = roundsIn(phases, group, from).filter(waitedForAnother);
    waits += waited.length;
    return waited
      .filter(({ waited_ms }) => waited_ms > limitMs)
      .map(
        ({ id, created_at, waited_ms, waited_for }) =>
          `WAITED_TOO_LONG ${id}（${created_at}）因为别的活 ${waited_for} 多等了 ${waited_ms} 毫秒（${group.name}上限 ${limitMs}）`,
      );
  });
  return {
    failed: long.length > 0,
    lines: [
      ...long,
      long.length > 0
        ? `WAITED_TOO_LONG 共 ${long.length} 轮等过头：查 I-261223-ow8q（新问题等旧任务）为什么又出现，在 docs/incidents 里次数加一，再认领这次失败`
        : `WAITED_OK 等过别的活的 ${waits} 轮，都没超过上限`,
    ],
  };
}

export function judge(phases, targets, now) {
  const from = countedFrom(targets, now);
  return targets.groups.map((group) => {
    const prep = roundsIn(phases, group, from)
      .filter(({ request_ms }) => typeof request_ms === "number")
      .map(ownPrep);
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
  if (!Number.isFinite(limits?.answerMedianMs) || !Number.isFinite(limits?.answerP90Ms))
    throw new Error("ANSWER_START_LIMIT_INVALID");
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
  if (answers.length < targets.minimumRounds)
    lines.push(`ANSWER_START_TOO_FEW 要用工具的回答：只有 ${answers.length} 轮，这次不判`);
  else {
    const [medianMs, p90Ms] = [percentile(answers, 0.5), percentile(answers, 0.9)];
    const slow = medianMs > limits.answerMedianMs || p90Ms > limits.answerP90Ms;
    failed ||= slow;
    lines.push(
      `${slow ? "ANSWER_START_SLOW" : "ANSWER_START_OK"} 要用工具的回答：中位 ${medianMs} 毫秒（上限 ${limits.answerMedianMs}），最慢一成 ${p90Ms} 毫秒起（上限 ${limits.answerP90Ms}），共 ${answers.length} 轮（最后一次查完后模型开始作答的时刻）`,
    );
  }
  return { lines, failed };
}

export function judgeWordsHeard(words, targets, now) {
  const limitMs = targets.wordsHeardMs;
  if (!Number.isFinite(limitMs)) throw new Error("WORDS_HEARD_LIMIT_INVALID");
  const unread = words.find((row) => typeof row === "string");
  if (unread !== undefined) {
    const notDeployed = unread.includes("no such table: owner_word_receipts");
    return {
      failed: !notDeployed,
      lines: [
        notDeployed
          ? "WORDS_HEARD_NOT_DEPLOYED 生产上还没有记录每句话几点读到的表，这次不判"
          : `WORDS_HEARD_UNREADABLE ${unread}`,
      ],
    };
  }
  const from = countedFrom(targets, now);
  const counted = words.filter(
    ({ said_at, meant, held }) =>
      Date.parse(said_at) >= from && FOR_A_JOB.has(meant) && held === false,
  );
  const late = counted.filter(({ heard_ms, so_far_ms, job_status, meant }) =>
    heard_ms === null
      ? so_far_ms > limitMs && !(meant === "this_job" && JOB_GAVE_UP.has(job_status))
      : heard_ms > limitMs,
  );
  return {
    failed: late.length > 0,
    lines: [
      ...late.map(
        ({ message, said_at, heard_ms, so_far_ms, job }) =>
          `WORDS_HEARD_LATE ${message}（${said_at}）改 ${job} 的话${heard_ms === null ? `过了 ${so_far_ms} 毫秒还没读到` : `${heard_ms} 毫秒才读到`}（上限 ${limitMs}）`,
      ),
      late.length > 0
        ? `WORDS_HEARD_LATE 共 ${late.length} 句：查 I-261228-tr1q（执行中说的话听不到）为什么又出现，在 docs/incidents 里次数加一，再认领这次失败`
        : `WORDS_HEARD_OK 中途改活的 ${counted.length} 句，都在 ${limitMs} 毫秒内读到`,
    ],
  };
}

export function judgeConversations(phases, targets, now) {
  const { conversationWindowHours: hours } = targets;
  if (!Number.isFinite(hours)) throw new Error("CONVERSATION_WINDOW_INVALID");
  const recent = phases.filter(({ created_at }) => Date.parse(created_at) >= now - hours * HOUR_MS);
  const steppedBack = recent.filter(({ conversation_recoveries }) => conversation_recoveries > 0);
  return {
    failed: steppedBack.length > 0,
    lines:
      steppedBack.length === 0
        ? [`CONVERSATION_OK 最近 ${hours} 小时 ${recent.length} 轮，对话都读得回`]
        : [
            ...steppedBack.map(
              ({ id, created_at }) =>
                `CONVERSATION_STEPPED_BACK ${id}（${created_at}）：上一份对话用不了，退回更早的一轮接着答`,
            ),
            `CONVERSATION_STEPPED_BACK 共 ${steppedBack.length} 轮：用运维命令 run-trace 看这几轮的 runtime.history_recovered（原因和内部错误码），查根因；和 I-261223-y4bh 同类就在它的事故文件里次数加一，再认领这次失败`,
          ],
  };
}

function main(file, targetsFile) {
  const targets = JSON.parse(readFileSync(targetsFile, "utf8"));
  const log = readFileSync(file, "utf8");
  const phases = phasesFrom(log);
  const now = Date.now();
  const results = judge(phases, targets, now);
  const firstWords = judgeFirstWords(phases, targets, now);
  const conversations = judgeConversations(phases, targets, now);
  const waits = judgeWaits(phases, targets, now);
  const heard = judgeWordsHeard(wordsFrom(log), targets, now);
  const picks = judgeRecallPicks(phases, targets, now);
  const windows = [picks, firstWords, conversations, waits, heard];
  for (const line of [...report(results), ...windows.flatMap(({ lines }) => lines)])
    console.log(line);
  if (windows.some(({ failed }) => failed) || results.some(({ verdict }) => verdict === "slow"))
    process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const file = process.argv[2];
  if (!file) {
    console.error("用法：prep-time-gate.mjs <run-timeline 的输出文件> [上限文件]");
    process.exitCode = 2;
  } else main(file, process.argv[3] ?? path.join(repositoryRoot, TARGETS_FILE));
}
