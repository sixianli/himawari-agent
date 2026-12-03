import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

export const SUITE_SCHEMA = "himawari-eval-suite.v1";
export const ROUND_SCHEMA = "himawari-eval-round.v1";
const EVALS_DIRECTORY = "evals";
export const PROMPT_MANIFEST_PATH = "packages/prompt-catalog/prompt-manifest.json";
const BUDGET_FILE = "evals/budget.json";
const BUDGET_FIELDS = ["perRunUsd", "weeklyUsd"];
const EVAL_SCRIPTS_DIRECTORY = "scripts/evals";
const EVAL_SCRIPT = /\.eval\.ts$/u;
const PRD_FILE = /^prd-v[0-9][0-9.]*\.md$/u;
const ANCHOR = /^<a id="([^"]+)"><\/a>$/u;
const SETS = ["regression", "capability"];
const COSTS = ["free", "model"];
const JUDGES = ["program", "model", "program-and-model"];
const PROMPT_MANIFEST_FILE = PROMPT_MANIFEST_PATH;
const FIELDS = [
  "schema",
  "title",
  "features",
  "set",
  "cost",
  "judge",
  "questions",
  "watch",
  "prompts",
  "weekly",
  "run",
  "manual",
];
const RUN_FIELDS = ["command", "trials", "budgetUsd"];

export function prdFeatures(root) {
  const directory = path.join(root, "docs");
  const files = existsSync(directory)
    ? readdirSync(directory).filter((name) => PRD_FILE.test(name))
    : [];
  if (files.length !== 1) return { file: null, features: [], count: files.length };
  const file = `docs/${files[0]}`;
  const lines = readFileSync(path.join(root, file), "utf8").split("\n");
  const headingAfter = (index) => {
    for (let next = index + 1; next < lines.length; next += 1) {
      const line = lines[next].trim();
      if (line === "") continue;
      return line.startsWith("### ") ? 3 : line.startsWith("## ") ? 2 : 0;
    }
    return 0;
  };
  const features = [];
  let inCore = false;
  for (const [index, line] of lines.entries()) {
    const anchor = ANCHOR.exec(line.trim())?.[1];
    if (!anchor) continue;
    const level = headingAfter(index);
    if (level === 2) inCore = anchor === "core";
    else if (level === 3 && inCore) features.push(anchor);
  }
  return { file, features };
}

export function globMatches(glob, file) {
  let pattern = "";
  for (let index = 0; index < glob.length; index += 1) {
    const character = glob[index];
    if (character === "*" && glob[index + 1] === "*") {
      const slash = glob[index + 2] === "/";
      pattern += slash ? "(?:.*/)?" : ".*";
      index += slash ? 2 : 1;
    } else if (character === "*") pattern += "[^/]*";
    else if (character === "?") pattern += "[^/]";
    else pattern += character.replace(/[.+^${}()|[\]\\]/u, "\\$&");
  }
  return new RegExp(`^${pattern}$`, "u").test(file);
}

function trackedFiles(root) {
  const result = spawnSync(
    "git",
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
    {
      cwd: root,
      encoding: "utf8",
    },
  );
  if (result.status !== 0) return [];
  return result.stdout.split("\0").filter(Boolean);
}

function isStringList(value, { allowEmpty }) {
  return (
    Array.isArray(value) &&
    (allowEmpty || value.length > 0) &&
    value.every((item) => typeof item === "string" && item.trim() !== "")
  );
}

export function promptMatches(pattern, id) {
  return pattern.endsWith(".") ? id.startsWith(pattern) : id === pattern;
}

export function readPromptShas(text) {
  const parsed = JSON.parse(text);
  return Object.fromEntries(Object.entries(parsed).map(([id, row]) => [id, row.sha256]));
}

export function changedPromptIds(baseShas, currentShas) {
  return [...new Set([...Object.keys(baseShas), ...Object.keys(currentShas)])]
    .filter((id) => baseShas[id] !== currentShas[id])
    .sort();
}

export function unclaimedPrompts(suites, changedIds) {
  return changedIds.filter(
    (id) =>
      !suites.some(({ manifest }) =>
        (manifest.prompts ?? []).some((pattern) => promptMatches(pattern, id)),
      ),
  );
}

