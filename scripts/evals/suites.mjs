import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

export const SUITE_SCHEMA = "himawari-eval-suite.v1";
export const ROUND_SCHEMA = "himawari-eval-round.v3";
export const CARRIED_SCHEMA = "himawari-eval-carried.v1";
export const VOID_SCHEMA = "himawari-eval-void.v1";
export const VOID_REASONS = ["quota"];
export const RESULT_SCHEMA = "himawari-eval-result.v1";
export const PRODUCTION_CONFIG = "scripts/delivery-mode/instances/andy-production.json";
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
  "production",
  "judges",
  "gate",
  "weekly",
  "run",
  "manual",
];
const RUN_FIELDS = ["command", "trials", "budgetUsd", "fingerprint"];
const QUESTION_SOURCE_FIELDS = ["file", "list", "id", "where"];
const GATE_FIELDS = ["metric", "threshold", "higherIsBetter"];

export function questionFile(source) {
  return typeof source === "string" ? source : source?.file;
}

export function questionFiles(manifest) {
  return (manifest.questions ?? []).map(questionFile);
}

function listAt(value, list) {
  if (list === undefined) return value;
  let current = value;
  for (const key of list.split("."))
    current = current !== null && typeof current === "object" ? current[key] : undefined;
  return current;
}

function withoutList(value, list) {
  if (list === undefined) return null;
  const keys = list.split(".");
  const copy = structuredClone(value);
  let parent = copy;
  for (const key of keys.slice(0, -1)) parent = parent[key];
  delete parent[keys.at(-1)];
  return copy;
}

export function questionEntries(root, source) {
  const file = questionFile(source);
  const raw = readFileSync(path.join(root, file));
  if (typeof source === "string")
    return [{ id: file, sha256: createHash("sha256").update(raw).digest("hex") }];
  const parsed = JSON.parse(raw.toString("utf8"));
  const items = listAt(parsed, source.list);
  if (!Array.isArray(items)) throw new Error(`${file} 里 ${source.list ?? "顶层"} 不是列表`);
  const entries = items.flatMap((item, index) => {
    const id = item?.[source.id];
    if (typeof id !== "string" || id.trim() === "")
      throw new Error(`${file} 第 ${index + 1} 题的 ${source.id} 不是非空字符串`);
    if (!matchesWhere(item, source.where)) return [];
    return [{ id: `${file}#${id}`, sha256: questionSha256(item) }];
  });
  for (const [field, values] of Object.entries(source.where ?? {}))
    for (const value of values)
      if (!items.some((item) => item?.[field] === value))
        throw new Error(`${file} 里没有 ${field} 为 ${value} 的题`);
  const ids = new Set();
  for (const { id } of entries) {
    if (ids.has(id)) throw new Error(`${file} 题号 ${id.split("#").at(-1)} 重复`);
    ids.add(id);
  }
  const shared = withoutList(parsed, source.list);
  if (shared !== null) entries.push({ id: `${file}#shared`, sha256: questionSha256(shared) });
  return entries;
}

function matchesWhere(item, where) {
  return Object.entries(where ?? {}).every(([field, values]) => values.includes(item?.[field]));
}

function questionSourceProblem(source) {
  if (typeof source === "string") return source.trim() === "" ? "题文件路径不能是空的" : null;
  if (source === null || typeof source !== "object" || Array.isArray(source))
    return "每一项要么是路径，要么是 {file, list, id}";
  for (const key of Object.keys(source))
    if (!QUESTION_SOURCE_FIELDS.includes(key)) return `不认识的字段 ${key}`;
  if (typeof source.file !== "string" || source.file.trim() === "") return "file 必须是路径";
  if (source.list !== undefined && (typeof source.list !== "string" || source.list.trim() === ""))
    return "list 必须是题目列表所在的字段名，例如 queries 或 data.cases";
  if (typeof source.id !== "string" || source.id.trim() === "") return "id 必须是题号所在的字段名";
  if (source.where !== undefined) {
    if (
      source.where === null ||
      typeof source.where !== "object" ||
      Array.isArray(source.where) ||
      Object.keys(source.where).length === 0 ||
      !Object.values(source.where).every((values) => isStringList(values, { allowEmpty: false }))
    )
      return "where 必须是 {字段名: [取值, ...]}，只取这些取值的题";
  }
  return null;
}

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

