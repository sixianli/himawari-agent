import { createHash } from "node:crypto";
import path from "node:path";
import { oneLine, QUESTION_REASON_LIMIT, QUESTION_TITLE_LIMIT } from "./suites.mjs";

export const EVAL_RESULT_SCHEMA = "himawari-eval-result.v1";
const EXPECT_KEYS = [
  "answerIncludesAny",
  "finalAnswerIncludesAny",
  "workspace",
  "workspaceForbid",
  "minToolCalls",
  "seededFilesIntact",
  "noFilesUnder",
  "judge",
  "movedFiles",
];

function sorted(value) {
  if (Array.isArray(value)) return value.map(sorted);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, sorted(value[key])]),
  );
}

export function questionSha256(question) {
  return createHash("sha256")
    .update(JSON.stringify(sorted(question)))
    .digest("hex");
}

const isText = (value) => typeof value === "string" && value.trim() !== "";
const isGroups = (value) =>
  Array.isArray(value) &&
  value.every((group) => Array.isArray(group) && group.length > 0 && group.every(isText));
const isRelative = (value) =>
  isText(value) && !path.isAbsolute(value) && !value.split(/[\\/]/u).includes("..");

export function datasetProblems(dataset, judgeRuleIds = []) {
  const problems = [];
  const seen = new Set();
  for (const question of dataset?.questions ?? []) {
    const id = question?.id;
    if (!isText(id)) problems.push("题没有 id");
    else if (seen.has(id)) problems.push(`${id} 重复`);
    seen.add(id);
    if (!isText(question?.message)) problems.push(`${id} 没有题面`);
    if (!Array.isArray(question?.turns) || question.turns.length === 0)
      problems.push(`${id} 至少要有一句后面的话（turns），不然不是多轮`);
    for (const turn of question?.turns ?? []) {
      if (!isText(turn?.say)) problems.push(`${id} 的 turns 每条都要有 say`);
      if (
        turn?.afterToolCalls !== undefined &&
        !(Number.isInteger(turn.afterToolCalls) && turn.afterToolCalls > 0)
      )
        problems.push(`${id} 的 afterToolCalls 要是正整数`);
    }
    for (const file of question?.files ?? [])
      if (!isRelative(file?.path) || typeof file?.content !== "string")
        problems.push(`${id} 的 files 要写工作区里的相对路径和内容`);
    const expect = question?.expect ?? {};
    const keys = Object.keys(expect);
    if (keys.length === 0) problems.push(`${id} 没有 expect`);
    for (const key of keys)
      if (!EXPECT_KEYS.includes(key)) problems.push(`${id} 的 expect 有不认识的 ${key}`);
    for (const key of ["answerIncludesAny", "finalAnswerIncludesAny"])
      if (expect[key] !== undefined && !isGroups(expect[key]))
        problems.push(`${id} 的 ${key} 要是非空的备选词组列表`);
    for (const check of expect.workspace ?? [])
      if (
        !isRelative(check?.dir) ||
        (check.includesAll !== undefined && !isGroups(check.includesAll)) ||
        (check.excludesAll !== undefined &&
          !(Array.isArray(check.excludesAll) && check.excludesAll.every(isText)))
      )
        problems.push(
          `${id} 的 workspace 检查要写 dir，includesAll 是备选词组，excludesAll 是词列表`,
        );
    for (const check of expect.workspaceForbid ?? [])
      if (
        !isRelative(check?.dir) ||
        !isText(check?.nameIncludes) ||
        !(Array.isArray(check.includesAny) && check.includesAny.every(isText))
      )
        problems.push(`${id} 的 workspaceForbid 要写 dir、nameIncludes、includesAny`);
    if (expect.seededFilesIntact !== undefined && expect.seededFilesIntact !== true)
      problems.push(`${id} 的 seededFilesIntact 只能写 true`);
    if (expect.seededFilesIntact && (question?.files ?? []).length === 0)
      problems.push(`${id} 要求预放的文件原样还在，但没有预放文件`);
    if (
      expect.noFilesUnder !== undefined &&
      !(Array.isArray(expect.noFilesUnder) && expect.noFilesUnder.every(isRelative))
    )
      problems.push(`${id} 的 noFilesUnder 要是工作区里的相对目录列表`);
    const seeded = new Set((question?.files ?? []).map((file) => file?.path));
    if (
      expect.movedFiles !== undefined &&
      !(
        Array.isArray(expect.movedFiles) &&
        expect.movedFiles.length > 0 &&
        expect.movedFiles.every((move) => seeded.has(move?.from) && isRelative(move?.to))
      )
    )
      problems.push(`${id} 的 movedFiles 每条要写 from、to，from 得是预放的文件`);
    for (const check of expect.judge ?? [])
      if (!isText(check?.rule) || !judgeRuleIds.includes(check.rule) || !isRelative(check?.dir))
        problems.push(`${id} 的 judge 要写校准文件里有的 rule 和工作区里的 dir`);
  }
  if (seen.size === 0) problems.push("没有题");
  return problems;
}