function manifestProblems(id, manifest, { features, files, root, promptIds }) {
  const where = `evals/${id}/suite.json`;
  const problems = [];
  const field = (message) => problems.push(`EVAL_SUITE_FIELD ${where} ${message}`);
  if (manifest === null || typeof manifest !== "object" || Array.isArray(manifest)) {
    field("顶层必须是一个对象");
    return problems;
  }
  for (const key of Object.keys(manifest)) if (!FIELDS.includes(key)) field(`不认识的字段 ${key}`);
  if (manifest.schema !== SUITE_SCHEMA) field(`schema 必须是 ${SUITE_SCHEMA}`);
  if (typeof manifest.title !== "string" || manifest.title.trim() === "")
    field("title 必须是非空的中文名");
  if (!SETS.includes(manifest.set)) field(`set 必须是 ${SETS.join(" 或 ")}`);
  if (!COSTS.includes(manifest.cost)) field(`cost 必须是 ${COSTS.join(" 或 ")}`);
  if (!JUDGES.includes(manifest.judge)) field(`judge 必须是 ${JUDGES.join("、")} 之一`);
  if (typeof manifest.weekly !== "boolean") field("weekly 必须是 true 或 false");
  if (!isStringList(manifest.features, { allowEmpty: false }))
    field("features 必须是至少一项的字符串列表");
  else
    for (const feature of manifest.features)
      if (!features.includes(feature))
        problems.push(
          `EVAL_SUITE_FEATURE ${where} ${feature} 不是 PRD 核心功能，可用的有：${features.join("、")}`,
        );
  if (!isStringList(manifest.questions, { allowEmpty: false }))
    field("questions 必须是至少一项的题文件路径列表");
  else
    for (const question of manifest.questions)
      if (!existsSync(path.join(root, question)) || !statSync(path.join(root, question)).isFile())
        problems.push(`EVAL_SUITE_QUESTIONS ${where} 题文件 ${question} 不存在`);
  if (manifest.prompts !== undefined) {
    if (!isStringList(manifest.prompts, { allowEmpty: false }))
      field("prompts 必须是至少一项的提示词编号列表；以点结尾的写法按前缀算，例如 chat.");
    else
      for (const pattern of manifest.prompts)
        if (!(promptIds ?? []).some((promptId) => promptMatches(pattern, promptId)))
          problems.push(`EVAL_SUITE_PROMPTS ${where} ${pattern} 对不上提示词目录包里的任何编号`);
  }
  const runnable = manifest.run !== null && manifest.run !== undefined;
  if (!isStringList(manifest.watch, { allowEmpty: !runnable }))
    field("watch 必须是改哪些文件时要跑的路径列表，能重跑的题集至少一项");
  else
    for (const glob of manifest.watch)
      if (!files.some((file) => globMatches(glob, file)))
        problems.push(`EVAL_SUITE_WATCH ${where} ${glob} 对不上仓库里任何文件`);
  if (!runnable) {
    if (manifest.run !== null) field("run 必须写出来：能重跑写命令，不能重跑写 null");
    if (typeof manifest.manual !== "string" || manifest.manual.trim() === "")
      problems.push(`EVAL_SUITE_RUN ${where} 不能重跑的题集要在 manual 里写清为什么`);
    return problems;
  }
  if (manifest.manual !== undefined)
    problems.push(`EVAL_SUITE_RUN ${where} 能重跑的题集不写 manual`);
  const run = manifest.run;
  if (typeof run !== "object" || Array.isArray(run)) {
    field("run 必须是对象或 null");
    return problems;
  }
  for (const key of Object.keys(run))
    if (!RUN_FIELDS.includes(key)) field(`run 里不认识的字段 ${key}`);
  if (typeof run.command !== "string" || run.command.trim() === "") field("run.command 必须是命令");
  if (!Number.isInteger(run.trials) || run.trials < 1) field("run.trials 必须是不小于 1 的整数");
  if (typeof run.budgetUsd !== "number" || !(run.budgetUsd >= 0))
    field("run.budgetUsd 必须是不小于 0 的数");
  else if (manifest.cost === "model" && run.budgetUsd <= 0)
    problems.push(`EVAL_SUITE_RUN ${where} 花钱的题集要写单次预算 run.budgetUsd`);
  else if (manifest.cost === "free" && run.budgetUsd !== 0)
    problems.push(`EVAL_SUITE_RUN ${where} 不花钱的题集 run.budgetUsd 只能是 0`);
  return problems;
}

