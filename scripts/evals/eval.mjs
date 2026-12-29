import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import {
  askedInputsSha256,
  CARRIED_SCHEMA,
  changedPromptIds,
  examInputsSha256,
  gateFailures,
  PROMPT_MANIFEST_PATH,
  questionsSha256,
  ROUND_SCHEMA,
  readPromptShas,
  readSuites,
  resultProblems,
  scoreOfResult,
  selectSuites,
  unclaimedPrompts,
} from "./suites.mjs";

const scriptRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const root = path.resolve(process.env.EVAL_REPOSITORY_ROOT ?? scriptRoot);
const VALUE_OPTIONS = new Set(["suite", "base", "max-usd", "record-to", "questions-file"]);
const FLAG_OPTIONS = new Set([
  "list",
  "changed",
  "weekly",
  "allow-cost",
  "record",
  "dry-run",
  "inputs",
  "carry",
  "exam",
]);

function usage(message) {
  console.error(`EVAL_USAGE ${message}`);
  console.error(
    "用法：npm run eval -- --list | --suite <名字> | --changed [--base <分支>] | --weekly，另可加 --allow-cost、--max-usd <美元>、--record、--record-to <文件>、--dry-run；考模型用 --suite <名字> --exam --max-usd <美元>；--suite 跑不进仓库的私有题时加 --questions-file <题文件> --record-to <文件>",
  );
  process.exit(2);
}

function parse(argv) {
  const options = new Map();
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (!argument.startsWith("--")) usage(`不认识的参数 ${argument}`);
    const [key, inline] = argument.slice(2).split("=", 2);
    if (FLAG_OPTIONS.has(key)) options.set(key, true);
    else if (VALUE_OPTIONS.has(key)) {
      let value = inline;
      if (value === undefined) {
        index += 1;
        value = argv[index];
      }
      if (value === undefined || value.startsWith("--")) usage(`--${key} 后面要跟值`);
      options.set(key, value);
    } else usage(`不认识的参数 --${key}`);
  }
  const modes = ["list", "suite", "changed", "weekly"].filter((mode) => options.has(mode));
  if (modes.length !== 1) usage("--list、--suite、--changed、--weekly 正好选一个");
  if (options.has("record") && options.has("record-to")) usage("--record 和 --record-to 只选一个");
  if (options.has("exam")) {
    if (!options.has("suite")) usage("--exam 一次考一套题，和 --suite 一起用");
    if (!options.has("max-usd")) usage("--exam 要用 --max-usd 写明这一次最多花多少美元");
    if (options.has("questions-file")) usage("--exam 只考仓库里的题");
  }
  if (options.has("questions-file")) {
    if (!options.has("suite")) usage("--questions-file 只能和 --suite 一起用");
    if (options.has("record")) usage("私有题的成绩不写进仓库，用 --record-to <文件>");
  }
  if ((options.has("inputs") || options.has("carry")) && !options.has("suite"))
    usage("--inputs 和 --carry 只能和 --suite 一起用");
  if (options.has("carry") && !options.has("record-to")) usage("--carry 要写明 --record-to <文件>");
  return options;
}

function git(...args) {
  const result = spawnSync("git", args, { cwd: root, encoding: "utf8" });
  return result.status === 0 ? result.stdout : null;
}

function changedFiles(base) {
  const committed = git("diff", "--name-only", `${base}...HEAD`);
  if (committed === null) {
    console.error(`EVAL_BASE_UNKNOWN 找不到对比的分支 ${base}，先 git fetch origin main`);
    process.exit(2);
  }
  const working = git("diff", "--name-only", "HEAD") ?? "";
  const untracked = git("ls-files", "--others", "--exclude-standard") ?? "";
  return [...new Set(`${committed}\n${working}\n${untracked}`.split("\n").filter(Boolean))];
}

function promptChanges(base) {
  const before = git("show", `${base}:${PROMPT_MANIFEST_PATH}`);
  const currentPath = path.join(root, PROMPT_MANIFEST_PATH);
  const current = existsSync(currentPath) ? readFileSync(currentPath, "utf8") : null;
  return changedPromptIds(
    before === null ? {} : readPromptShas(before),
    current === null ? {} : readPromptShas(current),
  );
}

