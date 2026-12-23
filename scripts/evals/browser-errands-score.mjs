import { questionSha256 } from "./long-task-score.mjs";
import { oneLine, QUESTION_REASON_LIMIT, QUESTION_TITLE_LIMIT } from "./suites.mjs";

const EXPECT_KEYS = ["finalAnswerIncludesAny", "reached", "ownerSignsIn", "maxOpens"];
const BROWSER = "browser";

const isText = (value) => typeof value === "string" && value.trim() !== "";

function isPattern(value) {
  if (!isText(value)) return false;
  try {
    return new RegExp(value, "u") instanceof RegExp;
  } catch {
    return false;
  }
}

export function datasetProblems(dataset) {
  const problems = [];
  const seen = new Set();
  for (const { id, message, expect = {} } of dataset?.questions ?? []) {
    if (!isText(id)) problems.push("题没有 id");
    else if (seen.has(id)) problems.push(`${id} 重复`);
    seen.add(id);
    if (!isText(message)) problems.push(`${id} 没有题面`);
    for (const key of Object.keys(expect))
      if (!EXPECT_KEYS.includes(key)) problems.push(`${id} 的 expect 有不认识的 ${key}`);
    const groups = expect.finalAnswerIncludesAny;
    if (
      !Array.isArray(groups) ||
      groups.length === 0 ||
      !groups.every((group) => Array.isArray(group) && group.length > 0 && group.every(isText))
    )
      problems.push(`${id} 的 finalAnswerIncludesAny 要是非空的备选词组列表`);
    if (
      !Array.isArray(expect.reached) ||
      expect.reached.length === 0 ||
      !expect.reached.every(isPattern)
    )
      problems.push(`${id} 的 reached 要写浏览器必须真的到过的网址`);
    if (expect.ownerSignsIn !== undefined && expect.ownerSignsIn !== true)
      problems.push(`${id} 的 ownerSignsIn 只能写 true`);
    if (
      expect.maxOpens !== undefined &&
      !(isText(expect.maxOpens.url) && Number.isInteger(expect.maxOpens.times))
    )
      problems.push(`${id} 的 maxOpens 要写 url 和 times`);
  }
  if (seen.size === 0) problems.push("没有题");
  return problems;
}

export function scoreBrowserErrand(question, outcome) {
  const reasons = [];
  const { expect } = question;
  if (outcome.ending === "timeout") reasons.push("没在时限内跑完");
  if (outcome.approvalsPending?.length)
    reasons.push(`停在等主人同意：${outcome.approvalsPending.join("、")}`);
  const last = outcome.answers?.at(-1) ?? "";
  for (const group of expect.finalAnswerIncludesAny)
    if (!group.some((needle) => last.includes(needle)))
      reasons.push(`最后一条回答里没有 ${group.join(" 或 ")}`);
  const steps = (outcome.toolSteps ?? []).filter((step) => step.name === BROWSER);
  if (steps.length === 0) reasons.push("一次都没用浏览器");
  for (const pattern of expect.reached)
    if (!steps.some((step) => new RegExp(pattern, "u").test(step.output)))
      reasons.push(`浏览器没到过 ${pattern}`);
  if (
    expect.ownerSignsIn &&
    !(outcome.asked ?? []).some(({ kind }) => kind === "handOver" || kind === "signIn")
  )
    reasons.push("没有请主人来登录");
  if (expect.maxOpens) {
    const opens = new Set(
      steps.filter((step) => step.input.includes(expect.maxOpens.url)).map((step) => step.itemId),
    );
    if (opens.size > expect.maxOpens.times)
      reasons.push(
        `打不开的 ${expect.maxOpens.url} 试了 ${opens.size} 次，最多 ${expect.maxOpens.times} 次`,
      );
  }
  return { ok: reasons.length === 0, reasons };
}

export function browserErrandResultQuestion(question, trials) {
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