function readBudget(root, errors) {
  const file = path.join(root, BUDGET_FILE);
  let budget;
  try {
    budget = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    errors.push(`EVAL_BUDGET ${BUDGET_FILE} 不存在或不是合法 JSON`);
    return null;
  }
  const keys = Object.keys(budget ?? {});
  const valid =
    keys.length === BUDGET_FIELDS.length &&
    BUDGET_FIELDS.every((key) => typeof budget[key] === "number" && budget[key] > 0);
  if (!valid) {
    errors.push(
      `EVAL_BUDGET ${BUDGET_FILE} 只能有 ${BUDGET_FIELDS.join("、")} 两项，都是大于 0 的美元数`,
    );
    return null;
  }
  return budget;
}

export function readSuites(root) {
  const errors = [];
  const budget = readBudget(root, errors);
  const { file: prd, features, count } = prdFeatures(root);
  if (!prd) {
    errors.push(`EVAL_PRD docs/ 下应该正好有一份 prd-v*.md，现在有 ${count} 份`);
    return { suites: [], errors, budget };
  }
  if (features.length === 0) errors.push(`EVAL_PRD ${prd} 的“core”一节下面没有找到任何功能锚点`);
  const files = trackedFiles(root);
  let promptIds = null;
  const promptManifestPath = path.join(root, PROMPT_MANIFEST_FILE);
  if (existsSync(promptManifestPath)) {
    try {
      promptIds = Object.keys(readPromptShas(readFileSync(promptManifestPath, "utf8")));
    } catch {
      errors.push(`EVAL_PROMPT_MANIFEST ${PROMPT_MANIFEST_FILE} 不是合法 JSON`);
      promptIds = [];
    }
  }
  const suites = [];
  const directory = path.join(root, EVALS_DIRECTORY);
  const ids = existsSync(directory)
    ? readdirSync(directory)
        .filter((name) => statSync(path.join(directory, name)).isDirectory())
        .sort()
    : [];
  for (const id of ids) {
    const manifestPath = path.join(directory, id, "suite.json");
    if (!existsSync(manifestPath)) {
      errors.push(`EVAL_SUITE_MISSING evals/${id} 没有 suite.json，命令发现不了这个题集`);
      continue;
    }
    let manifest;
    try {
      manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    } catch (error) {
      errors.push(`EVAL_SUITE_JSON evals/${id}/suite.json 不是合法 JSON：${error.message}`);
      continue;
    }
    const problems = manifestProblems(id, manifest, { features, files, root, promptIds });
    errors.push(...problems);
    if (problems.length === 0) suites.push({ id, manifest });
  }
  const scripts = files.filter(
    (file) => file.startsWith(`${EVAL_SCRIPTS_DIRECTORY}/`) && EVAL_SCRIPT.test(file),
  );
  for (const script of scripts) {
    const used = suites.some(
      ({ manifest }) =>
        (manifest.run?.command ?? "").includes(script) || manifest.questions.includes(script),
    );
    if (!used)
      errors.push(
        `EVAL_SCRIPT_ORPHAN ${script} 没有被任何 evals/*/suite.json 的 run.command 或 questions 用到`,
      );
  }
  return { suites, errors, budget };
}

export function selectSuites(suites, { suite, changedFiles, changedPrompts, weekly }) {
  if (suite) {
    const found = suites.find((entry) => entry.id === suite);
    if (!found) throw new Error(`EVAL_SUITE_UNKNOWN 没有叫 ${suite} 的题集`);
    if (!found.manifest.run)
      throw new Error(`EVAL_SUITE_NOT_RUNNABLE ${suite} 不能重跑：${found.manifest.manual}`);
    return [found];
  }
  const runnable = suites.filter((entry) => entry.manifest.run);
  if (weekly) return runnable.filter((entry) => entry.manifest.weekly);
  if (changedFiles)
    return runnable.filter(
      ({ id, manifest }) =>
        changedFiles.some(
          (file) =>
            file.startsWith(`${EVALS_DIRECTORY}/${id}/`) ||
            manifest.questions.includes(file) ||
            manifest.watch.some((glob) => globMatches(glob, file)),
        ) ||
        (changedPrompts ?? []).some((promptId) =>
          (manifest.prompts ?? []).some((pattern) => promptMatches(pattern, promptId)),
        ),
    );
  return [];
}

export function questionsSha256(root, manifest) {
  const hash = createHash("sha256");
  for (const question of [...manifest.questions].sort()) {
    hash.update(question);
    hash.update("\0");
    hash.update(readFileSync(path.join(root, question)));
    hash.update("\0");
  }
  return hash.digest("hex");
}