const GLOB_PATTERNS = new Map();

function globPattern(glob) {
  const cached = GLOB_PATTERNS.get(glob);
  if (cached) return cached;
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
  const compiled = new RegExp(`^${pattern}$`, "u");
  GLOB_PATTERNS.set(glob, compiled);
  return compiled;
}

export function globMatches(glob, file) {
  return globPattern(glob).test(file);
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
  if (!Array.isArray(manifest.questions) || manifest.questions.length === 0)
    field("questions 必须是至少一项的列表，每项是题文件路径或 {file, list, id}");
  else {
    const listed = new Set();
    for (const source of manifest.questions) {
      const problem = questionSourceProblem(source);
      if (problem) {
        field(`questions 里 ${JSON.stringify(source)}：${problem}`);
        continue;
      }
      const file = questionFile(source);
      if (listed.has(file))
        problems.push(
          `EVAL_SUITE_QUESTIONS ${where} 题文件 ${file} 写了两次；评测保护按文件对题，第二组题会在每个 PR 上被当成删掉，拆成两个文件`,
        );
      listed.add(file);
      if (!existsSync(path.join(root, file)) || !statSync(path.join(root, file)).isFile()) {
        problems.push(`EVAL_SUITE_QUESTIONS ${where} 题文件 ${file} 不存在`);
        continue;
      }
      try {
        questionEntries(root, source);
      } catch (error) {
        problems.push(`EVAL_SUITE_QUESTIONS ${where} ${error.message}`);
      }
    }
  }
  if (manifest.judges !== undefined) {
    if (!isStringList(manifest.judges, { allowEmpty: false }))
      field("judges 必须是至少一项的路径列表：裁判提示词、判分代码、存门槛数字的文件");
    else
      for (const glob of manifest.judges)
        if (!files.some((file) => globMatches(glob, file)))
          problems.push(`EVAL_SUITE_JUDGES ${where} ${glob} 对不上仓库里任何文件`);
  }
  if (manifest.gate !== undefined) {
    if (!Array.isArray(manifest.gate) || manifest.gate.length === 0)
      field("gate 必须是至少一项的列表，每项 {metric, threshold, higherIsBetter}");
    else {
      const metrics = new Set();
      for (const gate of manifest.gate) {
        const problem =
          gate === null || typeof gate !== "object" || Array.isArray(gate)
            ? "必须是对象"
            : Object.keys(gate).find((key) => !GATE_FIELDS.includes(key))
              ? `不认识的字段 ${Object.keys(gate).find((key) => !GATE_FIELDS.includes(key))}`
              : typeof gate.metric !== "string" || gate.metric.trim() === ""
                ? "metric 必须是结果文件里 metric.name 的那个名字"
                : typeof gate.threshold !== "number" || !Number.isFinite(gate.threshold)
                  ? "threshold 必须是数"
                  : typeof gate.higherIsBetter !== "boolean"
                    ? "higherIsBetter 必须是 true 或 false"
                    : metrics.has(gate.metric)
                      ? `metric ${gate.metric} 重复`
                      : null;
        if (problem) problems.push(`EVAL_SUITE_GATE ${where} ${JSON.stringify(gate)}：${problem}`);
        else metrics.add(gate.metric);
      }
    }
  }
  if (manifest.prompts !== undefined) {
    if (!isStringList(manifest.prompts, { allowEmpty: false }))
      field("prompts 必须是至少一项的提示词编号列表；以点结尾的写法按前缀算，例如 chat.");
    else
      for (const pattern of manifest.prompts)
        if (!(promptIds ?? []).some((promptId) => promptMatches(pattern, promptId)))
          problems.push(`EVAL_SUITE_PROMPTS ${where} ${pattern} 对不上提示词目录包里的任何编号`);
  }
  if (manifest.production !== undefined) {
    if (!isStringList(manifest.production, { allowEmpty: false }))
      field(
        `production 必须是至少一项的列表，每项是 ${PRODUCTION_CONFIG} 里 configTargets 下的位置`,
      );
    else
      for (const place of manifest.production)
        if (productionValue(root, place) === undefined)
          problems.push(`EVAL_SUITE_PRODUCTION ${where} 生产配置里没有 ${place}`);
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
  if (run.fingerprint !== undefined && run.fingerprint !== "asks")
    field("run.fingerprint 只能写 asks，意思是指纹照真正发给模型的题目算");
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
  const promptManifestPath = path.join(root, PROMPT_MANIFEST_PATH);
  if (existsSync(promptManifestPath)) {
    try {
      promptIds = Object.keys(readPromptShas(readFileSync(promptManifestPath, "utf8")));
    } catch {
      errors.push(`EVAL_PROMPT_MANIFEST ${PROMPT_MANIFEST_PATH} 不是合法 JSON`);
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
        (manifest.run?.command ?? "").includes(script) || questionFiles(manifest).includes(script),
    );
    if (!used)
      errors.push(
        `EVAL_SCRIPT_ORPHAN ${script} 没有被任何 evals/*/suite.json 的 run.command 或 questions 用到`,
      );
  }
  errors.push(...workflowSuiteProblems(root, files, suites));
  return { suites, errors, budget };
}

const WORKFLOW_SUITE_LIST = /^\s*for suite in ([^;]+); do\s*$/u;
const WORKFLOW_SUITE_FLAG = /eval\.mjs[^\n]*--suite[ =]"?([A-Za-z0-9_-]+)"?/u;

function workflowSuiteProblems(root, files, suites) {
  const runnable = new Set(suites.filter(({ manifest }) => manifest.run).map(({ id }) => id));
  const problems = [];
  for (const file of files) {
    if (!/^\.github\/workflows\/[^/]+\.ya?ml$/u.test(file)) continue;
    const lines = readFileSync(path.join(root, file), "utf8").split("\n");
    lines.forEach((line, index) => {
      const names = [
        ...(WORKFLOW_SUITE_LIST.exec(line)?.[1].trim().split(/\s+/u) ?? []),
        ...[WORKFLOW_SUITE_FLAG.exec(line)?.[1]].filter(Boolean),
      ];
      for (const name of names)
        if (!runnable.has(name))
          problems.push(
            `EVAL_WORKFLOW_SUITE_UNKNOWN ${file}:${index + 1} 要跑的题集 ${name} 不存在或不能重跑（evals/${name}/suite.json 要有 run）`,
          );
    });
  }
  return problems;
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
            questionFiles(manifest).includes(file) ||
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
  for (const question of [...questionFiles(manifest)].sort()) {
    hash.update(question);
    hash.update("\0");
    hash.update(readFileSync(path.join(root, question)));
    hash.update("\0");
  }
  return hash.digest("hex");
}

function productionValue(root, place) {
  return listAt(
    JSON.parse(readFileSync(path.join(root, PRODUCTION_CONFIG), "utf8")).configTargets,
    place,
  );
}

const fileSha256 = (root, file) =>
  createHash("sha256")
    .update(readFileSync(path.join(root, file)))
    .digest("hex");
const fileShas = (root, files) =>
  Object.fromEntries(files.map((file) => [file, fileSha256(root, file)]));

export function askedInputsSha256(root, manifest, asked) {
  return createHash("sha256")
    .update(
      canonical({
        questions: questionsSha256(root, manifest),
        asked: [...new Set(asked)].sort(),
        judges: fileShas(
          root,
          (manifest.judges ?? []).filter((file) => !manifest.run.command.includes(file)),
        ),
        trials: manifest.run.trials,
      }),
    )
    .digest("hex");
}

export function examInputsSha256(root, manifest, files) {
  const named = manifest.prompts ?? [];
  const shas =
    named.length === 0
      ? {}
      : readPromptShas(readFileSync(path.join(root, PROMPT_MANIFEST_PATH), "utf8"));
  const prompts = Object.entries(shas).filter(([id]) =>
    named.some((pattern) => promptMatches(pattern, id)),
  );
  const watched = files.filter((file) => manifest.watch.some((glob) => globMatches(glob, file)));
  return createHash("sha256")
    .update(
      canonical({
        questions: questionsSha256(root, manifest),
        prompts: Object.fromEntries(prompts),
        production: Object.fromEntries(
          (manifest.production ?? []).map((place) => [place, productionValue(root, place)]),
        ),
        run: manifest.run,
        watched: fileShas(root, watched),
      }),
    )
    .digest("hex");
}

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object")
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`)
      .join(",")}}`;
  return JSON.stringify(value);
}