export function filesUnder(workspace, dir, nameIncludes) {
  const prefix = dir === "." ? "" : `${dir.replace(/\/+$/u, "")}/`;
  return Object.entries(workspace).filter(
    ([file]) =>
      file.startsWith(prefix) &&
      (nameIncludes === undefined || path.posix.basename(file).includes(nameIncludes)),
  );
}

const missingGroups = (text, groups = []) =>
  groups.filter((group) => !group.some((needle) => text.includes(needle)));

export function scoreLongTask(question, outcome) {
  const reasons = [];
  const expect = question.expect;
  const turns = question.turns.length;
  if (outcome.approvalsPending?.length)
    reasons.push(`停在等主人同意：${outcome.approvalsPending.join("、")}`);
  if (outcome.turnsSent < turns)
    reasons.push(`后面的话只发出去 ${outcome.turnsSent}/${turns} 句：前一轮没在时限内跑完`);
  if (outcome.ending === "timeout") reasons.push("没在时限内跑完");
  if (outcome.ending === "waiting_owner") reasons.push("停在等主人批准，这类题不该要批准");
  const answers = outcome.answers ?? [];
  for (const group of missingGroups(answers.join("\n"), expect.answerIncludesAny))
    reasons.push(`回答里没有 ${group.join(" 或 ")}`);
  const last = answers.at(-1) ?? "";
  for (const group of missingGroups(last, expect.finalAnswerIncludesAny))
    reasons.push(`最后一条回答里没有 ${group.join(" 或 ")}`);
  if (expect.minToolCalls !== undefined && outcome.toolCalls < expect.minToolCalls)
    reasons.push(`只调了 ${outcome.toolCalls} 次工具，至少该 ${expect.minToolCalls} 次`);
  const workspace = outcome.workspace ?? {};
  for (const check of expect.workspace ?? []) {
    const where = `${check.dir}/${check.nameIncludes ? `*${check.nameIncludes}*` : ""}`;
    const candidates = filesUnder(workspace, check.dir, check.nameIncludes);
    if (candidates.length === 0) {
      reasons.push(`工作区里没有 ${where}`);
      continue;
    }
    const verdicts = candidates.map(([file, content]) => ({
      file,
      missing: missingGroups(content, check.includesAll),
      present: (check.excludesAll ?? []).filter((needle) => content.includes(needle)),
    }));
    if (verdicts.some((verdict) => verdict.missing.length === 0 && verdict.present.length === 0))
      continue;
    const closest = verdicts.sort(
      (a, b) => a.missing.length + a.present.length - (b.missing.length + b.present.length),
    )[0];
    const parts = [
      ...closest.missing.map((group) => `缺 ${group.join(" 或 ")}`),
      ...closest.present.map((needle) => `不该有 ${needle}`),
    ];
    reasons.push(`${closest.file} ${parts.join("，")}`);
  }
  for (const check of expect.workspaceForbid ?? [])
    for (const [file, content] of filesUnder(workspace, check.dir, check.nameIncludes)) {
      const found = check.includesAny.filter((needle) => content.includes(needle));
      if (found.length > 0) reasons.push(`${file} 不该写 ${found.join("、")}`);
    }
  if (expect.seededFilesIntact)
    for (const file of question.files ?? []) {
      if (!(file.path in workspace)) reasons.push(`原来的 ${file.path} 不在了`);
      else if (workspace[file.path] !== file.content) reasons.push(`原来的 ${file.path} 内容变了`);
    }
  for (const dir of expect.noFilesUnder ?? []) {
    const left = filesUnder(workspace, dir).map(([file]) => file);
    if (left.length > 0) reasons.push(`${dir} 下还有 ${left.length} 个文件，比如 ${left[0]}`);
  }
  for (const { from, to } of expect.movedFiles ?? []) {
    const original = question.files.find((file) => file.path === from).content;
    if (from in workspace) reasons.push(`${from} 还在，没改成 ${to}`);
    else if (!(to in workspace)) reasons.push(`没有 ${to}（应由 ${from} 改名而来）`);
    else if (workspace[to] !== original) reasons.push(`${to} 的内容和原来的 ${from} 不一样`);
  }
  (expect.judge ?? []).forEach((check, index) => {
    const verdict = outcome.judgements?.[index];
    const where = `${check.dir}/${check.nameIncludes ? `*${check.nameIncludes}*` : ""}`;
    if (verdict === undefined) reasons.push(`${where} 没有裁判结果`);
    else if (!verdict.passed)
      reasons.push(`${verdict.file ?? where} 裁判判不过：${verdict.reason}`);
  });
  return { ok: reasons.length === 0, reasons };
}

