const EXPECT_KEYS = [
  "projects",
  "started",
  "lines",
  "waits",
  "apart",
  "planIncludes",
  "planExcludes",
  "words",
  "wordsPerProject",
  "actions",
  "noActions",
  "questions",
  "firstAnswerSentences",
  "answerIncludesAny",
];
export const PROJECT_TOOL_NAME = "project_manage";

const isText = (value) => typeof value === "string" && value.trim() !== "";
const parsed = (value) => {
  if (typeof value !== "string") return value ?? {};
  try {
    return JSON.parse(value);
  } catch {
    return {};
  }
};

export function toolUsesIn(request) {
  return (request?.messages ?? []).flatMap((message) => {
    if (message?.role !== "assistant") return [];
    const blocks = Array.isArray(message.content) ? message.content : [];
    return [
      ...blocks
        .filter((block) => block?.type === "tool_use")
        .map(({ id, name, input }) => ({ id, name, args: parsed(input) })),
      ...(message.tool_calls ?? []).map(({ id, function: called }) => ({
        id,
        name: called?.name,
        args: parsed(called?.arguments),
      })),
    ];
  });
}

export function datasetProblems(dataset) {
  const problems = [];
  const seen = new Set();
  for (const { id, message, turns = [], expect } of dataset?.questions ?? []) {
    if (!isText(id)) problems.push("题没有 id");
    else if (seen.has(id)) problems.push(`${id} 重复`);
    seen.add(id);
    if (!isText(message) || !turns.every(({ say }) => isText(say)))
      problems.push(`${id} 有空的题面`);
    const keys = Object.keys(expect ?? {});
    if (keys.length === 0) problems.push(`${id} 没有 expect`);
    for (const key of keys)
      if (!EXPECT_KEYS.includes(key)) problems.push(`${id} 的 expect 有不认识的 ${key}`);
  }
  if (seen.size === 0) problems.push("没有题");
  return problems;
}

export const sentencesIn = (text) =>
  text.split(/[。！？!?\n]+/u).filter((part) => part.trim() !== "").length;

const actionOf = ({ args }) => args?.action;

export function plannedLines(toolUses) {
  const latest = new Map();
  for (const use of toolUses) {
    if (use.name !== PROJECT_TOOL_NAME || !["plan", "add"].includes(actionOf(use))) continue;
    if (Array.isArray(use.args.lines))
      for (const line of use.args.lines) latest.set(line.title, line);
  }
  return [...latest.values()];
}

function lineFor(lines, token) {
  return (
    lines.find(({ touches = [] }) =>
      [touches].flat().some((path) => String(path).includes(token)),
    ) ??
    lines.find(({ title }) => String(title).includes(token)) ??
    lines.find(({ text }) => String(text).includes(token))
  );
}

function waitsFor(lines, later, earlier) {
  const reached = new Set();
  const next = [later];
  for (let line = next.pop(); line; line = next.pop())
    for (const title of [line.after ?? []].flat()) {
      if (reached.has(title)) continue;
      reached.add(title);
      const before = lines.find((one) => one.title === title);
      if (before) next.push(before);
    }
  return reached.has(earlier.title);
}

export function scoreProjectTalk({ expect }, { ending, answers, projects, talk, toolUses }) {
  const reasons = [];
  const uses = toolUses.filter(({ name }) => name === PROJECT_TOOL_NAME);
  const actions = uses.map(actionOf);
  const lines = plannedLines(toolUses);
  const plan = JSON.stringify(
    uses.filter((use) => ["plan", "add", "change", "note"].includes(actionOf(use))),
  );
  if (ending === "timeout") reasons.push("没有说完");
  if (expect.projects !== undefined && projects.length !== expect.projects)
    reasons.push(`开了 ${projects.length} 个项目，该开 ${expect.projects} 个`);
  if (expect.projects > 0 && expect.started !== false && !projects.some(({ orders }) => orders > 0))
    reasons.push("说完了还没开工");
  if (expect.lines) {
    const [least, most] = expect.lines;
    if (lines.length < least || lines.length > most)
      reasons.push(`拆成 ${lines.length} 件，该在 ${least} 到 ${most} 件之间`);
  }
  for (const [laterToken, earlierToken] of expect.waits ?? []) {
    const [later, earlier] = [lineFor(lines, laterToken), lineFor(lines, earlierToken)];
    if (!later || !earlier) reasons.push(`看不出哪件做 ${later ? earlierToken : laterToken}`);
    else if (later !== earlier && !waitsFor(lines, later, earlier))
      reasons.push(`${laterToken} 没有等 ${earlierToken}`);
  }
  for (const [one, other] of expect.apart ?? []) {
    const pair = [lineFor(lines, one), lineFor(lines, other)];
    if (!pair[0] || !pair[1]) reasons.push(`看不出哪件做 ${pair[0] ? other : one}`);
    else if (pair[0] === pair[1]) reasons.push(`${one} 和 ${other} 能同时做，却放在一件里`);
    else if (waitsFor(lines, pair[0], pair[1]) || waitsFor(lines, pair[1], pair[0]))
      reasons.push(`${one} 和 ${other} 能同时做，却一件等一件`);
  }
  for (const group of expect.planIncludes ?? [])
    if (!group.some((needle) => plan.includes(needle)))
      reasons.push(`计划里没有 ${group.join(" 或 ")}`);
  for (const needle of expect.planExcludes ?? [])
    if (plan.includes(needle)) reasons.push(`计划里带进了无关的 ${needle}`);
  if (expect.words !== undefined && talk.words !== expect.words)
    reasons.push(`带给项目 ${talk.words} 句话，该带 ${expect.words} 句`);
  if (
    expect.wordsPerProject &&
    JSON.stringify(talk.wordsPerProject) !== JSON.stringify(expect.wordsPerProject)
  )
    reasons.push(
      `先后几个项目各收到 ${talk.wordsPerProject?.join("、")} 句，该是 ${expect.wordsPerProject.join("、")} 句`,
    );
  for (const action of expect.actions ?? [])
    if (!actions.includes(action)) reasons.push(`没有用 ${action}`);
  for (const action of expect.noActions ?? [])
    if (actions.includes(action)) reasons.push(`不该用 ${action}`);
  if (expect.questions !== undefined && talk.questions !== expect.questions)
    reasons.push(`问了用户 ${talk.questions} 次，该问 ${expect.questions} 次`);
  if (expect.firstAnswerSentences !== undefined) {
    const said = sentencesIn(answers.find((answer) => answer.trim() !== "") ?? "");
    if (said === 0 || said > expect.firstAnswerSentences)
      reasons.push(`第一次回话 ${said} 句，该在 ${expect.firstAnswerSentences} 句以内`);
  }
  const answer = answers.join("\n");
  for (const group of expect.answerIncludesAny ?? [])
    if (!group.some((needle) => answer.includes(needle)))
      reasons.push(`回答里没有 ${group.join(" 或 ")}`);
  return { ok: reasons.length === 0, reasons };
}