export function questionSha256(question) {
  return createHash("sha256").update(canonical(question)).digest("hex");
}

const SHA256 = /^[0-9a-f]{64}$/u;
const RESULT_FIELDS = ["schema", "metric", "questions", "exam"];
const EXAM_FIELDS = ["model", "thinkingLevel", "questionsInSet", "spentUsd"];
const METRIC_FIELDS = ["name", "value", "higherIsBetter"];
const QUESTION_FIELDS = [
  "id",
  "sha256",
  "ok",
  "score",
  "trials",
  "passes",
  "title",
  "reason",
  "kind",
  "ms",
  "usd",
];
const QUESTION_KINDS = ["direct", "inferential", "unrelated"];
const TITLE_LIMIT = 120;
const REASON_LIMIT = 300;

export function oneLine(text, limit) {
  const characters = [...String(text).replace(/\s+/gu, " ").trim()];
  return characters.length <= limit
    ? characters.join("")
    : `${characters.slice(0, limit - 1).join("")}…`;
}

export const QUESTION_TITLE_LIMIT = TITLE_LIMIT;
export const QUESTION_REASON_LIMIT = REASON_LIMIT;

function isLine(value, limit) {
  return (
    typeof value === "string" &&
    value.trim() !== "" &&
    !value.includes("\n") &&
    [...value].length <= limit
  );
}