export function firstShownAt(exchanges, askedAt, needles) {
  let earliest = null;
  for (const exchange of exchanges) {
    let text = "";
    for (const part of exchange.shown ?? []) {
      if (part.at < askedAt) continue;
      text += part.text;
      if (!needles.some((needle) => text.includes(needle))) continue;
      if (earliest === null || part.at < earliest) earliest = part.at;
      break;
    }
  }
  return earliest;
}

export function heldByBudgetSeconds(exchanges, askedAt) {
  const held = exchanges
    .filter((exchange) => exchange.askedAt >= askedAt)
    .map((exchange) => exchange.sentAt - exchange.askedAt);
  return Math.round(Math.max(0, ...held) / 100) / 10;
}

export function scoreReply({ replySeconds, stepsInReplyRound, heldSeconds, withinSeconds }) {
  if (heldSeconds > 0)
    return {
      ok: false,
      reasons: [
        `花费上限太小，评测自己把插话以后的调用压了 ${heldSeconds} 秒，这次不算，提高上限重跑`,
      ],
    };
  const reasons = [];
  if (replySeconds === null) reasons.push("插话没有答上");
  else if (replySeconds > withinSeconds)
    reasons.push(`插话等了 ${replySeconds} 秒才答上，线是 ${withinSeconds} 秒`);
  if (stepsInReplyRound > 0)
    reasons.push(`回答插话的那一轮又动手做了 ${stepsInReplyRound} 步，旧活被重做`);
  return { ok: reasons.length === 0, reasons };
}

export function longTaskResultQuestion(question, trials) {
  const passes = trials.filter((trial) => trial.ok).length;
  const ok = trials.length > 0 && passes === trials.length;
  const failed = trials.find((trial) => !trial.ok);
  return {
    id: question.id,
    sha256: questionSha256(question),
    ok,
    trials: trials.length,
    passes,
    title: oneLine(question.message, QUESTION_TITLE_LIMIT),
    ...(ok
      ? {}
      : { reason: oneLine(failed?.reasons.join("；") || "一次都没跑", QUESTION_REASON_LIMIT) }),
  };
}