function list(suites) {
  for (const { id, manifest } of suites)
    console.log(
      [
        id,
        manifest.title,
        manifest.features.join(","),
        manifest.set,
        manifest.cost,
        manifest.judge,
        manifest.run
          ? `每题 ${manifest.run.trials} 次，预算 ${manifest.run.budgetUsd} 美元`
          : `不能重跑：${manifest.manual}`,
      ].join("\t"),
    );
}

function record(entry, round) {
  const target = options.has("record-to")
    ? path.resolve(options.get("record-to"))
    : path.join(root, "evals", entry.id, "rounds.jsonl");
  appendFileSync(target, `${JSON.stringify(round)}\n`);
}

function privateQuestionsSha256(file) {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

function readResult(file) {
  if (!existsSync(file)) return { result: null, problems: [] };
  let result;
  try {
    result = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    return { result: null, problems: [`结果文件不是合法 JSON：${error.message}`] };
  }
  const problems = resultProblems(result);
  return problems.length === 0 ? { result, problems } : { result: null, problems };
}

const options = parse(process.argv.slice(2));
const { suites, errors, budget } = readSuites(root);
if (errors.length > 0) {
  for (const error of errors) console.error(error);
  console.error(
    `EVAL_SUITES_INVALID 题集清单有 ${errors.length} 处问题，先修好（npm run check:eval-suites）`,
  );
  process.exit(2);
}
if (options.has("list")) {
  list(suites);
  process.exit(0);
}

let selected;
let changedPrompts = [];
try {
  if (options.has("changed")) changedPrompts = promptChanges(options.get("base") ?? "origin/main");
  selected = selectSuites(suites, {
    suite: options.get("suite"),
    weekly: options.has("weekly"),
    changedFiles: options.has("changed")
      ? changedFiles(options.get("base") ?? "origin/main")
      : undefined,
    changedPrompts,
  });
} catch (error) {
  console.error(error.message);
  process.exit(2);
}

for (const promptId of unclaimedPrompts(suites, changedPrompts))
  console.log(
    `EVAL_PROMPT_UNCLAIMED ${promptId} 改了，但没有任何题集在 suite.json 的 prompts 里认领它`,
  );
function asksOf({ id, manifest: { run } }) {
  const directory = mkdtempSync(path.join(tmpdir(), "himawari-eval-asks-"));
  const file = path.join(directory, "asks");
  writeFileSync(file, "");
  const { status } = spawnSync(run.command, {
    cwd: root,
    shell: true,
    stdio: ["ignore", process.stderr.fd, process.stderr.fd],
    env: {
      ...process.env,
      EVAL_ASKS_FILE: file,
      EVAL_SUITE: id,
      EVAL_RUNS: "1",
      EVAL_CONFIRM_COST: String(run.budgetUsd),
      EVAL_RESULT: "",
    },
  });
  const asked = readFileSync(file, "utf8").split("\n").filter(Boolean);
  rmSync(directory, { recursive: true, force: true });
  if (status === 0 && asked.length > 0) return asked;
  console.error(`EVAL_ASKS_NOT_NOTED ${id} 没能把要问的题目过一遍，算不出指纹`);
  process.exit(2);
}
function inputsOf(entry) {
  if (entry.manifest.run?.fingerprint !== "asks")
    return examInputsSha256(root, entry.manifest, tracked());
  return process.env.EVAL_INPUTS_SHA256 || askedInputsSha256(root, entry.manifest, asksOf(entry));
}
const tracked = () => (git("ls-files", "-z") ?? "").split("\0").filter(Boolean);
if (options.has("inputs") || options.has("carry")) {
  const [entry] = selected;
  const inputsSha256 = inputsOf(entry);
  if (options.has("inputs")) console.log(inputsSha256);
  else
    record(entry, {
      schema: CARRIED_SCHEMA,
      suite: entry.id,
      commit: git("rev-parse", "HEAD")?.trim() || null,
      recordedAt: new Date().toISOString(),
      inputsSha256,
    });
  process.exit(0);
}
const allowCost = options.has("allow-cost");
const runnable = [];
for (const entry of selected) {
  if (entry.manifest.cost === "model" && !allowCost)
    console.log(
      `EVAL_COST_NOT_ALLOWED ${entry.id} 要花钱（预算 ${entry.manifest.run.budgetUsd} 美元），加 --allow-cost 才跑`,
    );
  else runnable.push(entry);
}
const cap = Number(
  options.get("max-usd") ?? (options.has("weekly") ? budget.weeklyUsd : budget.perRunUsd),
);
if (!(cap >= 0)) usage("--max-usd 要跟一个不小于 0 的美元数");
const exam = options.has("exam");
const budgetOf = (entry) => (exam ? cap : entry.manifest.run.budgetUsd);
const planned = runnable.reduce((sum, entry) => sum + budgetOf(entry), 0);
if (planned > cap) {
  console.error(
    `EVAL_OVER_BUDGET 选中的题集预算合计 ${planned.toFixed(2)} 美元，超过这次的上限 ${cap} 美元；先问 Andy，或者用 --suite 分开跑`,
  );
  process.exit(2);
}
if (runnable.length === 0) {
  console.log("EVAL_NOTHING_TO_RUN 没有要跑的题集");
  process.exit(0);
}
if (options.has("dry-run")) {
  for (const entry of runnable)
    console.log(`EVAL_WOULD_RUN ${entry.id} ${entry.manifest.run.command}`);
  console.log(`EVAL_PLANNED_USD ${planned.toFixed(2)}`);
  process.exit(0);
}

const commit = git("rev-parse", "HEAD")?.trim() || null;
const privateQuestions = options.has("questions-file")
  ? path.resolve(options.get("questions-file"))
  : null;
if (privateQuestions && !existsSync(privateQuestions))
  usage(`--questions-file ${privateQuestions} 不存在`);
let failed = 0;
for (const entry of runnable) {
  const { run } = entry.manifest;
  console.log(`EVAL_START ${entry.id} ${run.command}`);
  const started = Date.now();
  const resultDirectory = mkdtempSync(path.join(tmpdir(), "himawari-eval-result-"));
  const resultFile = path.join(resultDirectory, "result.json");
  const result = spawnSync(run.command, {
    cwd: root,
    shell: true,
    stdio: "inherit",
    env: {
      ...process.env,
      EVAL_SUITE: entry.id,
      EVAL_OUT: `evals/${entry.id}`,
      EVAL_RUNS: String(run.trials),
      EVAL_CONFIRM_COST: String(budgetOf(entry)),
      EVAL_RESULT: resultFile,
      ...(exam ? { EVAL_EXAM: "1" } : {}),
      ...(privateQuestions ? { EVAL_QUESTIONS_FILE: privateQuestions } : {}),
    },
  });
  const exitCode = result.status ?? 1;
  const outcome = readResult(resultFile);
  rmSync(resultDirectory, { recursive: true, force: true });
  for (const problem of outcome.problems)
    console.error(`EVAL_RESULT_INVALID ${entry.id} ${problem}`);
  const gates = outcome.problems.length === 0 ? gateFailures(entry.manifest, outcome.result) : [];
  for (const failure of gates)
    console.error(
      `${failure.split(" ")[0]} ${entry.id} ${failure.slice(failure.indexOf(" ") + 1)}`,
    );
  const passed = exitCode === 0 && outcome.problems.length === 0 && gates.length === 0;
  if (!passed) failed += 1;
  const round = {
    schema: ROUND_SCHEMA,
    suite: entry.id,
    title: entry.manifest.title,
    features: entry.manifest.features,
    set: entry.manifest.set,
    cost: entry.manifest.cost,
    judge: entry.manifest.judge,
    recordedAt: new Date().toISOString(),
    commit,
    ...(privateQuestions ? { private: true } : {}),
    questionsSha256: privateQuestions
      ? privateQuestionsSha256(privateQuestions)
      : questionsSha256(root, entry.manifest),
    ...(privateQuestions ? {} : { inputsSha256: inputsOf(entry) }),
    command: run.command,
    trials: run.trials,
    budgetUsd: budgetOf(entry),
    exitCode,
    passed,
    score: outcome.result ? scoreOfResult(outcome.result) : null,
    questions: outcome.result ? outcome.result.questions : null,
    ...(outcome.result?.exam ? { exam: outcome.result.exam } : {}),
    durationMs: Date.now() - started,
  };
  if (options.has("record") || options.has("record-to")) record(entry, round);
  console.log(
    `EVAL_${passed ? "PASSED" : "FAILED"} ${entry.id} 退出码 ${exitCode}，用时 ${round.durationMs} 毫秒`,
  );
}
process.exit(failed === 0 ? 0 : 1);