function isCount(value) {
  return Number.isInteger(value) && value >= 0;
}

function isMeasured(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function examProblems(exam, questions) {
  if (exam === null || typeof exam !== "object" || Array.isArray(exam)) return ["exam 必须是对象"];
  const problems = [];
  for (const key of Object.keys(exam))
    if (!EXAM_FIELDS.includes(key)) problems.push(`exam 里不认识的字段 ${key}`);
  if (typeof exam.model !== "string" || exam.model.trim() === "")
    problems.push("exam.model 必须是非空字符串");
  if (
    exam.thinkingLevel !== null &&
    (typeof exam.thinkingLevel !== "string" || exam.thinkingLevel.trim() === "")
  )
    problems.push("exam.thinkingLevel 必须是非空字符串或 null");
  if (!isCount(exam.questionsInSet) || exam.questionsInSet < questions.length)
    problems.push("exam.questionsInSet 是整套题的题数，不能比考了的题少");
  if (!isMeasured(exam.spentUsd)) problems.push("exam.spentUsd 是这一次真实花的美元，不能小于 0");
  for (const [index, question] of questions.entries())
    if (!isMeasured(question?.ms) || !isMeasured(question?.usd))
      problems.push(`questions[${index}] 是考试的题，要写用时 ms 和花费 usd`);
  return problems;
}

export function resultProblems(result) {
  if (result === null || typeof result !== "object" || Array.isArray(result))
    return ["顶层必须是一个对象"];
  const problems = [];
  for (const key of Object.keys(result))
    if (!RESULT_FIELDS.includes(key)) problems.push(`不认识的字段 ${key}`);
  if (result.schema !== RESULT_SCHEMA) problems.push(`schema 必须是 ${RESULT_SCHEMA}`);
  const { metric } = result;
  if (metric !== undefined) {
    if (metric === null || typeof metric !== "object" || Array.isArray(metric))
      problems.push("metric 必须是对象");
    else {
      for (const key of Object.keys(metric))
        if (!METRIC_FIELDS.includes(key)) problems.push(`metric 里不认识的字段 ${key}`);
      if (typeof metric.name !== "string" || metric.name.trim() === "")
        problems.push("metric.name 必须是非空字符串");
      if (typeof metric.value !== "number" || !Number.isFinite(metric.value))
        problems.push("metric.value 必须是数");
      if (typeof metric.higherIsBetter !== "boolean")
        problems.push("metric.higherIsBetter 必须是 true 或 false");
    }
  }
  if (!Array.isArray(result.questions) || result.questions.length === 0) {
    problems.push("questions 必须是至少一项的列表");
    return problems;
  }
  const seen = new Set();
  for (const [index, question] of result.questions.entries()) {
    const where = `questions[${index}]`;
    if (question === null || typeof question !== "object" || Array.isArray(question)) {
      problems.push(`${where} 必须是对象`);
      continue;
    }
    for (const key of Object.keys(question))
      if (!QUESTION_FIELDS.includes(key)) problems.push(`${where} 不认识的字段 ${key}`);
    if (typeof question.id !== "string" || question.id.trim() === "")
      problems.push(`${where}.id 必须是非空字符串`);
    else if (seen.has(question.id)) problems.push(`${where}.id ${question.id} 重复`);
    else seen.add(question.id);
    if (typeof question.sha256 !== "string" || !SHA256.test(question.sha256))
      problems.push(`${where}.sha256 必须是 64 位十六进制`);
    if (typeof question.ok !== "boolean") problems.push(`${where}.ok 必须是 true 或 false`);
    if (
      question.score !== undefined &&
      (typeof question.score !== "number" || !Number.isFinite(question.score))
    )
      problems.push(`${where}.score 必须是数`);
    if (question.title !== undefined && !isLine(question.title, TITLE_LIMIT))
      problems.push(`${where}.title 必须是 1 到 ${TITLE_LIMIT} 个字的一句话`);
    if (question.reason !== undefined) {
      if (question.ok === true) problems.push(`${where}.reason 只写在没过的题上`);
      if (!isLine(question.reason, REASON_LIMIT))
        problems.push(`${where}.reason 必须是 1 到 ${REASON_LIMIT} 个字的一句话`);
    }
    for (const field of ["ms", "usd"])
      if (question[field] !== undefined && !isMeasured(question[field]))
        problems.push(`${where}.${field} 必须是不小于 0 的数`);
    if (question.kind !== undefined && !QUESTION_KINDS.includes(question.kind))
      problems.push(`${where}.kind 只能是 ${QUESTION_KINDS.join("、")}`);
    const hasTrials = question.trials !== undefined || question.passes !== undefined;
    if (
      hasTrials &&
      !(
        isCount(question.trials) &&
        question.trials >= 1 &&
        isCount(question.passes) &&
        question.passes <= question.trials
      )
    )
      problems.push(`${where}.trials 和 passes 要一起写，passes 不超过 trials`);
  }
  if (result.exam !== undefined) problems.push(...examProblems(result.exam, result.questions));
  return problems;
}

export function scoreOfResult(result) {
  const passed = result.questions.filter((question) => question.ok).length;
  return {
    passed,
    total: result.questions.length,
    metric: result.metric ?? null,
  };
}

export function gateFailures(manifest, result) {
  const failures = [];
  for (const gate of manifest.gate ?? []) {
    const metric = result?.metric;
    if (!metric || metric.name !== gate.metric) {
      failures.push(`EVAL_GATE_UNREPORTED 结果里没有门槛要的指标 ${gate.metric}`);
      continue;
    }
    const met = gate.higherIsBetter
      ? metric.value >= gate.threshold
      : metric.value <= gate.threshold;
    if (!met)
      failures.push(
        `EVAL_GATE_FAILED ${gate.metric} 是 ${metric.value}，门槛 ${gate.higherIsBetter ? "≥" : "≤"} ${gate.threshold}`,
      );
  }
  return failures;
}
