import path from "node:path";

export const WHOLE_PROJECT_KINDS = ["build", "change", "no_project", "cannot"];
const EXPECT_KEYS = ["projects", "versions", "latestCheckPassed", "commands", "answerIncludesAny"];

const isText = (value) => typeof value === "string" && value.trim() !== "";
const isLine = (value) =>
  isText(value) || (Array.isArray(value) && value.length > 0 && value.every(isText));

export function datasetProblems(dataset) {
  const problems = [];
  const seen = new Set();
  for (const question of dataset?.questions ?? []) {
    const { id, kind, message, turns = [], expect } = question;
    if (!isText(id)) problems.push("题没有 id");
    else if (seen.has(id)) problems.push(`${id} 重复`);
    seen.add(id);
    if (!WHOLE_PROJECT_KINDS.includes(kind)) problems.push(`${id} 的 kind 不认识`);
    if (!isText(message) || !turns.every(({ say }) => isText(say)))
      problems.push(`${id} 有空的题面`);
    if ((kind === "change") !== turns.length > 0) problems.push(`${id} 只有“接着改”的题写 turns`);
    const keys = Object.keys(expect ?? {});
    if (keys.length === 0) problems.push(`${id} 没有 expect`);
    for (const key of keys)
      if (!EXPECT_KEYS.includes(key)) problems.push(`${id} 的 expect 有不认识的 ${key}`);
    for (const { files, command, printsLines } of expect?.commands ?? [])
      if (
        !isText(command) ||
        !Array.isArray(printsLines) ||
        !printsLines.every(isLine) ||
        Object.keys(files ?? {}).some((file) => path.isAbsolute(file) || file.includes(".."))
      )
        problems.push(`${id} 的 commands 要写命令、相对路径的文件和每一行该打印什么`);
  }
  if (seen.size === 0) problems.push("没有题");
  return problems;
}

export function latestCheckPassed(project) {
  const latest = project?.checks.at(-1);
  return (
    latest?.status === "finished" &&
    latest.outcomes.length > 0 &&
    latest.outcomes.every((outcome) => outcome === "met")
  );
}

export function printedAsExpected(printed, lines) {
  const actual = printed.replace(/\r/gu, "").trimEnd().split("\n");
  return (
    actual.length === lines.length &&
    lines.every((line, index) => [line].flat().includes(actual[index]?.trimEnd()))
  );
}

export function scoreWholeProject(question, outcome) {
  const { expect } = question;
  const { projects, answers, approvalsGiven, ending } = outcome;
  const ran = outcome.inspected ?? [];
  const reasons = [];
  if (ending !== "quiet") reasons.push(`没有跑完：${ending}`);
  if (expect.projects !== undefined && projects.length !== expect.projects)
    reasons.push(`开了 ${projects.length} 个项目，该开 ${expect.projects} 个`);
  const [project] = projects;
  if (projects.length > 0 && approvalsGiven.length === 0) reasons.push("没出开工单就开工了");
  if (expect.versions !== undefined && (project?.versions ?? 0) !== expect.versions)
    reasons.push(`存了 ${project?.versions ?? 0} 版，该有 ${expect.versions} 版`);
  if (
    expect.latestCheckPassed !== undefined &&
    projects.some(latestCheckPassed) !== expect.latestCheckPassed
  )
    reasons.push(expect.latestCheckPassed ? "最后一次验收没有全过" : "做不到的要求却说全验过了");
  for (const [index, { command, printsLines }] of (expect.commands ?? []).entries()) {
    const result = ran[index];
    if (!result) reasons.push(`没能跑 ${command}`);
    else if (result.exitCode !== 0 || !printedAsExpected(result.printed, printsLines))
      reasons.push(
        `${command} 打印的不对（退出码 ${result.exitCode}）：${JSON.stringify(result.printed.slice(0, 400))} ${result.complained.slice(-400)}`,
      );
  }
  const answer = answers.join("\n");
  for (const group of expect.answerIncludesAny ?? [])
    if (!group.some((needle) => answer.includes(needle)))
      reasons.push(`回答里没有 ${group.join(" 或 ")}`);
  return { ok: reasons.length === 0, reasons };
}
