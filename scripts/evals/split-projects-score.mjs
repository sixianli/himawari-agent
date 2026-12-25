import path from "node:path";
import { printedAsExpected } from "./whole-projects-score.mjs";

export const WAYS = ["whole", "split"];
const GOAL_LIMIT = 4000;
const REQUIREMENTS_LIMIT = 20;
const TITLE_LIMIT = 20;

const isText = (value) => typeof value === "string" && value.trim() !== "";
const isLine = (value) => [value].flat().every((line) => typeof line === "string");

export function wholeGoal({ what, rules, parts }) {
  return [what, rules, ...parts.map(({ title, text }) => `【${title}】${text}`)].join("\n\n");
}

export function orderOf(project, way) {
  const { parts } = project;
  const [first, ...others] = parts;
  const common = {
    action: "start",
    project: project.project,
    repository: project.repository,
    avoid: "不发布到任何地方，不装依赖，不做说明里没写的功能",
  };
  if (way === "whole")
    return {
      ...common,
      title: "做出来",
      goal: wholeGoal(project),
      background: "自己家里用，以后还会接着加功能",
      done_when: parts.flatMap(({ done_when }) => done_when),
    };
  const owners = `这个项目分成 ${parts.length} 件，每件一个人做：${parts.map(({ title }) => title).join("、")}。上面是整个项目的说明，你只做分给你的那一件，别的件由别人做。每件的代码各放一个文件、自己登记，少改别人的文件。`;
  return {
    ...common,
    title: first.title,
    goal: `${wholeGoal(project)}\n\n${owners}`,
    background: `自己家里用，以后还会接着加功能。分给你的是“${first.title}”，合进主分支以后别的件才开始，要给它们留好登记的地方。`,
    done_when: first.done_when,
    also: others.map(({ title, text, done_when, after }) => ({
      title,
      text: `分给你的是“${title}”：\n${text}`,
      done_when,
      ...(after === undefined ? {} : { after }),
    })),
  };
}

export function datasetProblems(dataset) {
  const problems = [];
  const seen = new Set();
  for (const project of dataset?.questions ?? []) {
    const { id, parts = [], checks = [] } = project;
    if (!isText(id) || seen.has(id)) problems.push(`${id} 没有编号或重复`);
    seen.add(id);
    for (const name of ["project", "repository", "test", "what", "rules"])
      if (!isText(project[name])) problems.push(`${id} 没写 ${name}`);
    if (parts.length < 2) problems.push(`${id} 只有一件，比不出拆不拆`);
    const titles = [];
    for (const { title, text, done_when, after } of parts) {
      if (!isText(title) || title.length > TITLE_LIMIT || !isText(text) || !done_when?.length)
        problems.push(`${id} 的“${title}”没写全`);
      if ((titles.length === 0) !== (after === undefined) || (after && !titles.includes(after)))
        problems.push(`${id} 的“${title}”要排在它等的那件后面`);
      titles.push(title);
    }
    for (const way of WAYS)
      if (orderOf(project, way).goal.length > GOAL_LIMIT) problems.push(`${id} 的说明太长`);
    if (parts.flatMap(({ done_when }) => done_when).length > REQUIREMENTS_LIMIT)
      problems.push(`${id} 的清单太长，一条线做到底放不下`);
    const names = new Set();
    for (const { id: name, files, command, printsLines } of checks) {
      if (!isText(name) || names.has(name)) problems.push(`${id} 的检查 ${name} 没有名字或重名`);
      names.add(name);
      if (
        !isText(command) ||
        !printsLines?.length ||
        !printsLines.every(isLine) ||
        Object.keys(files ?? {}).some((file) => path.isAbsolute(file) || file.includes(".."))
      )
        problems.push(`${id} 的检查 ${name} 没写全`);
    }
    if (checks.length === 0) problems.push(`${id} 没有藏着的检查`);
  }
  if (seen.size === 0) problems.push("没有题");
  return problems;
}

export function scoreChecks(checks, ran) {
  return checks.map(({ id, printsLines }, index) => {
    const result = ran[index];
    return {
      id,
      ok: result !== undefined && printedAsExpected(result.printed, printsLines),
      printed: result?.printed.slice(0, 1_500) ?? "",
      complained: result?.complained.slice(-1_000) ?? "",
    };
  });
}

export function compareWays(trials) {
  const total = (way, pick) =>
    trials.filter((trial) => trial.way === way).reduce((sum, trial) => sum + pick(trial), 0);
  return Object.fromEntries(
    WAYS.map((way) => [
      way,
      {
        trials: trials.filter((trial) => trial.way === way).length,
        saidDone: total(way, ({ saidDone }) => Number(saidDone)),
        passed: total(way, ({ checks }) => checks.filter(({ ok }) => ok).length),
        checks: total(way, ({ checks }) => checks.length),
        minutes: total(way, ({ minutes }) => minutes),
        spentUsd: total(way, ({ spentUsd }) => spentUsd),
      },
    ]),
  );
}
